import { describe, expect, it } from "@effect/vitest";
import {
  companySlugOf,
  fingerprintOf,
  JobStore,
  SourceName,
} from "@rat-stack/core";
import type { JobQueryValue, JobValue, SourceNameValue } from "@rat-stack/core";
import { Effect, Option, Schema } from "effect";

import { SqlExecutor, statement } from "../src/index.js";
import { sqlJsJobStore } from "./sqljs-executor.js";

const NOW = 1_760_000_000_000;

const DAY = 86_400_000;

const job = (
  id: string,
  company: string,
  title: string,
  source: SourceNameValue = "Greenhouse"
): JobValue => ({
  arrangement: "Remote",
  company,
  feed: `${source.toLowerCase()}:fixture`,
  firstSeenAt: NOW,
  id,
  lastSeenAt: NOW,
  location: "Remote - Canada",
  postedAt: NOW,
  region: "RemoteCanada",
  relevance: 50,
  role: "EngineeringManager",
  salary: null,
  source,
  title,
  url: `https://jobs.example/${id}`,
});

const listAll: JobQueryValue = {
  limit: 50,
  maxAgeDays: 30,
  offset: 0,
  regions: [],
  roles: [],
  salaryFloor: null,
  salaryListed: false,
  search: "",
  seniorities: [],
  sort: "Newest",
};

const withStore = <A, E>(body: Effect.Effect<A, E, JobStore | SqlExecutor>) =>
  Effect.gen(function* provideStore() {
    const base = yield* sqlJsJobStore;

    return yield* body.pipe(Effect.provide(base));
  });

const listedIds = (jobs: readonly JobValue[]) =>
  Effect.gen(function* listJobs() {
    const store = yield* JobStore;

    for (const listed of jobs) {
      yield* store.replaceFeed(listed.feed, [listed], NOW);
    }

    const listing = yield* store.list(listAll, NOW, SourceName.literals);

    return listing.jobs.map((listed) => listed.id).toSorted();
  });

const KeyRow = Schema.Struct({ fingerprint: Schema.String });

const keysIn = (table: "intel_history" | "job_history") =>
  SqlExecutor.use((sql) =>
    sql.all(
      "keys",
      statement(`SELECT fingerprint FROM ${table} ORDER BY fingerprint`),
      KeyRow
    )
  ).pipe(Effect.map((rows) => rows.map((row) => row.fingerprint)));

describe("server dedup fingerprint", () => {
  it.effect("two companies written in another script stay two roles", () =>
    withStore(
      Effect.gen(function* nonLatin() {
        expect(
          yield* listedIds([
            job("a", "株式会社メルカリ", "Engineering Manager"),
            job("b", "ソニー株式会社", "Engineering Manager", "Ashby"),
          ])
        ).toEqual(["a", "b"]);
      })
    )
  );

  it.effect("a C++ role and a C role stay two roles", () =>
    withStore(
      Effect.gen(function* symbols() {
        expect(
          yield* listedIds([
            job("a", "Acme", "Engineering Manager, C++"),
            job("b", "Acme", "Engineering Manager, C", "Lever"),
          ])
        ).toEqual(["a", "b"]);
      })
    )
  );

  it.effect(
    "text moved across the company and title separator stays two roles",
    () =>
      withStore(
        Effect.gen(function* separator() {
          expect(
            yield* listedIds([
              job("a", "Acme | Labs", "Engineering Manager"),
              job("b", "Acme", "Labs | Engineering Manager", "Lever"),
            ])
          ).toEqual(["a", "b"]);
        })
      )
  );

  it.effect(
    "one role posted with different spacing, case and punctuation is still one role",
    () =>
      withStore(
        Effect.gen(function* sameRole() {
          expect(
            yield* listedIds([
              job("a", "Pokémon Company", "Engineering Manager, Platform"),
              job(
                "b",
                "POKÉMON  company",
                "Engineering Manager - Platform",
                "Lever"
              ),
              job(
                "c",
                "Ｐｏｋéｍｏｎ Company",
                "Engineering Manager (Platform)",
                "Ashby"
              ),
            ])
          ).toEqual(["a"]);
        })
      )
  );

  it("plain ASCII roles keep the key they had before the fix", () => {
    expect(
      fingerprintOf({
        company: "Acme, Inc.",
        title: "Sr. Engineering Manager | Payments (Remote)",
      })
    ).toBe("acmeinc|srengineeringmanager|paymentsremote");
  });

  it.effect(
    "a role whose key changed keeps its history and leaves no stale history row",
    () =>
      withStore(
        Effect.gen(function* rekeyed() {
          const sql = yield* SqlExecutor;
          const store = yield* JobStore;
          const role = job("a", "The Pokémon Company", "Engineering Manager");
          const slug = Option.getOrElse(companySlugOf(role.company), () => "");

          yield* sql.batch("seedHistory", [
            statement(
              `INSERT INTO job_history (fingerprint, first_seen_at, last_seen_at, last_seen_feed, sightings, reposts)
VALUES ('thepokmoncompany|engineeringmanager', ?, ?, ?, 4, 2)`,
              [NOW - 20 * DAY, NOW - DAY, role.feed]
            ),
            statement(
              `INSERT INTO intel_history (company_slug, fingerprint, company, first_seen_at, stint_started_at, last_seen_at, last_seen_feed, reposts)
VALUES (?, 'thepokmoncompany|engineeringmanager', ?, ?, ?, ?, ?, 2)`,
              [
                slug,
                role.company,
                NOW - 20 * DAY,
                NOW - 10 * DAY,
                NOW - DAY,
                role.feed,
              ]
            ),
          ]);

          yield* store.replaceFeed(role.feed, [role], NOW);

          const history = yield* store.historyOf(role);

          expect(Option.getOrUndefined(history)).toMatchObject({
            firstSeenAt: NOW - 20 * DAY,
            reposts: 2,
          });
          expect(yield* keysIn("job_history")).toEqual([fingerprintOf(role)]);
          expect(yield* keysIn("intel_history")).toEqual([fingerprintOf(role)]);
        })
      )
  );

  it.effect(
    "a new role whose old key is a live sibling's key leaves that sibling's history alone",
    () =>
      withStore(
        Effect.gen(function* sibling() {
          const store = yield* JobStore;
          const plain = job("c", "Acme", "Engineering Manager, C", "Lever");
          const plus = job("cpp", "Acme", "Engineering Manager, C++");

          yield* store.replaceFeed(plain.feed, [plain], NOW - 3 * DAY);
          yield* store.replaceFeed(plus.feed, [plus], NOW);

          expect(yield* keysIn("job_history")).toEqual([
            "acme|engineeringmanagerc",
            "acme|engineeringmanagerc++",
          ]);
          expect(yield* keysIn("intel_history")).toEqual([
            "acme|engineeringmanagerc",
            "acme|engineeringmanagerc++",
          ]);
          expect(
            Option.getOrUndefined(yield* store.historyOf(plain))
          ).toMatchObject({ firstSeenAt: NOW - 3 * DAY });
          expect(
            Option.getOrUndefined(yield* store.historyOf(plus))
          ).toMatchObject({ firstSeenAt: NOW });
        })
      )
  );

  it.effect("two old keys that now share a key fold into one history row", () =>
    withStore(
      Effect.gen(function* fold() {
        const sql = yield* SqlExecutor;
        const store = yield* JobStore;
        const role = job("a", "Acme|Cloud", "VP Engineering");
        const slug = Option.getOrElse(companySlugOf(role.company), () => "");
        const orphan = "acme|cloud|vpengineering";
        const survivor = fingerprintOf(role);

        expect(survivor).toBe("acmecloud|vpengineering");

        yield* sql.batch("seedHistory", [
          statement(
            `INSERT INTO job_history (fingerprint, first_seen_at, last_seen_at, last_seen_feed, sightings, reposts)
VALUES (?, ?, ?, ?, 5, 1), (?, ?, ?, ?, 3, 0)`,
            [
              orphan,
              NOW - 30 * DAY,
              NOW - DAY,
              role.feed,
              survivor,
              NOW - 10 * DAY,
              NOW - DAY,
              role.feed,
            ]
          ),
          statement(
            `INSERT INTO intel_history (company_slug, fingerprint, company, first_seen_at, stint_started_at, last_seen_at, last_seen_feed, reposts, previous_started_at, previous_ended_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?), (?, ?, 'Acme Cloud', ?, ?, ?, ?, 0, NULL, NULL)`,
            [
              slug,
              orphan,
              role.company,
              NOW - 30 * DAY,
              NOW - 12 * DAY,
              NOW - DAY,
              role.feed,
              NOW - 30 * DAY,
              NOW - 20 * DAY,
              slug,
              survivor,
              NOW - 10 * DAY,
              NOW - 10 * DAY,
              NOW - DAY,
              role.feed,
            ]
          ),
        ]);

        yield* store.replaceFeed(role.feed, [role], NOW);

        expect(yield* keysIn("job_history")).toEqual([survivor]);
        expect(yield* keysIn("intel_history")).toEqual([survivor]);
        expect(Option.getOrUndefined(yield* store.historyOf(role))).toEqual({
          firstSeenAt: NOW - 30 * DAY,
          lastSeenAt: NOW,
          reposts: 1,
          sightings: 6,
        });

        const [intel] = yield* sql.all(
          "intel",
          statement(
            "SELECT first_seen_at, stint_started_at, reposts, previous_started_at, previous_ended_at FROM intel_history"
          ),
          Schema.Struct({
            first_seen_at: Schema.Number,
            previous_ended_at: Schema.NullOr(Schema.Number),
            previous_started_at: Schema.NullOr(Schema.Number),
            reposts: Schema.Number,
            stint_started_at: Schema.Number,
          })
        );

        expect(intel).toEqual({
          first_seen_at: NOW - 30 * DAY,
          previous_ended_at: NOW - 20 * DAY,
          previous_started_at: NOW - 30 * DAY,
          reposts: 1,
          stint_started_at: NOW - 12 * DAY,
        });
      })
    )
  );

  it.effect(
    "a trademark role keyed by the first Unicode rule moves back to its plain key",
    () =>
      withStore(
        Effect.gen(function* trademark() {
          const sql = yield* SqlExecutor;
          const store = yield* JobStore;
          const role = job("a", "Acme™", "Engineering Manager");

          expect(fingerprintOf(role)).toBe(
            fingerprintOf({ company: "Acme", title: role.title })
          );

          yield* sql.batch("seedHistory", [
            statement(
              `INSERT INTO job_history (fingerprint, first_seen_at, last_seen_at, last_seen_feed, sightings, reposts)
VALUES ('acmetm|engineeringmanager', ?, ?, ?, 4, 2)`,
              [NOW - 20 * DAY, NOW - DAY, role.feed]
            ),
          ]);

          yield* store.replaceFeed(role.feed, [role], NOW);

          expect(yield* keysIn("job_history")).toEqual([
            "acme|engineeringmanager",
          ]);
          expect(
            Option.getOrUndefined(yield* store.historyOf(role))
          ).toMatchObject({ firstSeenAt: NOW - 20 * DAY, reposts: 2 });
        })
      )
  );
});
