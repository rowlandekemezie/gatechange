# I6: a board-facts write failure reports a feed's saved listings as zero

## The bug

The listings reached the board, but the run's receipt in `ingest_runs` says the feed failed and wrote 0 listings. The feed also backs off as if its fetch had failed. An operator reading the receipt sees a failure that lost no data and an upsert count that is wrong.

`ingestFeed` (`packages/core/src/ingest.ts`) calls `replaceFeed`. That upserts the rows, departs unseen rows and resets `consecutive_failures` to 0. It then calls `saveBoardFacts`. If that write fails with `JobStoreUnavailable`, the `catchTag` sends the whole feed to `failedFeed`, which increments `consecutive_failures` and returns `upserted: 0, departed: 0`.

## How we found it

Code reading, then an entity test in `packages/job-store/test/state-machines.invariants.test.ts` ("ReceiptMatchesStore"). The store's `saveBoardFacts` fails. After the run, `jobs` holds `jobicy:all:landed`, and the receipt reads `jobsUpserted: 0, feedsFailed: 1`, where `1, 0` is expected. Marked `it.effect.fails`.

## Suggested fix shape

Split the outcome. Return the `replaceFeed` counts once it has committed, and log a board-facts failure as a warning without recording a feed failure. No query or schema change.
