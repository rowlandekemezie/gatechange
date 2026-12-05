import { describe, expect, it } from "@effect/vitest";
import {
  AccountId,
  AlertStore,
  BillingStore,
  DAY_MILLIS,
  DigestMailer,
  DigestMailerUnavailable,
  INGEST_LEASE_MILLIS,
  JobStore,
  MAX_SAVED_SEARCHES,
  periodStartOf,
  runDigests,
  runInstantAlerts,
  WEEK_MILLIS,
} from "@rat-stack/core";
import type {
  AccountIdValue,
  CadenceValue,
  Digest,
  DigestPlan,
  JobValue,
  MailDeliveryValue,
} from "@rat-stack/core";
import { Effect, Layer, Schema } from "effect";

import {
  alertStoreLayer,
  billingStoreLayer,
  SqlExecutor,
  statement,
} from "../src/index.js";
import { sqlJsJobStore } from "./sqljs-executor.js";

const PLAN: DigestPlan = { dailySendLimit: 1000, sendsPerRun: 1000 };

const MINUTE = 60_000;

const HOUR = 60 * MINUTE;

const ada = AccountId.make("user_ada");

const BASE = periodStartOf(1_761_000_000_000) + HOUR;

const listing = (id: string, firstSeenAt: number): JobValue => ({
  arrangement: "Remote",
  company: "Acme",
  feed: `jobicy:${id}`,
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

const member = (cadence: CadenceValue, id: AccountIdValue, at: number) =>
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
        at - 2 * DAY_MILLIS,
        MAX_SAVED_SEARCHES
      )
    );

    if (cadence === "Weekly") {
      yield* AlertStore.use((store) =>
        store.claimDigest(
          "Weekly",
          id,
          periodStartOf(at - 8 * DAY_MILLIS),
          at - 8 * DAY_MILLIS,
          PLAN.dailySendLimit,
          at
        )
      );
    } else {
      yield* BillingStore.use((store) =>
        store.applySubscription({
          account: id,
          cancelAtPeriodEnd: false,
          periodEnd: at + 60 * DAY_MILLIS,
          plan: "Monthly",
          status: "active",
          subscriptionId: `sub_${id}`,
          version: { created: 1, eventId: `evt_${id}`, rank: 0 },
        })
      );
      yield* AlertStore.use((store) =>
        store.setInstantAlerts(id, true, at - DAY_MILLIS)
      );
    }
  });

type MailerMode = "Up" | "LostUnknown" | "AcceptedUnknown" | MailDeliveryValue;

const outbox = () => {
  const delivered: Digest[] = [];
  let mode: MailerMode = "Up";

  const failWith = (delivery: MailDeliveryValue) =>
    Effect.fail(new DigestMailerUnavailable({ delivery, message: mode }));

  const mailer = DigestMailer.of({
    send: (digest) =>
      Effect.suspend(() => {
        if (mode === "Up" || mode === "AcceptedUnknown") {
          delivered.push(digest);
        }

        if (mode === "Up") {
          return Effect.void;
        }

        return failWith(
          mode === "AcceptedUnknown" || mode === "LostUnknown"
            ? "Unknown"
            : mode
        );
      }),
  });

  const setMode = (next: MailerMode) => {
    mode = next;
  };

  return { delivered, mailer, setMode };
};

const mailedIds = (delivered: readonly Digest[]) =>
  delivered.flatMap((digest) => digest.jobs.map((job) => job.id)).toSorted();

const runAlertsFor = (cadence: CadenceValue, now: number) =>
  cadence === "Instant" ? runInstantAlerts(PLAN, now) : runDigests(PLAN, now);

const SECOND = 1000;

const INGEST_EVERY_MILLIS = 20 * MINUTE;

const alertOffset = (cadence: CadenceValue) =>
  cadence === "Instant" ? 10 * MINUTE + 500 : 7 * MINUTE + 500;

const IngestRun = Schema.Struct({
  abandoned: Schema.Boolean,
  durationSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 899, minimum: 1 })
  ),
  writeSeconds: Schema.Array(
    Schema.Int.check(Schema.isBetween({ maximum: 899, minimum: 1 }))
  ).check(Schema.isMaxLength(4)),
});

const IngestRuns = Schema.Array(IngestRun).check(Schema.isMaxLength(5));

type ScheduleEvent =
  | { readonly at: number; readonly kind: "Alert" }
  | { readonly at: number; readonly kind: "Start" }
  | { readonly at: number; readonly kind: "Finish"; readonly startedAt: number }
  | {
      readonly at: number;
      readonly id: string;
      readonly kind: "Write";
      readonly startedAt: number;
    };

const scheduleOf = (
  cadence: CadenceValue,
  base: number,
  runs: readonly (typeof IngestRun.Type)[]
): readonly ScheduleEvent[] =>
  runs
    .flatMap((run, index): ScheduleEvent[] => {
      const startedAt = base + index * INGEST_EVERY_MILLIS;
      const finishedAt = startedAt + run.durationSeconds * SECOND;

      return [
        { at: startedAt, kind: "Start" },
        ...run.writeSeconds
          .map((offset) => startedAt + offset * SECOND)
          .filter((at) => at < finishedAt)
          .map((at, write): ScheduleEvent => ({
            at,
            id: `listing:${index}:${write}`,
            kind: "Write",
            startedAt,
          })),
        ...(run.abandoned
          ? []
          : [{ at: finishedAt, kind: "Finish", startedAt } as const]),
        { at: startedAt + alertOffset(cadence), kind: "Alert" },
      ];
    })
    .toSorted((left, right) => left.at - right.at);

describe("alert cursor against ingest runs", () => {
  it.effect.prop(
    "cron-shaped ingest runs of any length, with any write times, never make an alert lose or repeat a listing",
    {
      cadence: Schema.Literals(["Instant", "Weekly"]),
      runs: IngestRuns,
    },
    ({ cadence, runs }) =>
      withStores(
        Effect.gen(function* interleave() {
          const { delivered, mailer } = outbox();
          const jobs = yield* JobStore;

          const base =
            periodStartOf(BASE) + WEEK_MILLIS - 2 * INGEST_EVERY_MILLIS;

          const written: string[] = [];

          const alertAt = (at: number) =>
            runAlertsFor(cadence, at).pipe(
              Effect.provideService(DigestMailer, mailer)
            );

          yield* member(cadence, ada, base);

          for (const event of scheduleOf(cadence, base, runs)) {
            if (event.kind === "Start") {
              expect(
                yield* jobs.claimIngest(
                  event.at,
                  event.at + INGEST_LEASE_MILLIS
                )
              ).toBe(true);
            } else if (event.kind === "Write") {
              yield* jobs.replaceFeed(
                `jobicy:${event.id}`,
                [listing(event.id, event.startedAt)],
                event.startedAt
              );
              written.push(event.id);
            } else if (event.kind === "Finish") {
              yield* jobs.releaseIngest(event.startedAt);
            } else {
              yield* alertAt(event.at);
            }
          }

          yield* alertAt(
            base + runs.length * INGEST_EVERY_MILLIS + 2 * WEEK_MILLIS
          );

          expect(mailedIds(delivered)).toEqual(written.toSorted());
        })
      ),
    { timeout: 60_000 }
  );
});

const SendStep = Schema.Struct({
  gapHours: Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 1 })),
  mode: Schema.Literals([
    "Up",
    "QuotaExhausted",
    "Refused",
    "AcceptedUnknown",
    "LostUnknown",
  ]),
  write: Schema.Boolean,
});

const SendSteps = Schema.Array(SendStep).check(Schema.isMaxLength(20));

describe("weekly digest delivery against mailer refusals", () => {
  it.effect.prop(
    "a proven refusal retries its week and an unknown delivery never sends twice",
    { steps: SendSteps },
    ({ steps }) =>
      withStores(
        Effect.gen(function* refusals() {
          const { delivered, mailer, setMode } = outbox();
          const jobs = yield* JobStore;
          const written: string[] = [];
          let now = BASE;

          yield* member("Weekly", ada, BASE);

          for (const { gapHours, mode, write } of steps) {
            now += gapHours * HOUR;

            if (write) {
              const id = `listing:${written.length}`;

              yield* jobs.replaceFeed(
                `jobicy:${id}`,
                [listing(id, now - MINUTE)],
                now - MINUTE
              );
              written.push(id);
            }

            setMode(mode);
            yield* runDigests(PLAN, now).pipe(
              Effect.provideService(DigestMailer, mailer)
            );
          }

          setMode("Up");
          yield* runDigests(PLAN, periodStartOf(now) + WEEK_MILLIS + HOUR).pipe(
            Effect.provideService(DigestMailer, mailer)
          );

          const mailed = mailedIds(delivered);

          expect(new Set(mailed).size).toBe(mailed.length);

          if (
            !steps.some(
              ({ mode }) => mode === "AcceptedUnknown" || mode === "LostUnknown"
            )
          ) {
            expect(mailed).toEqual(written.toSorted());
          }
        })
      ),
    { timeout: 60_000 }
  );

  it.effect(
    "a refusal stops the run at the first member and the next run mails them all",
    () =>
      withStores(
        Effect.gen(function* refusedRun() {
          const { delivered, mailer, setMode } = outbox();
          const bob = AccountId.make("user_bob");
          const now = BASE + DAY_MILLIS;

          yield* member("Weekly", ada, BASE);
          yield* member("Weekly", bob, BASE);
          yield* JobStore.use((store) =>
            store.replaceFeed(
              "jobicy:listing",
              [listing("listing", now - HOUR)],
              now - HOUR
            )
          );

          setMode("Refused");

          const refused = yield* runDigests(PLAN, now).pipe(
            Effect.provideService(DigestMailer, mailer)
          );

          setMode("Up");

          const retried = yield* runDigests(PLAN, now + HOUR).pipe(
            Effect.provideService(DigestMailer, mailer)
          );

          expect([refused.refused, refused.failed, refused.skipped]).toEqual([
            true,
            1,
            1,
          ]);
          expect([retried.sent, delivered.map((digest) => digest.to)]).toEqual([
            2,
            ["user_ada@example.com", "user_bob@example.com"],
          ]);
        })
      )
  );
});
