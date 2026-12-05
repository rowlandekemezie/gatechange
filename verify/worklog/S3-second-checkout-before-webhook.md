# S3: a second checkout before the first payment lands

Fixed in #165.

## The bug

You pay for Pro in one tab. Stripe has charged you, but its webhook has not reached us yet. In a second tab you press Upgrade again. The server still sees a free account, so it opens a second checkout session, and you could pay twice.

## How we found it

The `server-checkout` TLA+ model checks ChargedForOneProAtMost. TLC found the gap between "Stripe took the money" and "our webhook stored the subscription". The job-store model test presses Upgrade twice before delivering any webhook. It saw two checkout sessions.

## Why the first run did not fix it

To refuse or reuse the second checkout, the server must remember that it opened the first one. No table held that fact. `subscriptions` is for rows Stripe reported, and `billing_customers.linked_at` records when the customer was linked. A fake row in either table would make the data lie. The fix needed an additive migration, and that run's rules said to stop and report instead.

## The fix

Migration `0019_checkout_starts.sql` adds `checkout_starts`, one row per account. It holds the plan, the Stripe session id and URL, when the claim started and when the slot frees.

`startCheckout` first claims the slot with one guarded upsert. The upsert writes only when the stored row has expired, so `changes = 1` means this request owns the slot. A claim holds the slot for one minute while Stripe creates the session. The session is created with `expires_at` 35 minutes out, and the row then stores its id, URL and that expiry.

A click that does not win the claim reads the row. If the open session is for the same plan, it gets the same URL back. If it is for another plan, it is refused with the open plan's name and the minutes left. If Stripe is still opening it, it is asked to try again in a minute. If Stripe fails, the slot is released at once. If the claim lapsed and another click took it, the late session is never handed out, because the row no longer matches the claim's start time.

The design changed from the first proposal, which refused a second checkout for the whole default Stripe session life of 24 hours. That locked out anyone who abandoned a checkout. Now an abandoned checkout returns the same page, and the slot frees when the session expires.

## What it still cannot catch

The guard holds only while the webhook lands within the 35-minute session life. If our webhook endpoint fails for longer, a member who paid still reads as Free once the session expires, and a new click opens a new checkout. `ServerCheckout.mutation.cfg` drops that assumption, and TLC breaks ChargedForOneProAtMost in 7 steps.

A Stripe call that creates a session but loses the reply leaves an orphan session whose URL nobody received. It expires on its own.

## Lesson

Some guards need state that the schema does not have yet. Say so, rather than storing the state somewhere it does not belong. When a guard needs a lock, give the lock an expiry that matches the real resource, so an abandoned attempt cannot lock the member out.
