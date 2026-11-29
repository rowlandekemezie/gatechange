// @effect-diagnostics-next-line nodeBuiltinImport:off -- The test reads the checked-in Stripe webhook fixtures once before any Effect runs.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "@effect/vitest";
import { billingChangeOf } from "@rat-stack/billing";
import { toRpc } from "@rat-stack/capability/rpc";
import {
  Account,
  applyBillingChange,
  Billing,
  BillingStore,
  BillingUnavailable,
  CHECKOUT_OPEN_MILLIS,
  CurrentViewer,
  entitlementOf,
  startCheckout,
  Viewer,
} from "@rat-stack/core";
import type { CheckoutRequest, PlanValue } from "@rat-stack/core";
import { Clock, Effect, Layer, Match, Predicate, Result, Schema } from "effect";
import { RpcTest } from "effect/rpc";
import { TestClock } from "effect/testing";

import { billingStoreLayer, SqlExecutor, statement } from "../src/index.js";
import { sqlJsJobStore } from "./sqljs-executor.js";

const Fixtures = Schema.fromJsonString(Schema.Array(Schema.Unknown));

const lifecycle: readonly string[] = Schema.decodeUnknownSync(Fixtures)(
  readFileSync(
    new URL("../../billing/test/fixtures/pro-lifecycle.json", import.meta.url),
    "utf-8"
  )
).map((event) => JSON.stringify(event));

const DURING_PERIOD = 1_793_000_000_000;

const ada = Schema.decodeSync(Account)({
  email: "user_ada@example.com",
  id: "user_ada",
  name: "Ada",
});

const sandbox = {
  livemode: false,
  prices: new Map([["price_1USIFA0ZnafJYNlYo9bbbD97", "Monthly"]]),
};

const withBilling = <A, E>(
  body: Effect.Effect<A, E, BillingStore | SqlExecutor>
) =>
  Effect.gen(function* provideBilling() {
    const base = yield* sqlJsJobStore;

    return yield* body.pipe(
      Effect.provide(billingStoreLayer.pipe(Layer.provideMerge(base)))
    );
  });

const addAda = SqlExecutor.use((sql) =>
  sql.batch("addMember", [
    statement(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)`,
      [ada.id, ada.name, ada.email]
    ),
  ])
);

const deliver = (payload: string) =>
  billingChangeOf(sandbox, payload).pipe(Effect.flatMap(applyBillingChange));

const renewsNow = BillingStore.use((store) =>
  store.subscriptionsOf(ada.id)
).pipe(
  Effect.map((subscriptions) => {
    const entitlement = entitlementOf(subscriptions, DURING_PERIOD);

    return Predicate.isTagged(entitlement, "Pro") ? entitlement.renews : null;
  })
);

const [, created = "", cancelled = "", resumed = ""] = lifecycle;

const { created: resumedSecond } = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ created: Schema.Int }))
)(resumed);

const resumedInTheSameSecond = (cancelId: string, resumeId: string) => {
  const cancel = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ created: Schema.Int }))
  )(cancelled);

  return {
    cancel: cancelled.replace(/"id":"evt_[^"]+"/u, `"id":"${cancelId}"`),
    resume: resumed
      .replace(/"id":"evt_[^"]+"/u, `"id":"${resumeId}"`)
      .replace(/"created":\d+,"data"/u, `"created":${cancel.created},"data"`),
  };
};

const checkoutWorld = () => {
  const checkouts: CheckoutRequest[] = [];
  const stripe = { down: false };

  const layer = Layer.succeed(
    Billing,
    Billing.of({
      checkout: (request) =>
        Effect.yieldNow.pipe(
          Effect.andThen(
            stripe.down
              ? Effect.fail(
                  new BillingUnavailable({ message: "Stripe is down." })
                )
              : Effect.sync(() => {
                  checkouts.push(request);

                  return {
                    id: `cs_test_${checkouts.length}`,
                    url: `https://checkout.stripe.test/${checkouts.length}`,
                  };
                })
          )
        ),
      createCustomer: () => Effect.succeed("cus_ada"),
      plans: [
        {
          amountCents: 900,
          interval: "month",
          intervalCount: 1,
          plan: "Monthly",
        },
        {
          amountCents: 9000,
          interval: "year",
          intervalCount: 1,
          plan: "Yearly",
        },
      ],
      portal: () => Effect.succeed("https://billing.stripe.test/portal"),
    })
  );

  return { checkouts, layer, stripe };
};

interface HandedOut {
  readonly expiresAt: number;
  paid: boolean;
  readonly plan: PlanValue;
  readonly url: string;
}

const Step = Schema.Union([
  Schema.TaggedStruct("Click", {
    plan: Schema.Literals(["Monthly", "Yearly"]),
    stripe: Schema.Literals(["up", "up", "down"]),
    tabs: Schema.Literals([1, 2]),
  }),
  Schema.TaggedStruct("Wait", {
    minutes: Schema.Literals([1, 34, 35, 36, 120]),
  }),
  Schema.TaggedStruct("Pay", {}),
  Schema.TaggedStruct("Webhook", {}),
]);

const projection = toRpc([startCheckout]);

const pressUpgrade = (
  world: ReturnType<typeof checkoutWorld>,
  plan: PlanValue = "Monthly"
) =>
  Effect.gen(function* upgrade() {
    const client = yield* RpcTest.makeClient(projection.group);

    return yield* client.startCheckout({ plan }).pipe(Effect.result);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      projection.layer.pipe(
        Layer.provide(world.layer),
        Layer.provide(
          Layer.succeed(CurrentViewer, Viewer.Member({ account: ada }))
        )
      )
    )
  );

describe("server-billing-webhook model replay", () => {
  it.effect(
    "AccountShowsLatestChange: a resume in the same second as the cancel leaves Pro renewing",
    () =>
      withBilling(
        Effect.gen(function* sameSecond() {
          yield* addAda;

          const events = resumedInTheSameSecond(
            "evt_zz_cancel",
            "evt_aa_resume"
          );

          yield* Effect.forEach(
            [created, events.cancel, events.resume],
            deliver,
            {
              discard: true,
            }
          );

          expect(yield* renewsNow).toBe(true);
        })
      )
  );

  it.effect(
    "AccountShowsLatestChange: a resume in the same second whose id sorts later leaves Pro renewing",
    () =>
      withBilling(
        Effect.gen(function* sameSecondOrderedIds() {
          yield* addAda;

          const events = resumedInTheSameSecond(
            "evt_aa_cancel",
            "evt_zz_resume"
          );

          yield* Effect.forEach(
            [events.resume, created, events.cancel],
            deliver,
            {
              discard: true,
            }
          );

          expect(yield* renewsNow).toBe(true);
        })
      )
  );

  it.effect(
    "a deletion stored before resumes had their own rank still beats a resume in its second",
    () =>
      withBilling(
        Effect.gen(function* storedDeletion() {
          yield* addAda;

          yield* SqlExecutor.use((sql) =>
            sql.batch("storeOldDeletion", [
              statement(
                `INSERT INTO subscriptions (subscription_id, account_id, plan, status, period_end, cancel_at_period_end, event_created, event_rank, event_id) VALUES ('sub_1USIZh0ZnafJYNlY3wCgw7iV', ?, 'Monthly', 'canceled', ?, 0, ?, 2, 'evt_0_old_deleted')`,
                [ada.id, DURING_PERIOD, resumedSecond]
              ),
            ])
          );

          yield* deliver(resumed);

          expect(yield* renewsNow).toBe(null);
        })
      )
  );

  it.effect(
    "NoRollbackToEarlierSecond: a replayed older cancel never overrides a later resume",
    () =>
      withBilling(
        Effect.gen(function* lateReplay() {
          yield* addAda;

          yield* Effect.forEach(
            [created, cancelled, resumed, cancelled, created],
            deliver,
            { discard: true }
          );

          expect(yield* renewsNow).toBe(true);
        })
      )
  );
});

describe("server-checkout model replay", () => {
  it.effect(
    "ChargedForOneProAtMost: a second Upgrade after paying, before Stripe reports it, opens no second checkout",
    () =>
      withBilling(
        Effect.gen(function* secondTab() {
          yield* addAda;
          const world = checkoutWorld();

          const first = yield* pressUpgrade(world);
          const second = yield* pressUpgrade(world);

          expect(first._tag).toBe("Success");
          expect(second).toEqual(first);
          expect(world.checkouts).toHaveLength(1);
        })
      )
  );

  it.effect(
    "ProMemberCannotStartCheckout: once Stripe reports the payment, Upgrade is refused",
    () =>
      withBilling(
        Effect.gen(function* afterWebhook() {
          yield* addAda;
          const world = checkoutWorld();

          expect((yield* pressUpgrade(world))._tag).toBe("Success");
          yield* deliver(created);

          const again = yield* pressUpgrade(world);

          expect(again._tag).toBe("Failure");
          expect(world.checkouts).toHaveLength(1);
        })
      )
  );

  it.effect(
    "an abandoned checkout frees the slot when its session expires",
    () =>
      withBilling(
        Effect.gen(function* afterExpiry() {
          yield* addAda;
          const world = checkoutWorld();

          const first = yield* pressUpgrade(world);

          yield* TestClock.adjust(CHECKOUT_OPEN_MILLIS);

          const second = yield* pressUpgrade(world, "Yearly");

          expect([first, second].map(Result.isSuccess)).toEqual([true, true]);
          expect(world.checkouts.map((request) => request.plan)).toEqual([
            "Monthly",
            "Yearly",
          ]);
        })
      )
  );

  it.effect("a Stripe failure frees the slot for the next click", () =>
    withBilling(
      Effect.gen(function* afterFailure() {
        yield* addAda;
        const world = checkoutWorld();

        world.stripe.down = true;
        const failed = yield* pressUpgrade(world);

        world.stripe.down = false;
        const retried = yield* pressUpgrade(world);

        expect([failed, retried].map(Result.isSuccess)).toEqual([false, true]);
        expect(world.checkouts).toHaveLength(1);
      })
    )
  );

  it.effect.prop(
    "OneOpenCheckout: any run of clicks, Stripe outages, waits, payments and webhooks hands out at most one open checkout and never blocks a click once it expires",
    { steps: Schema.Array(Step).check(Schema.isMaxLength(14)) },
    ({ steps }) =>
      withBilling(
        Effect.gen(function* anyRun() {
          yield* addAda;
          const world = checkoutWorld();
          const handedOut: HandedOut[] = [];
          const webhook = { delivered: false };

          const openAt = (now: number) =>
            handedOut.filter((session) => session.expiresAt > now);

          const click = (plan: PlanValue, tabs: number, held?: HandedOut) =>
            Effect.gen(function* clickTabs() {
              const before = world.checkouts.length;

              const urls = (yield* Effect.all(
                Array.from({ length: tabs }, () => pressUpgrade(world, plan)),
                { concurrency: "unbounded" }
              )).map((result) =>
                Result.isSuccess(result) ? result.success.url : null
              );

              expect(world.checkouts.length - before).toBeLessThanOrEqual(1);

              const opened = world.checkouts[before];

              if (opened !== undefined) {
                handedOut.push({
                  expiresAt: opened.expiresAt,
                  paid: false,
                  plan,
                  url: `https://checkout.stripe.test/${before + 1}`,
                });
              }

              if (webhook.delivered) {
                expect(urls).toEqual(urls.map(() => null));
              } else if (held === undefined) {
                const won = urls.filter((url) => url !== null);

                expect(won.length > 0).toBe(!world.stripe.down);
                expect(new Set(won).size).toBeLessThanOrEqual(1);
              } else {
                expect(urls).toEqual(
                  urls.map(() => (held.plan === plan ? held.url : null))
                );
              }
            });

          for (const step of steps) {
            const open = openAt(yield* Clock.currentTimeMillis);

            yield* Match.valueTags(step, {
              Click: ({ plan, stripe, tabs }) =>
                Effect.suspend(() => {
                  world.stripe.down = stripe === "down";

                  return click(plan, tabs, open[0]);
                }),
              Pay: () =>
                Effect.sync(() => {
                  const unpaid = open.find((session) => !session.paid);

                  if (unpaid !== undefined) {
                    unpaid.paid = true;
                  }
                }),
              Wait: ({ minutes }) => TestClock.adjust(minutes * 60_000),
              Webhook: () =>
                webhook.delivered || !open.some((session) => session.paid)
                  ? Effect.void
                  : deliver(created).pipe(
                      Effect.andThen(
                        Effect.sync(() => {
                          webhook.delivered = true;
                        })
                      )
                    ),
            });

            expect(
              openAt(yield* Clock.currentTimeMillis).filter(
                (session) => !session.paid
              ).length
            ).toBeLessThanOrEqual(1);
          }
        })
      )
  );
});
