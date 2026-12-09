import { Match, Schema } from "effect";

import type { MessageValue as AccountMessageValue } from "../account/message.js";
import { SessionState, SignInState } from "../account/model.js";
import type { SessionStateValue } from "../account/model.js";
import type { MessageValue as AgentTokensMessageValue } from "../agent-tokens/message.js";
import type { MessageValue as BillingMessageValue } from "../billing/message.js";
import { defaultFilters, hasNoSelection } from "../board/filters.js";
import type { FiltersValue } from "../board/filters.js";
import type { MessageValue } from "../board/message.js";
import { JobsState, JobState, ListingState } from "../board/model.js";
import type { ModelValue } from "../board/model.js";
import { Route } from "../route.js";
import type { RouteValue } from "../route.js";
import type { MessageValue as SavedSearchesMessageValue } from "../saved-searches/message.js";
import { AnalyticsCall, AnalyticsEvent } from "./calls.js";
import type {
  AnalyticsCallValue,
  AnalyticsEventValue,
  FilterNameValue,
} from "./calls.js";

export {
  AnalyticsCall,
  AnalyticsEvent,
  ApplySource,
  eventNames,
  FilterName,
  ListingKind,
  propertiesOf,
} from "./calls.js";

export type {
  AnalyticsCallValue,
  AnalyticsEventValue,
  FilterNameValue,
  Properties,
} from "./calls.js";

const track = (event: AnalyticsEventValue) => AnalyticsCall.Track({ event });

const FILTERS: Partial<Record<MessageValue["_tag"], FilterNameValue>> = {
  ChangedAge: "age",
  ChangedPayCurrency: "currency",
  ChangedPayFloor: "pay_floor",
  ChangedSort: "sort",
  ClickedAnySeniority: "seniority",
  ClickedResetFilters: "reset",
  ToggledRegionGroup: "region",
  ToggledRole: "role",
  ToggledSalaryListed: "salary_listed",
  ToggledSeniority: "seniority",
};

const none = (): readonly AnalyticsEventValue[] => [];

const accountEvents = Match.type<AccountMessageValue>().pipe(
  Match.tags({
    ClickedSocialSignIn: ({ provider }) => [
      AnalyticsEvent.SignupStarted({ method: provider }),
    ],
    SubmittedSignIn: () => [AnalyticsEvent.SignupStarted({ method: "email" })],
  }),
  Match.orElse(none)
);

const billingEvents = Match.type<BillingMessageValue>().pipe(
  Match.tags({
    ClickedChoosePlan: ({ plan }) => [AnalyticsEvent.CheckoutStarted({ plan })],
    CompletedSetInstantAlerts: ({ membership }) => [
      AnalyticsEvent.InstantAlertsChanged({
        enabled: membership.instantAlerts,
      }),
    ],
  }),
  Match.orElse(none)
);

const savedSearchEvents = Match.type<SavedSearchesMessageValue>().pipe(
  Match.tags({
    CompletedSaveSearch: ({ outcome }) =>
      outcome === "Saved" ? [AnalyticsEvent.SavedSearchCreated()] : [],
  }),
  Match.orElse(none)
);

const agentTokenEvents = Match.type<AgentTokensMessageValue>().pipe(
  Match.tags({
    CompletedIssueToken: () => [AnalyticsEvent.AgentTokenCreated()],
    CompletedRevokeToken: ({ ok }) =>
      ok ? [AnalyticsEvent.AgentTokenRevoked()] : [],
  }),
  Match.orElse(none)
);

const messageEvents = (
  message: MessageValue,
  before: ModelValue
): readonly AnalyticsEventValue[] => {
  const filter = FILTERS[message._tag];

  if (filter !== undefined) {
    return [AnalyticsEvent.FilterChanged({ filter })];
  }

  return Match.value(message).pipe(
    Match.tags({
      ChangedStage: ({ stage }) =>
        stage === "Applied" ? [AnalyticsEvent.JobApplied()] : [],
      ClickedLoadMore: () => [AnalyticsEvent.ShowMore()],
      ClickedMark: ({ kind }) => [
        kind === "Saved"
          ? AnalyticsEvent.JobSaved()
          : AnalyticsEvent.JobApplied(),
      ],
      GotAccountMessage: ({ message: inner }) =>
        Schema.is(SignInState.Editing)(before.account.signIn)
          ? accountEvents(inner)
          : [],
      GotAgentTokensMessage: ({ message: inner }) => agentTokenEvents(inner),
      GotBillingMessage: ({ message: inner }) => billingEvents(inner),
      GotSavedSearchesMessage: ({ message: inner }) => savedSearchEvents(inner),
      SubmittedSearch: () => [
        AnalyticsEvent.SearchSubmitted({
          queryLength: before.draftSearch.trim().length,
        }),
      ],
    }),
    Match.orElse(none)
  );
};

const pageOf = (route: RouteValue) =>
  Schema.is(Route.Board)(route) ? route._tag : JSON.stringify(route);

const routeEvents = (route: RouteValue): readonly AnalyticsEventValue[] => [
  AnalyticsEvent.PageViewed({ route: route._tag }),
  ...(Schema.is(Route.Job)(route) ? [AnalyticsEvent.JobOpened()] : []),
  ...(Schema.is(Route.Pricing)(route) ? [AnalyticsEvent.PricingViewed()] : []),
];

const NARROWING_FILTERS = [
  "maxAgeDays",
  "regionGroups",
  "roles",
  "salaryFloor",
  "salaryListed",
  "seniorities",
] as const satisfies readonly (keyof FiltersValue)[];

const filterCountOf = (filters: FiltersValue) =>
  NARROWING_FILTERS.filter(
    (name) =>
      JSON.stringify(filters[name]) !== JSON.stringify(defaultFilters[name])
  ).length;

const emptyBoardEvents = ({
  filters,
  jobs,
  route,
}: ModelValue): readonly AnalyticsEventValue[] =>
  Schema.is(Route.Board)(route) &&
  Schema.is(JobsState.Loaded)(jobs) &&
  jobs.total === 0
    ? [
        AnalyticsEvent.SearchNoResults({
          emptySelection: hasNoSelection(filters),
          filterCount: filterCountOf(filters),
          queryLength: filters.search.trim().length,
        }),
      ]
    : [];

const missingJobEvents = ({
  job,
}: ModelValue): readonly AnalyticsEventValue[] =>
  Schema.is(JobState.Missing)(job) ? [AnalyticsEvent.JobNotFound()] : [];

const emptyListingEvents = ({
  listing,
}: ModelValue): readonly AnalyticsEventValue[] =>
  Schema.is(ListingState.Loaded)(listing) && listing.total === 0
    ? [
        AnalyticsEvent.ListingNotFound({
          kind: Schema.is(Route.Company)(listing.route) ? "company" : "role",
        }),
      ]
    : [];

const outcomeEvents = (
  before: ModelValue | undefined,
  after: ModelValue
): readonly AnalyticsEventValue[] => [
  ...(before?.jobs === after.jobs ? [] : emptyBoardEvents(after)),
  ...(before?.job === after.job ? [] : missingJobEvents(after)),
  ...(before?.listing === after.listing ? [] : emptyListingEvents(after)),
];

const isSignedIn = Schema.is(SessionState.SignedIn);

const isChecking = Schema.is(SessionState.Checking);

const sessionCalls = (
  before: SessionStateValue,
  after: ModelValue
): readonly AnalyticsCallValue[] => {
  const { session } = after.account;

  if (isSignedIn(session) && !isSignedIn(before)) {
    return [AnalyticsCall.Identify({ userId: session.account.id })];
  }

  if (isSignedIn(before) && !isSignedIn(session)) {
    return [AnalyticsCall.Reset()];
  }

  return isChecking(before) && !isChecking(session)
    ? [AnalyticsCall.Anonymous()]
    : [];
};

export const callsOf = (
  message: MessageValue,
  before: ModelValue,
  after: ModelValue
): readonly AnalyticsCallValue[] => [
  ...(pageOf(before.route) === pageOf(after.route)
    ? []
    : routeEvents(after.route).map(track)),
  ...messageEvents(message, before).map(track),
  ...outcomeEvents(before, after).map(track),
  ...sessionCalls(before.account.session, after),
];

export const landingCallsOf = (model: ModelValue) =>
  [...routeEvents(model.route), ...outcomeEvents(undefined, model)].map(track);
