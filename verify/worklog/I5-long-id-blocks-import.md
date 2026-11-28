# I5: one over-long job id stops the browser shortlist from importing

## The bug

You sign in with a browser shortlist, and one saved job has an id longer than 200 bytes. The import fails with "Confirmed 0 of N browser jobs". Every retry fails the same way. No job in that chunk, and no job in a later chunk, reaches your account tracker.

A posting id is `feedKey:externalId`, and `externalId` may be 500 characters (`packages/core/src/posting.ts`). Himalayas uses its `guid` as the external id. New tracker rows are limited to 200 UTF-8 bytes by `TrackRequest` (`packages/core/src/tracker.ts`) and by the `tracked_jobs_new_id_limit` trigger. `importRequestsOf` (`apps/web/src/client/board/tracker.ts`) drops only empty ids. The whole chunk goes into one `importShortlist` call whose input is an array of `TrackRequest`, so one bad id refuses the chunk. `ImportStoredShortlist` runs chunks in sequence and stops at the first failure.

## How we found it

Code reading, then a unit test in `apps/web/test/state-machines.tracker-import.test.ts` ("ImportKeepsEveryValidJob"). A shortlist holds `himalayas:short` and a 222-byte id. The import contract refuses the resulting requests as a whole. Marked `it.fails`.

## Suggested fix shape

Put the guard in the write, on the client. `importRequestsOf` skips ids over `MAX_NEW_TRACKED_JOB_ID_BYTES`, the import reports them as skipped, and the browser keeps those marks. No server, query or schema change.
