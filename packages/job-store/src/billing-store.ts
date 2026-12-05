import {
  AccountId,
  BillingStore,
  CheckoutSlot,
  Plan,
  SubscriptionStatus,
} from "@rat-stack/core";
import type { SubscriptionRecordValue } from "@rat-stack/core";
import { Array, Effect, Layer, Option, Schema } from "effect";

import { SqlExecutor, statement } from "./sql-executor.js";

const subscriptionColumns =
  "subscription_id, account_id, plan, status, period_end, cancel_at_period_end, event_created, event_rank, event_id";

const SubscriptionRow = Schema.Struct({
  account_id: AccountId,
  cancel_at_period_end: Schema.Literals([0, 1]),
  event_created: Schema.Int,
  event_id: Schema.NonEmptyString,
  event_rank: Schema.Finite,
  period_end: Schema.Finite,
  plan: Plan,
  status: SubscriptionStatus,
  subscription_id: Schema.NonEmptyString,
});

const CustomerRow = Schema.Struct({ customer_id: Schema.NonEmptyString });

const AccountRow = Schema.Struct({ account_id: AccountId });

const CheckoutStartRow = Schema.Struct({
  expires_at: Schema.Finite,
  plan: Plan,
  url: Schema.NullOr(Schema.NonEmptyString),
});

const recordOfRow = (
  row: typeof SubscriptionRow.Type
): SubscriptionRecordValue => ({
  account: row.account_id,
  cancelAtPeriodEnd: row.cancel_at_period_end === 1,
  periodEnd: row.period_end,
  plan: row.plan,
  status: row.status,
  subscriptionId: row.subscription_id,
  version: {
    created: row.event_created,
    eventId: row.event_id,
    rank: row.event_rank,
  },
});

export const makeBillingStore = Effect.gen(function* makeBillingStore() {
  const sql = yield* SqlExecutor;

  return BillingStore.of({
    accountOfCustomer: (customer) =>
      sql
        .all(
          "accountOfCustomer",
          statement(
            "SELECT account_id FROM billing_customers WHERE customer_id = ?",
            [customer]
          ),
          AccountRow
        )
        .pipe(
          Effect.map((rows) =>
            Option.map(Array.head(rows), (row) => row.account_id)
          )
        ),

    applySubscription: (record) =>
      sql
        .batch("applySubscription", [
          statement(
            `INSERT INTO subscriptions (${subscriptionColumns})
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM "user" WHERE id = ?)
ON CONFLICT (subscription_id) DO UPDATE SET
  account_id = excluded.account_id,
  plan = excluded.plan,
  status = excluded.status,
  period_end = CASE
    WHEN subscriptions.status = 'past_due' AND excluded.status = 'past_due'
      THEN MIN(subscriptions.period_end, excluded.period_end)
    ELSE excluded.period_end
  END,
  cancel_at_period_end = excluded.cancel_at_period_end,
  event_created = excluded.event_created,
  event_rank = excluded.event_rank,
  event_id = excluded.event_id
WHERE (excluded.event_created, excluded.event_rank, excluded.event_id)
  > (subscriptions.event_created, subscriptions.event_rank, subscriptions.event_id)`,
            [
              record.subscriptionId,
              record.account,
              record.plan,
              record.status,
              record.periodEnd,
              record.cancelAtPeriodEnd ? 1 : 0,
              record.version.created,
              record.version.rank,
              record.version.eventId,
              record.account,
            ]
          ),
        ])
        .pipe(Effect.map(([applied]) => applied?.changes === 1)),

    claimCheckout: (claim) =>
      Effect.gen(function* claimCheckout() {
        const [claimed] = yield* sql.batch("claimCheckout", [
          statement(
            `INSERT INTO checkout_starts (account_id, plan, session_id, url, started_at, expires_at)
VALUES (?, ?, NULL, NULL, ?, ?)
ON CONFLICT (account_id) DO UPDATE SET
  plan = excluded.plan,
  session_id = NULL,
  url = NULL,
  started_at = excluded.started_at,
  expires_at = excluded.expires_at
WHERE checkout_starts.expires_at <= excluded.started_at`,
            [claim.account, claim.plan, claim.startedAt, claim.heldUntil]
          ),
        ]);

        if (claimed?.changes === 1) {
          return CheckoutSlot.Claimed();
        }

        const held = yield* sql.all(
          "heldCheckout",
          statement(
            "SELECT plan, url, expires_at FROM checkout_starts WHERE account_id = ? AND expires_at > ?",
            [claim.account, claim.startedAt]
          ),
          CheckoutStartRow
        );

        return Option.match(Array.head(held), {
          onNone: () => CheckoutSlot.Opening(),
          onSome: (row) =>
            row.url === null
              ? CheckoutSlot.Opening()
              : CheckoutSlot.Open({
                  expiresAt: row.expires_at,
                  plan: row.plan,
                  url: row.url,
                }),
        });
      }),

    customerOf: (account) =>
      sql
        .all(
          "customerOf",
          statement(
            "SELECT customer_id FROM billing_customers WHERE account_id = ?",
            [account]
          ),
          CustomerRow
        )
        .pipe(
          Effect.map((rows) =>
            Option.map(Array.head(rows), (row) => row.customer_id)
          )
        ),

    linkCustomer: (account, customer, at) =>
      sql
        .batch("linkCustomer", [
          statement(
            `INSERT INTO billing_customers (account_id, customer_id, linked_at)
SELECT id, ?, ? FROM "user" WHERE id = ?
ON CONFLICT DO NOTHING`,
            [customer, at, account]
          ),
        ])
        .pipe(Effect.asVoid),

    openCheckout: (claim, opened) =>
      sql
        .batch("openCheckout", [
          statement(
            "UPDATE checkout_starts SET session_id = ?, url = ?, expires_at = ? WHERE account_id = ? AND started_at = ?",
            [
              opened.sessionId,
              opened.url,
              opened.expiresAt,
              claim.account,
              claim.startedAt,
            ]
          ),
        ])
        .pipe(Effect.map(([kept]) => kept?.changes === 1)),

    releaseCheckout: (claim) =>
      sql
        .batch("releaseCheckout", [
          statement(
            "DELETE FROM checkout_starts WHERE account_id = ? AND started_at = ?",
            [claim.account, claim.startedAt]
          ),
        ])
        .pipe(Effect.asVoid),

    subscriptionsOf: (account) =>
      sql
        .all(
          "subscriptionsOf",
          statement(
            `SELECT ${subscriptionColumns} FROM subscriptions WHERE account_id = ?`,
            [account]
          ),
          SubscriptionRow
        )
        .pipe(Effect.map(Array.map(recordOfRow))),
  });
});

export const billingStoreLayer = Layer.effect(BillingStore, makeBillingStore);
