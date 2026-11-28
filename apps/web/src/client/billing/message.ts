import { Membership, Plan, PlanOffer } from "@rat-stack/core/contracts";
import { Schema } from "effect";
import { defineMessageUnion } from "foldkit/message";

export const Message = defineMessageUnion({
  ClickedChoosePlan: { plan: Plan },
  ClickedManageBilling: {},
  CompletedFetchMembership: {
    generation: Schema.Finite,
    membership: Schema.Option(Membership),
  },
  CompletedFetchPlans: { plans: Schema.Array(PlanOffer) },
  CompletedSetInstantAlerts: {
    generation: Schema.Finite,
    membership: Membership,
  },
  FailedBillingAction: { generation: Schema.Finite, message: Schema.String },
  ReturnedFromRedirect: {},
  ToggledInstantAlerts: { enabled: Schema.Boolean },
});

export type MessageValue = typeof Message.Type;
