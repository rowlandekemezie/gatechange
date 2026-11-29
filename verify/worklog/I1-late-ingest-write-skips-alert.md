# I1: a listing written late in an ingest run never reaches instant alerts

## The bug

A Pro member with instant alerts on never gets an email for some new listings. They still show on the board as new. Nothing fails and nothing is logged.

Ingest runs at :00, :20 and :40. Instant alerts run at :10, :30 and :50. An ingest run stamps every listing it writes with `first_seen_at` set to the run's start time (`ingestFeed(feed, startedAt)` in `packages/core/src/ingest.ts`). A run may hold its lease for 15 minutes. If a feed lands after :10, its listings carry the :00 stamp. The :10 alert already mailed the member and recorded `sent_at` = :10. The :30 alert selects `first_seen_at >= :10` (`jobsSeenSince` in `packages/job-store/src/alert-store.ts`). The :00 stamp is older, so those listings are never selected.

The weekly digest at :07 has the same window shape. A feed that lands after :07 with a :00 stamp misses that week's digest, and the next week starts from :07. This is inferred from the same `since` rule and is not tested.

## How we found it

Code reading, then an entity test against the real SQLite store. `packages/job-store/test/state-machines.invariants.test.ts` ("EveryMatchIsMailed: a listing an ingest writes after an instant alert has run") runs `runIngest` at T with a feed whose fetch first advances the clock 10 minutes and runs `runInstantAlerts` at T+10m. The feed returns its listing at T+11m. The alert at T+30m sends nothing.

1. T. Ingest claims the lease with `startedAt = T`.
2. T+10m. The instant alert mails `jobicy:seed:early` and records `sent_at = T+10m`.
3. T+11m. The feed writes `jobicy:all:late` with `first_seen_at = T`.
4. T+30m. The instant alert reads `since = T+10m`. T is earlier, so the listing is not selected. Mailed `[["jobicy:seed:early"]]`, expected `[["jobicy:seed:early"], ["jobicy:all:late"]]`.

The test is marked `it.effect.fails`. A fix flips it.

## Suggested fix shape

Put the guard in the write. Stamp `first_seen_at` on insert with the time that feed's rows are written, not the run's start. The board's "new" badge and the alert window then read the same clock. This touches no query or schema. If the fix instead changes the alert query, for example a lookback by the lease length plus per-member dedup, run the cloudflare-cost-guard check and `EXPLAIN QUERY PLAN` on `jobsSeenSince` first.

## Fixed in #166

The fix keeps `first_seen_at` as the run's start and changes the alert cursor instead. Each alert run reads `settledUntil` from `ingest_lease`. While a run holds the lease, the alert mails only listings first seen before that run's start and records that time as the claim's `seen_until` (migration `0017_alert_seen_until.sql`). The next alert starts there. The weekly digest uses the same path, so the inferred :07 case is fixed too and is covered by `packages/job-store/test/alert-delivery.model.test.ts`.
