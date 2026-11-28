# S4: cancel and resume in the same second

## The bug

You cancel Pro in the billing portal, change your mind, and resume within the same second. Stripe sends two `customer.subscription.updated` events with the same `created` second. Depending on their random event ids, your account could say Pro ends at the period end even though you resumed.

## How we found it

The `server-billing-webhook` TLA+ model orders events by (second, type rank, event id), as `applySubscription` does in SQL. TLC found that when the cancel's id sorts after the resume's id, the stored row ends on the cancel. The job-store model test replays the real fixture events with the ids swapped and the resume moved into the cancel's second.

## The fix

The tiebreak now uses information from Stripe instead of chance. Each event's `data.previous_attributes` lists the fields that the event changed. If an update shows the subscription was cancelling before (`cancel_at` set or `cancel_at_period_end` true) and is not cancelling now, it is a resume. A resume cannot happen before the cancel it undoes, so it ranks one above a plain update. The ranks are now created 0, update 1, resume 2, and deleted 3. The SQL guard inside the write is unchanged: it still compares (created, rank, id) in its `WHERE` clause, so ordering stays atomic in D1.

## Lesson

Stripe does not deliver events in order and sends no version number. Before you fall back to a random tiebreak, check what the payload already tells you. Here, the payload records what each event replaced.

## Review follow-up

Rows written before this fix have ranks created 0, update 1, and deleted 2. The first fix gave a resume rank 2, so a stored deletion and a new resume in the same second tied, and the event id decided. Ranks are now created 0, update 1, resume 1.5, and deleted 2. Old rows keep their meaning, and a resume sits strictly between an update and a deletion. `event_rank` is an `INTEGER` column without `STRICT`, so SQLite stores 1.5 as a `REAL`, and the row-value compare in `applySubscription` compares numbers across both types. The SQL text did not change. `EventVersion.rank` and the row schema now accept any finite number instead of only integers.

The first fix also decoded `previous_attributes` strictly. A `null`, or a field of an unexpected type, made the whole event `Malformed`, so Stripe retried it until it gave up and the change was lost. The event now decodes `previous_attributes` as unknown, and the resume check parses it on its own. Anything it cannot read counts as "not a resume", so the event applies as a plain update.

The `server-billing-webhook` model gained a `deleted` event in the resume's second, with the lowest event id, so only its rank can let it win. TLC breaks AccountShowsLatestChange when a resume ranks the same as a deletion, and it holds with the new ranks.
