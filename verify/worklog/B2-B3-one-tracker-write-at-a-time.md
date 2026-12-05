# B2 and B3: tracker writes race each other

## The bugs

B2: on a shortlist card, you pick "Applied" and then quickly pick "Interviewing". The card shows Interviewing. Reload, and it says Applied.

B3: you press "Move them to your account", and while the move runs you save another job. The button stays on "Moving…" for good.

## How we found them

The TLA+ model `verify/tla/client-tracker-changes` sends each stage pick as its own request and lets the Worker run them in either order. TLC found a path that breaks SettledCardMatchesServer. `client-tracker-session` broke MovingOnlyWhileMoving the same way: the save raised `trackerRevision`, so the import's reply looked stale and nothing cleared Moving. Both model traces were replayed against the real `update` in Vitest. Playwright reproduced them by holding one `trackJob` or `importShortlist` request on the network.

## The fix

The tracker now has a write lane, `writes`, inside `TrackerState.Remote`. Stage picks, notes, removals and the shortlist import join it in click order. Only the head is sent. Its reply sends the next write, and the card shows the server list with the waiting writes applied on top. A reply that is not for the head write is ignored. The server applies writes in the order you made them, so it keeps your last pick. The import reply is always the head write when it arrives, so it always clears Moving.

The B2 replay test changed shape with the fix. The old test answered two requests out of order, and with one write at a time the second request is not sent until the first answers, so that order can no longer happen. The new test checks that only one request is in flight, that the first reply sends the second, and that the card ends on the stage the server kept.

## Lesson

"Latest revision wins" protects the screen, not the server. When two writes can reach the server in either order, send them one at a time.

## Follow-up: review of the lane (PR #155)

A review found five gaps in the lane. Each fix has a test, and each test fails when its fix is reverted.

- A hung or crashing write held the lane forever, because `Effect.match` only catches typed failures. `SendTrackerChange` and each `ImportStoredShortlist` request now stop after `TRACKER_WRITE_TIMEOUT` (20 seconds). `Effect.matchCause` turns every cause, including defects and timeouts, into the usual failure message. The head is removed, the next write is sent, and "Moving…" goes back to the offer.
- A failed import did not reload the tracker. Like a failed change, it now reloads the tracker when nothing else is waiting.
- Sign-out dropped waiting writes. Writes that never left the page now go to the browser list through `KeepUnsentMarks`. A Saved or Applied pick adds a mark, and a removal deletes one. The write in flight is not copied, because it was already sent. Later stages and notes cannot be stored in the browser list, so they are still dropped.
- An import that answered after sign-out cleared `localStorage`, including jobs saved after sign-out. The command no longer clears storage. `update` sends `ForgetStoredShortlist` only when the import is the head write of a `Remote` tracker.
- A session check that names a different account kept the old tracker, so account A's waiting writes would be sent as account B. The tracker now resets and syncs again.

TLA+ changes. `TrackerChanges` has a `TimeoutFires` action. With `SlowWorker = FALSE` (the default config), an aborted request has either already run or never runs, and every invariant holds (240 states). With `SlowWorker = TRUE`, an abandoned request can reach D1 after the next write. TLC then breaks `OneWriteAtATime` in 4 steps. It also breaks `FailureIsAnnounced` in 9 steps: pick Applied, time out, pick Saved, then the server saves Saved and afterwards the old Applied. The card says Saved, D1 says Applied, and no banner shows. That is the known cost of the timeout. The alternative is a lane that can be blocked forever. Closing the gap needs a server-side guard, such as a revision on each write. `TrackerSession` now models when the import reads storage, the clear on reply, the reload after a failed import (also covering a timeout after the import landed), `KeepUnsentMarks`, and an account switch. It adds `TrackedJobKept` and `WritesStayWithOwner`. Every invariant holds (1,811 states). Reverting the sign-out, late-import or account-switch fix in the model breaks `TrackedJobKept`, `NoBrowserJobLost` or `WritesStayWithOwner` respectively.
