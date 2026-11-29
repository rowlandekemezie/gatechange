# I2: a send the mailer refused outright drops that week's listings

## The bug

Cloudflare Email refuses a digest because the sender address is not verified. The member gets no email that week. Once the sender is fixed, the next week's digest starts from the refused run, so the refused week's listings are never mailed. A sender problem refuses every member in the run, so all of them lose that week.

## What holds and what does not

A non-quota failure leaves the `alert_sends` row `Claimed` (`deliver` in `packages/core/src/alerts.ts`). That is deliberate for an ambiguous failure, where the mail may have left. `packages/job-store/test/instant.model.test.ts` ("a next cron window preserves unknown delivery") pins that at-most-once choice, and it is right.

The gap is in `makeDigestMailer` (`packages/digest-mailer/src/index.ts`). It reports only `quotaExhausted`. `E_SENDER_NOT_VERIFIED` and `E_SENDER_DOMAIN_NOT_AVAILABLE`, and a failure to derive the unsubscribe token before any send, all come out as `quotaExhausted: false`. They are treated like an unknown delivery. That these two codes mean "not sent" is inferred from their names.

The same week is then skipped, because `dueRecipients` excludes a period that already has a row. Next week reads `since = COALESCE(sent_at, claimed_at)`, which is the refused run's time.

## How we found it

Code reading, then an entity test in `packages/job-store/test/state-machines.invariants.test.ts` ("EveryMatchIsMailed: a weekly digest the mailer refused before sending").

1. Monday plus 2 days. `runDigests` claims Ada's week. The mailer fails with `E_SENDER_NOT_VERIFIED` and `quotaExhausted: false`. The row stays `Claimed` with `claimed_at = now`.
2. One millisecond later, mailer working. Ada is not due, because the week has a row.
3. One week later. `since = now`. `jobicy:seed:week1` was first seen a day before `now`, so it is not selected. Mailed `[]`.

A passing control in the same file shows the quota path works. A quota refusal releases the row, and the same week's rerun mails the listing.

## Suggested fix shape

Put the guard in the write. Give `DigestMailerUnavailable` a "never sent" flag. Set it for codes that prove a refusal before delivery and for token failures, and release the claim for it as the quota path does. No query or schema change. If the fix instead adds a `Failed` status to `alert_sends` or changes `dueRecipients`, run the cost check and `EXPLAIN QUERY PLAN` on `dueRecipients` before coding.

## Fixed in #166

`DigestMailerUnavailable` now carries `delivery: "QuotaExhausted" | "Refused" | "Unknown"`, set by `deliveryOf` in the mailer. `Refused` covers the sender, domain and account setup codes in the Email Sending `send()` table (`REFUSED_ERROR_CODES`) and an unsubscribe token that cannot be signed. A `Refused` failure releases the claim and ends the run, as a quota failure does, so a later run retries the week. `Unknown` keeps the claim, so "a next cron window preserves unknown delivery" still holds.
