# I4: the shortlist's "Original posting" link is cut at 500 characters

## The bug

You save a job whose posting URL is longer than 500 characters, such as an ATS link with tracking parameters. On the account shortlist, "Original posting" opens a URL that stops partway. Depending on the site, that is a 404, a search page or the wrong job.

A listing URL may be up to 2048 characters (`MAX_URL_LENGTH` in `packages/core/src/posting.ts`). `trackRequestOf` (`apps/web/src/client/board/tracker.ts`) clips every snapshot field to 500 characters, because `JobSnapshot` caps each field at 500. The server stores the clipped URL, and `trackedCard` in `apps/web/src/features/shortlist/view.ts` links to it. The clipped string still parses as a URL, so `offSiteHref` lets it through.

## How we found it

Code reading, then a unit test in `apps/web/test/state-machines.tracker-import.test.ts` ("OriginalPostingLinksToTheListing"). A 658-character URL goes in. `offSiteHref(snapshot.url)` returns its first 500 characters, where the full URL or no link is expected. Marked `it.fails`.

## Suggested fix shape

Put the guard in the write. Raise the snapshot URL cap in `JobSnapshot` to `MAX_URL_LENGTH` and stop clipping the URL. If the cap must stay, send `""` for a URL that does not fit, so the card shows no link instead of a wrong one. The tracker's 4 MB per-account byte budget still bounds storage. No query change.
