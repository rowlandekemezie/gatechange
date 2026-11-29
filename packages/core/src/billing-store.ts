import { Context, Data } from "effect";
import type { Effect, Option } from "effect";

import type { AccountIdValue } from "./account.js";
import type { PlanValue, SubscriptionRecordValue } from "./entitlement.js";
import type { JobStoreUnavailable } from "./job-store-unavailable.js";

export interface CheckoutClaim {
  readonly account: AccountIdValue;
  readonly heldUntil: number;
  readonly plan: PlanValue;
  readonly startedAt: number;
}

export interface OpenedCheckout {
  readonly expiresAt: number;
  readonly sessionId: string;
  readonly url: string;
}

export type CheckoutSlotValue = Data.TaggedEnum<{
  Claimed: Record<never, never>;
  Open: {
    readonly expiresAt: number;
    readonly plan: PlanValue;
    readonly url: string;
  };
  Opening: Record<never, never>;
}>;

export const CheckoutSlot = Data.taggedEnum<CheckoutSlotValue>();

export class BillingStore extends Context.Service<
  BillingStore,
  {
    readonly accountOfCustomer: (
      customer: string
    ) => Effect.Effect<Option.Option<AccountIdValue>, JobStoreUnavailable>;
    readonly applySubscription: (
      record: SubscriptionRecordValue
    ) => Effect.Effect<boolean, JobStoreUnavailable>;
    readonly claimCheckout: (
      claim: CheckoutClaim
    ) => Effect.Effect<CheckoutSlotValue, JobStoreUnavailable>;
    readonly customerOf: (
      account: AccountIdValue
    ) => Effect.Effect<Option.Option<string>, JobStoreUnavailable>;
    readonly linkCustomer: (
      account: AccountIdValue,
      customer: string,
      at: number
    ) => Effect.Effect<void, JobStoreUnavailable>;
    readonly openCheckout: (
      claim: CheckoutClaim,
      opened: OpenedCheckout
    ) => Effect.Effect<boolean, JobStoreUnavailable>;
    readonly releaseCheckout: (
      claim: CheckoutClaim
    ) => Effect.Effect<void, JobStoreUnavailable>;
    readonly subscriptionsOf: (
      account: AccountIdValue
    ) => Effect.Effect<readonly SubscriptionRecordValue[], JobStoreUnavailable>;
  }
>()("@rat-stack/core/BillingStore") {}
