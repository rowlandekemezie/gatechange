import { AccountId, Plan } from "@rat-stack/core/contracts";
import { Schema } from "effect";
import { defineTaggedUnion } from "foldkit/schema";

export const FilterName = Schema.Literals([
  "age",
  "currency",
  "pay_floor",
  "region",
  "reset",
  "role",
  "salary_listed",
  "seniority",
  "sort",
]);

export type FilterNameValue = typeof FilterName.Type;

export const ApplySource = Schema.Literals(["board_row", "job_page"]);

export const ListingKind = Schema.Literals(["company", "role"]);

export type Properties = Readonly<Record<string, boolean | number | string>>;

export const AnalyticsEvent = defineTaggedUnion({
  AgentTokenCreated: {},
  AgentTokenRevoked: {},
  AgentsSectionViewed: {},
  ApplyClicked: { source: ApplySource },
  CheckoutStarted: { plan: Plan },
  FilterChanged: { filter: FilterName },
  InstantAlertsChanged: { enabled: Schema.Boolean },
  JobApplied: {},
  JobNotFound: {},
  JobOpened: {},
  JobSaved: {},
  ListingNotFound: { kind: ListingKind },
  PageViewed: { route: Schema.String },
  PricingViewed: {},
  ReadRateLimited: {},
  SavedSearchCreated: {},
  SearchNoResults: {
    emptySelection: Schema.Boolean,
    filterCount: Schema.Finite,
    queryLength: Schema.Finite,
  },
  SearchSubmitted: { queryLength: Schema.Finite },
  ShowMore: {},
  SignupStarted: { method: Schema.String },
});

export type AnalyticsEventValue = typeof AnalyticsEvent.Type;

export const eventNames: Readonly<Record<AnalyticsEventValue["_tag"], string>> =
  {
    AgentTokenCreated: "agent_token_created",
    AgentTokenRevoked: "agent_token_revoked",
    AgentsSectionViewed: "agents_section_viewed",
    ApplyClicked: "apply_clicked",
    CheckoutStarted: "checkout_started",
    FilterChanged: "filter_changed",
    InstantAlertsChanged: "instant_alerts_changed",
    JobApplied: "job_applied",
    JobNotFound: "job_not_found",
    JobOpened: "job_opened",
    JobSaved: "job_saved",
    ListingNotFound: "listing_not_found",
    PageViewed: "$pageview",
    PricingViewed: "pricing_viewed",
    ReadRateLimited: "read_rate_limited",
    SavedSearchCreated: "saved_search_created",
    SearchNoResults: "search_no_results",
    SearchSubmitted: "search_submitted",
    ShowMore: "show_more",
    SignupStarted: "signup_started",
  };

export const propertiesOf = ({
  _tag,
  ...properties
}: AnalyticsEventValue): Properties =>
  Object.fromEntries(
    Object.entries(properties).map(([name, value]) => [
      name.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`),
      value,
    ])
  );

export const AnalyticsCall = defineTaggedUnion({
  Anonymous: {},
  Identify: { userId: AccountId },
  Reset: {},
  Track: { event: AnalyticsEvent },
});

export type AnalyticsCallValue = typeof AnalyticsCall.Type;
