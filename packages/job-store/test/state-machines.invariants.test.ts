import { describe, expect, it } from "@effect/vitest";
import {
  AccountId,
  AlertStore,
  BillingStore,
  DAY_MILLIS,
  DigestMailer,
  DigestMailerUnavailable,
  JobStore,
  JobStoreUnavailable,
  MAX_SAVED_SEARCHES,
  PostingFeeds,
  WEEK_MILLIS,
  periodStartOf,
  runDigests,
  runIngest,
  runInstantAlerts,
  windowStartOf,
} from "@rat-stack/core";
import type {
  AccountIdValue,
  Digest,
  DigestPlan,
  FeedRef,
  JobValue,
  PostingValue,
} from "@rat-stack/core";
import { Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
  alertStoreLayer,
  billingStoreLayer,
  SqlExecutor,
  statement,
} from "../src/index.js";
import { sqlJsJobStore } from "./sqljs-executor.js";

const PLAN: DigestPlan = { dailySendLimit: 1000, sendsPerRun: 1000 };

const MINUTE = 60_000;

const ada = AccountId.make("user_ada");

const jobicy: FeedRef = {
  company: Option.none(),
  coverage: "Window",
  key: "jobicy:all",
  minIntervalMinutes: 1,
  source: "Jobicy",
};

const posting = (externalId: string, company = "Acme"): PostingValue => ({
  company,
  externalId,
  location: "Remote - Canada",
  postedAt: null,
  salary: null,
  title: "Director of Engineering",
  url: `https://jobicy.example/${externalId}`,
  workplace: "Remote",
});

const listing = (id: string, firstSeenAt: number): JobValue => ({
  arrangement: "Remote",
  company: "Acme",
  feed: "jobicy:seed",
  firstSeenAt,
  id,
  lastSeenAt: firstSeenAt,
  location: "Remote - Canada",
  postedAt: firstSeenAt,
  region: "RemoteCanada",
  relevance: 50,
  role: "Director",
  salary: null,
  source: "Jobicy",
  title: `Director of Engineering ${id}`,
  url: `https://jobicy.example/${id}`,
});

const outbox = () => {
  const sent: Digest[] = [];

  const mailer = DigestMailer.of({
    send: (digest) =>
      Effect.sync(() => {
        sent.push(digest);
      }),
  });

  return { mailer, sent };
};

const withStores = <A, E>(
  body: Effect.Effect<A, E, AlertStore | BillingStore | JobStore | SqlExecutor>
) =>
  Effect.gen(function* provideStores() {
    const base = yield* sqlJsJobStore;

    return yield* body.pipe(
      Effect.provide(
        Layer.mergeAll(alertStoreLayer, billingStoreLayer).pipe(
          Layer.provideMerge(base)
        )
      )
    );
  });

const member = (id: AccountIdValue, savedAt: number) =>
  Effect.gen(function* addMember() {
    yield* SqlExecutor.use((sql) =>
      sql.batch("addMember", [
        statement(
          `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)`,
          [id, id, `${id}@example.com`]
        ),
      ])
    );
    yield* AlertStore.use((store) =>
      store.saveSearch(
        id,
        { regions: ["RemoteCanada"], roles: ["Director"], search: "" },
        savedAt,
        MAX_SAVED_SEARCHES
      )
    );
  });

const instantMember = (id: AccountIdValue, at: number) =>
  Effect.gen(function* addInstantMember() {
    yield* member(id, at - 2 * DAY_MILLIS);
    yield* BillingStore.use((store) =>
      store.applySubscription({
        account: id,
        cancelAtPeriodEnd: false,
        periodEnd: at + 30 * DAY_MILLIS,
        plan: "Monthly",
        status: "active",
        subscriptionId: `sub_${id}`,
        version: { created: 1, eventId: `evt_${id}`, rank: 0 },
      })
    );
    yield* AlertStore.use((store) =>
      store.setInstantAlerts(id, true, at - DAY_MILLIS)
    );
  });

const mailedIds = (sent: readonly Digest[]) =>
  sent.map((digest) => digest.jobs.map((job) => job.id));

describe("ingest and alert interleaving", () => {
  it.effect.fails(
    "EveryMatchIsMailed: a listing an ingest writes after an instant alert has run still reaches the next alert",
    () =>
      withStores(
        Effect.gen(function* lateWrite() {
          const ingestStart = windowStartOf(1_761_000_000_000);
          const firstAlert = ingestStart + 10 * MINUTE;
          const nextAlert = ingestStart + 30 * MINUTE;
          const { mailer, sent } = outbox();

          yield* instantMember(ada, ingestStart);
          yield* JobStore.use((store) =>
            store.replaceFeed(
              "jobicy:seed",
              [listing("jobicy:seed:early", ingestStart - 5 * MINUTE)],
              ingestStart - 5 * MINUTE
            )
          );

          const alerts = yield* AlertStore;

          const slowFetch = () =>
            Effect.gen(function* alertDuringFetch() {
              yield* TestClock.adjust(10 * MINUTE);
              yield* runInstantAlerts(PLAN, firstAlert).pipe(
                Effect.provideService(DigestMailer, mailer),
                Effect.provideService(AlertStore, alerts),
                Effect.orDie
              );
              yield* TestClock.adjust(MINUTE);

              return [posting("late")];
            });

          yield* TestClock.setTime(ingestStart);
          yield* runIngest({ feedConcurrency: 1, feedsPerRun: 1 }).pipe(
            Effect.provideService(
              PostingFeeds,
              PostingFeeds.of({ catalog: [jobicy], fetch: slowFetch })
            )
          );

          yield* runInstantAlerts(PLAN, nextAlert).pipe(
            Effect.provideService(DigestMailer, mailer)
          );

          expect(mailedIds(sent)).toEqual([
            ["jobicy:seed:early"],
            ["jobicy:all:late"],
          ]);
        })
      )
  );

  it.effect(
    "EveryMatchIsMailed: a weekly digest refused for quota is released and delivers its listings in the same week",
    () =>
      withStores(
        Effect.gen(function* quotaRefusal() {
          const monday = periodStartOf(1_760_000_000_000);
          const now = monday + 2 * DAY_MILLIS;
          const { mailer, sent } = outbox();

          yield* member(ada, now - 3 * DAY_MILLIS);
          yield* JobStore.use((store) =>
            store.replaceFeed(
              "jobicy:seed",
              [listing("jobicy:seed:week1", now - DAY_MILLIS)],
              now - DAY_MILLIS
            )
          );
          yield* runDigests(PLAN, now).pipe(
            Effect.provideService(
              DigestMailer,
              DigestMailer.of({
                send: () =>
                  new DigestMailerUnavailable({
                    message: "Email sending failed (E_DAILY_LIMIT_EXCEEDED)",
                    quotaExhausted: true,
                  }),
              })
            )
          );
          yield* runDigests(PLAN, now + 1).pipe(
            Effect.provideService(DigestMailer, mailer)
          );

          expect(mailedIds(sent)).toEqual([["jobicy:seed:week1"]]);
        })
      )
  );

  it.effect.fails(
    "EveryMatchIsMailed: a weekly digest the mailer refused before sending still delivers its listings later",
    () =>
      withStores(
        Effect.gen(function* refusedSend() {
          const monday = periodStartOf(1_760_000_000_000);
          const now = monday + 2 * DAY_MILLIS;
          const { mailer, sent } = outbox();

          yield* member(ada, now - 3 * DAY_MILLIS);
          yield* JobStore.use((store) =>
            store.replaceFeed(
              "jobicy:seed",
              [listing("jobicy:seed:week1", now - DAY_MILLIS)],
              now - DAY_MILLIS
            )
          );

          const refused = yield* runDigests(PLAN, now).pipe(
            Effect.provideService(
              DigestMailer,
              DigestMailer.of({
                send: () =>
                  new DigestMailerUnavailable({
                    message: "Email sending failed (E_SENDER_NOT_VERIFIED)",
                    quotaExhausted: false,
                  }),
              })
            )
          );

          expect(refused.failed).toBe(1);

          yield* runDigests(PLAN, now + 1).pipe(
            Effect.provideService(DigestMailer, mailer)
          );
          yield* runDigests(PLAN, now + WEEK_MILLIS).pipe(
            Effect.provideService(DigestMailer, mailer)
          );

          expect(mailedIds(sent).flat()).toContain("jobicy:seed:week1");
        })
      )
  );
});

const DeparturesRow = Schema.Struct({ id: Schema.String });

describe("ingest receipt", () => {
  it.effect.fails(
    "ReceiptMatchesStore: a board-facts write failure after the listings landed does not report zero upserted",
    () =>
      withStores(
        Effect.gen(function* factsFail() {
          const store = yield* JobStore;
          const now = 1_760_000_000_000;

          yield* TestClock.setTime(now);

          const { receipt } = yield* runIngest({
            feedConcurrency: 1,
            feedsPerRun: 1,
          }).pipe(
            Effect.provideService(
              JobStore,
              JobStore.of({
                ...store,
                saveBoardFacts: () =>
                  Effect.fail(
                    new JobStoreUnavailable({
                      message: "D1 overloaded",
                      operation: "saveBoardFacts",
                    })
                  ),
              })
            ),
            Effect.provideService(
              PostingFeeds,
              PostingFeeds.of({
                catalog: [jobicy],
                fetch: () => Effect.succeed([posting("landed")]),
              })
            )
          );

          const listed = yield* SqlExecutor.use((sql) =>
            sql.all(
              "listed",
              statement("SELECT id FROM jobs WHERE departed_at IS NULL"),
              DeparturesRow
            )
          );

          expect(listed.map((row) => row.id)).toEqual(["jobicy:all:landed"]);
          expect([receipt.jobsUpserted, receipt.feedsFailed]).toEqual([1, 0]);
        })
      )
  );
});

describe("company slug identity", () => {
  it.effect.fails(
    "OneCompanyPerPage: two non-Latin companies that share a Latin suffix do not share a company page",
    () =>
      withStores(
        Effect.gen(function* sharedSuffix() {
          const now = 1_760_000_000_000;

          yield* TestClock.setTime(now);
          yield* runIngest({ feedConcurrency: 1, feedsPerRun: 1 }).pipe(
            Effect.provideService(
              PostingFeeds,
              PostingFeeds.of({
                catalog: [jobicy],
                fetch: () =>
                  Effect.succeed([
                    posting("mercari", "メルカリ Inc"),
                    posting("yahoo", "ヤフー Inc"),
                  ]),
              })
            )
          );

          const page = yield* JobStore.use((store) =>
            store.companyJobs("inc", now)
          );

          expect(new Set(page.jobs.map((job) => job.company)).size).toBe(1);
        })
      )
  );
});
