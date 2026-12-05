import {
  ACCOUNT_PATH,
  regionGroups,
  roleLevels,
  seniorities,
} from "@rat-stack/core/contracts";
import { Array, Option, Predicate, Schema, pipe } from "effect";
import { Command, Update } from "foldkit";
import { UrlRequest } from "foldkit/navigation";
import { modifyFields } from "foldkit/struct";
import type { Url } from "foldkit/url";

import type { AuthClient } from "../account/auth-client.js";
import type { MessageValue as AccountMessageValue } from "../account/message.js";
import { SessionState } from "../account/model.js";
import type { ModelValue as AccountModelValue } from "../account/model.js";
import * as Account from "../account/update.js";
import type { MessageValue as AgentTokensMessageValue } from "../agent-tokens/message.js";
import type { ModelValue as AgentTokensModelValue } from "../agent-tokens/model.js";
import * as AgentTokens from "../agent-tokens/update.js";
import type { MessageValue as BillingMessageValue } from "../billing/message.js";
import { isProMember, MembershipState } from "../billing/model.js";
import type { ModelValue as BillingModelValue } from "../billing/model.js";
import * as Billing from "../billing/update.js";
import type { MessageValue as ConnectMessageValue } from "../connect/message.js";
import { ConnectState } from "../connect/model.js";
import type { ModelValue as ConnectModelValue } from "../connect/model.js";
import * as Connect from "../connect/update.js";
import type { ListingRouteValue } from "../listing.js";
import { addressOf, boardUrl, Route, routeOfUrl } from "../route.js";
import type { AccountNoticeValue, RouteValue } from "../route.js";
import type { MessageValue as SavedSearchesMessageValue } from "../saved-searches/message.js";
import type { ModelValue as SavedSearchesModelValue } from "../saved-searches/model.js";
import * as SavedSearches from "../saved-searches/update.js";
import {
  CopyText,
  FetchCompanyIntel,
  FetchJob,
  FetchJobs,
  FetchListing,
  FetchMoreJobs,
  FetchStats,
  ForgetSignInToken,
  ForgetStoredShortlist,
  ImportStoredShortlist,
  KeepUnsentMarks,
  LoadUrl,
  PushUrl,
  ReadShortlist,
  ReplaceUrl,
  ScrollToFragment,
  ScrollToTop,
  SendTrackerChange,
  SyncTracker,
  WriteShortlist,
} from "./command.js";
import {
  DEFAULT_PAY_CURRENCY,
  defaultFilters,
  Filters,
  hasNoSelection,
  hasProSelection,
  queryOf,
  toggled,
} from "./filters.js";
import type { FiltersValue } from "./filters.js";
import { Message } from "./message.js";
import type { MessageValue } from "./message.js";
import {
  ImportOffer,
  IntelState,
  JobsState,
  JobState,
  ListingState,
  MoreState,
  Preload,
  StatsState,
  TrackerChange,
  TrackerState,
  TrackerWrite,
} from "./model.js";
import type {
  FlagsValue,
  ImportOfferValue,
  MarkedJobValue,
  MarkKindValue,
  ModelValue,
  PreloadValue,
  QueuedWriteValue,
  RemoteTrackerValue,
  TrackerChangeValue,
  TrackerWriteValue,
} from "./model.js";
import type { JobQueries } from "./queries.js";
import {
  changedTracker,
  offerAfterFailure,
  offerAfterSync,
  trackRequestOf,
  unloadedTracker,
} from "./tracker.js";

type UpdateReturn = Update.Return<
  ModelValue,
  MessageValue,
  JobQueries | AuthClient
>;

const accountChild = {
  read: (model: ModelValue) => Option.some(model.account),
  toParentMessage: (message: AccountMessageValue) =>
    Message.GotAccountMessage({ message }),
  write: (model: ModelValue, account: AccountModelValue) =>
    modifyFields(model, { account: () => account }),
};

const foldAccount = Update.foldChild({
  ...accountChild,
  update: Account.update,
});

const foldAccountEntered = Update.foldChildStep({
  ...accountChild,
  update: Account.entered,
});

const foldConfirmEntered = (token: string) =>
  Update.foldChildStep({
    ...accountChild,
    update: Account.enteredConfirm(token),
  });

const foldAccountReturning = (returnPath: string) =>
  Update.foldChildStep({
    ...accountChild,
    update: Account.returningTo(returnPath),
  });

const connectChild = {
  read: (model: ModelValue) => Option.some(model.connect),
  toParentMessage: (message: ConnectMessageValue) =>
    Message.GotConnectMessage({ message }),
  write: (model: ModelValue, connect: ConnectModelValue) =>
    modifyFields(model, { connect: () => connect }),
};

const foldConnect = Update.foldChild({
  ...connectChild,
  update: Connect.update,
});

const foldConnectSignedIn = Update.foldChildStep({
  ...connectChild,
  update: Connect.signedIn,
});

const foldConnectEntered = (search: string) =>
  Update.foldChildStep({
    ...connectChild,
    update: () => Connect.entered(search),
  });

const savedSearchesChild = {
  read: (model: ModelValue) => Option.some(model.savedSearches),
  toParentMessage: (message: SavedSearchesMessageValue) =>
    Message.GotSavedSearchesMessage({ message }),
  write: (model: ModelValue, savedSearches: SavedSearchesModelValue) =>
    modifyFields(model, { savedSearches: () => savedSearches }),
};

const foldSavedSearches = Update.foldChild({
  ...savedSearchesChild,
  update: SavedSearches.update,
});

const foldSavedSearchesEntered = Update.foldChildStep({
  ...savedSearchesChild,
  update: SavedSearches.entered,
});

const agentTokensChild = {
  read: (model: ModelValue) => Option.some(model.agentTokens),
  toParentMessage: (message: AgentTokensMessageValue) =>
    Message.GotAgentTokensMessage({ message }),
  write: (model: ModelValue, agentTokens: AgentTokensModelValue) =>
    modifyFields(model, { agentTokens: () => agentTokens }),
};

const foldAgentTokens = Update.foldChild({
  ...agentTokensChild,
  update: AgentTokens.update,
});

const foldAgentTokensEntered = Update.foldChildStep({
  ...agentTokensChild,
  update: AgentTokens.entered,
});

const billingChild = {
  read: (model: ModelValue) => Option.some(model.billing),
  toParentMessage: (message: BillingMessageValue) =>
    Message.GotBillingMessage({ message }),
  write: (model: ModelValue, billing: BillingModelValue) =>
    modifyFields(model, { billing: () => billing }),
};

const foldBilling = Update.foldChild({
  ...billingChild,
  update: Billing.update,
});

const foldBillingStep = (
  step: (
    billing: BillingModelValue
  ) => Update.Return<BillingModelValue, BillingMessageValue, JobQueries>
) =>
  Update.foldChildStep({
    ...billingChild,
    update: step,
  });

const isSignedIn = (model: ModelValue) =>
  Schema.is(SessionState.SignedIn)(model.account.session);

const enteredBilling = (model: ModelValue, afterCheckout: boolean) =>
  foldBillingStep((billing) =>
    Billing.entered(billing, { afterCheckout, isSignedIn: isSignedIn(model) })
  )(model);

const joined = (
  first: UpdateReturn,
  andThen: (model: ModelValue) => UpdateReturn
) => {
  const second = andThen(first.model);

  return {
    commands: [...(first.commands ?? []), ...(second.commands ?? [])],
    model: second.model,
  };
};

const enteredAccount = (
  model: ModelValue,
  notice: AccountNoticeValue
): UpdateReturn =>
  joined(
    joined(
      joined(foldAccountEntered(model), foldSavedSearchesEntered),
      (next) =>
        isSignedIn(next) ? foldAgentTokensEntered(next) : { model: next }
    ),
    (next) => enteredBilling(next, notice === "CheckoutDone")
  );

const sameFilters = Schema.toEquivalence(Filters);

const sameRoute = Schema.toEquivalence(Route);

const keepingRoles = (jobs: typeof JobsState.Type) =>
  (Schema.is(JobsState.Loaded)(jobs) ||
    Schema.is(JobsState.Refreshing)(jobs)) &&
  Array.isReadonlyArrayNonEmpty(jobs.jobs)
    ? JobsState.Refreshing({
        generatedAt: jobs.generatedAt,
        jobs: jobs.jobs,
        total: jobs.total,
      })
    : JobsState.Loading();

const withFilters = (
  model: ModelValue,
  filters: FiltersValue
): UpdateReturn => {
  const generation = model.generation + 1;

  const nextModel = modifyFields(model, {
    filters: () => filters,
    generation: () => generation,
    more: () => MoreState.Idle(),
    savedSearches: SavedSearches.filtersChanged(filters),
  });

  if (hasNoSelection(filters)) {
    return {
      model: modifyFields(nextModel, {
        jobs: () => JobsState.Loaded({ generatedAt: 0, jobs: [], total: 0 }),
      }),
    };
  }

  return {
    commands: [FetchJobs({ generation, query: queryOf(filters, 0) })],
    model: modifyFields(nextModel, { jobs: keepingRoles }),
  };
};

const visiting = (
  step: UpdateReturn,
  visit: typeof PushUrl | typeof ReplaceUrl,
  url: string
): UpdateReturn => ({
  commands: [...(step.commands ?? []), visit({ url })],
  model: modifyFields(step.model, {
    awaitingEcho: (pending) => [...pending, url],
  }),
});

const navigatedTo = (model: ModelValue, filters: FiltersValue): UpdateReturn =>
  visiting(
    withFilters(model, filters),
    Schema.is(Route.Board)(model.route) && sameFilters(filters, model.filters)
      ? ReplaceUrl
      : PushUrl,
    boardUrl(filters)
  );

const followedEntitlement = (
  previous: ModelValue,
  step: UpdateReturn
): UpdateReturn => {
  if (
    !isProMember(previous.billing) &&
    isProMember(step.model.billing) &&
    Schema.is(Route.Board)(step.model.route) &&
    hasProSelection(step.model.filters)
  ) {
    return joined(step, (next) => withFilters(next, next.filters));
  }

  return isProMember(previous.billing) &&
    (Schema.is(SessionState.SignedOut)(step.model.account.session) ||
      (Schema.is(MembershipState.Loaded)(step.model.billing.membership) &&
        !isProMember(step.model.billing)))
    ? joined(step, (next) => {
        const filters = {
          ...next.filters,
          salaryFloor: null,
          salaryListed: false,
          seniorities: [],
        };

        const reset = withFilters(next, filters);

        return Schema.is(Route.Board)(next.route)
          ? visiting(reset, ReplaceUrl, boardUrl(filters))
          : reset;
      })
    : step;
};

const listedJob = (model: ModelValue, id: string) =>
  Schema.is(JobsState.Loaded)(model.jobs)
    ? Array.findFirst(model.jobs.jobs, (job) => job.id === id)
    : Option.none();

const settledJobId = (model: ModelValue) =>
  JobState.match<Option.Option<string>>(model.job, {
    Failed: () => Option.none(),
    Found: ({ job }) => Option.some(job.id),
    Loading: () => Option.none(),
    Missing: ({ id }) => Option.some(id),
    NotAsked: () => Option.none(),
  });

const enteredJob = (model: ModelValue, id: string): UpdateReturn =>
  Option.contains(settledJobId(model), id)
    ? { model }
    : Option.match(listedJob(model, id), {
        onNone: () => ({
          commands: [FetchJob({ id })],
          model: modifyFields(model, { job: () => JobState.Loading({ id }) }),
        }),
        onSome: (job) => ({
          model: modifyFields(model, { job: () => JobState.Found({ job }) }),
        }),
      });

const listingRouteOf = (model: ModelValue) =>
  Schema.is(ListingState.NotAsked)(model.listing)
    ? Option.none()
    : Option.some(model.listing.route);

const enteredListing = (
  model: ModelValue,
  route: ListingRouteValue
): UpdateReturn =>
  Schema.is(ListingState.Loaded)(model.listing) &&
  sameRoute(model.listing.route, route)
    ? { model }
    : {
        commands: [FetchListing({ route })],
        model: modifyFields(model, {
          listing: () => ListingState.Loading({ route }),
        }),
      };

const isAwaitingListing = (model: ModelValue, route: ListingRouteValue) =>
  Schema.is(ListingState.Loading)(model.listing) &&
  Option.exists(listingRouteOf(model), (pending) => sameRoute(pending, route));

const connectReturnPath = (model: ModelValue) =>
  Schema.is(ConnectState.Ready)(model.connect.state)
    ? model.connect.state.request.authorizePath
    : ACCOUNT_PATH;

const enteredConnect = (model: ModelValue, search: string): UpdateReturn =>
  joined(
    joined(
      joined(foldConnectEntered(search)(model), (next) =>
        foldAccountReturning(connectReturnPath(next))(next)
      ),
      (next) => enteredBilling(next, false)
    ),
    (next) => (isSignedIn(next) ? foldConnectSignedIn(next) : { model: next })
  );

const entered = (
  model: ModelValue,
  route: RouteValue,
  search: string
): UpdateReturn => {
  const routed = modifyFields(model, {
    agentTokens: (tokens) =>
      Schema.is(Route.Account)(model.route) && !Schema.is(Route.Account)(route)
        ? AgentTokens.left(tokens)
        : tokens,
    route: () => route,
  });

  return Route.match<UpdateReturn>(route, {
    Account: ({ notice }) => enteredAccount(routed, notice),
    Board: ({ filters }) =>
      Schema.is(JobsState.NotAsked)(model.jobs) ||
      !sameFilters(filters, model.filters)
        ? withFilters(
            modifyFields(routed, { draftSearch: () => filters.search }),
            filters
          )
        : { model: routed },
    Company: (company) => enteredListing(routed, company),
    ConfirmSignIn: ({ token }) =>
      joined(foldConfirmEntered(token)(routed), (next) => ({
        commands: [ForgetSignInToken()],
        model: next,
      })),
    Connect: () => enteredConnect(routed, search),
    Information: () => ({ model: routed }),
    Job: ({ id }) => enteredJob(routed, id),
    NotFound: () => ({ model: routed }),
    Pricing: () => enteredBilling(routed, false),
    Role: (role) => enteredListing(routed, role),
    Shortlist: () => ({ model: routed }),
  });
};

const withStats = (step: UpdateReturn): UpdateReturn =>
  Schema.is(Route.Board)(step.model.route) &&
  Schema.is(StatsState.Unavailable)(step.model.stats)
    ? { ...step, commands: [...(step.commands ?? []), FetchStats()] }
    : step;

const arrivedAt = (model: ModelValue, url: Url): UpdateReturn => {
  const route = routeOfUrl(url);

  const routed = withStats(
    entered(
      model,
      route,
      Option.getOrElse(url.search, () => "")
    )
  );

  const address = addressOf(url);

  const canonical = Schema.is(Route.Board)(route)
    ? boardUrl(route.filters)
    : address;

  return canonical === address
    ? routed
    : visiting(routed, ReplaceUrl, canonical);
};

const hrefOf = (url: Url) =>
  Option.match(url.hash, {
    onNone: () => addressOf(url),
    onSome: (fragment) => `${addressOf(url)}#${fragment}`,
  });

const landedAt = (model: ModelValue, url: Url): UpdateReturn => {
  const step = arrivedAt(model, url);

  const landing = Option.match(url.hash, {
    onNone: () =>
      step.model.route._tag === model.route._tag ? [] : [ScrollToTop()],
    onSome: (fragment) => [ScrollToFragment({ fragment })],
  });

  return { ...step, commands: [...(step.commands ?? []), ...landing] };
};

const echoed = (model: ModelValue, url: Url): UpdateReturn => {
  const address = hrefOf(url);

  return Option.match(
    pipe(
      model.awaitingEcho,
      Array.findFirstIndex((sent) => sent === address)
    ),
    {
      onNone: () =>
        arrivedAt(modifyFields(model, { awaitingEcho: () => [] }), url),
      onSome: (index) => {
        const later = model.awaitingEcho.slice(index + 1);
        const settled = modifyFields(model, { awaitingEcho: () => later });

        return Array.isReadonlyArrayEmpty(later)
          ? landedAt(settled, url)
          : { model: settled };
      },
    }
  );
};

const isAwaitingJob = (model: ModelValue, id: string) =>
  Schema.is(JobState.Loading)(model.job) && model.job.id === id;

const shortlistWith = (
  model: ModelValue,
  marks: readonly MarkedJobValue[]
): UpdateReturn => ({
  commands: [WriteShortlist({ marks })],
  model: modifyFields(model, { marks: () => marks }),
});

const remoteOf = (model: ModelValue): Option.Option<RemoteTrackerValue> =>
  Schema.is(TrackerState.Remote)(model.tracker)
    ? Option.some(model.tracker)
    : Option.none();

const synced = (model: ModelValue): UpdateReturn => {
  const revision = model.trackerRevision + 1;

  return {
    commands: [SyncTracker({ revision })],
    model: modifyFields(model, { trackerRevision: () => revision }),
  };
};

const writeCommand = ({ revision, write }: QueuedWriteValue) =>
  TrackerWrite.match(write, {
    Change: ({ change }) => SendTrackerChange({ change, revision }),
    Import: () => ImportStoredShortlist({ revision }),
  });

const queuedWrite = (
  model: ModelValue,
  shown: RemoteTrackerValue,
  write: TrackerWriteValue
): UpdateReturn => {
  const queued = { revision: model.trackerRevision + 1, write };

  return {
    commands: Array.isReadonlyArrayEmpty(shown.writes)
      ? [writeCommand(queued)]
      : [],
    model: modifyFields(model, {
      tracker: () =>
        TrackerState.Remote({ ...shown, writes: [...shown.writes, queued] }),
      trackerRevision: () => queued.revision,
    }),
  };
};

const sentChange = (
  model: ModelValue,
  tracker: RemoteTrackerValue,
  change: TrackerChangeValue
): UpdateReturn =>
  queuedWrite(
    model,
    changedTracker(
      TrackerState.Remote({ ...tracker, problem: Option.none() }),
      change
    ),
    TrackerWrite.Change({ change })
  );

const marked = (
  model: ModelValue,
  job: MarkedJobValue,
  kind: MarkKindValue
): UpdateReturn =>
  Option.match(remoteOf(model), {
    onNone: () =>
      shortlistWith(model, [
        { ...job, kind },
        ...pipe(
          model.marks,
          Array.filter((mark) => mark.id !== job.id)
        ),
      ]),
    onSome: (tracker) =>
      sentChange(
        model,
        tracker,
        TrackerChange.Track({ job: trackRequestOf(job, kind) })
      ),
  });

const unmarked = (model: ModelValue, id: string): UpdateReturn =>
  Option.match(remoteOf(model), {
    onNone: () =>
      shortlistWith(
        model,
        pipe(
          model.marks,
          Array.filter((mark) => mark.id !== id)
        )
      ),
    onSome: (tracker) =>
      sentChange(model, tracker, TrackerChange.Untrack({ jobId: id })),
  });

const withTrackedJob = (
  model: ModelValue,
  jobId: string,
  change: (
    tracker: RemoteTrackerValue,
    job: RemoteTrackerValue["jobs"][number]
  ) => UpdateReturn
): UpdateReturn =>
  pipe(
    remoteOf(model),
    Option.flatMap((tracker) =>
      pipe(
        Array.findFirst(tracker.jobs, (job) => job.jobId === jobId),
        Option.map((job) => change(tracker, job))
      )
    ),
    Option.getOrElse(() => ({ model }))
  );

const isCurrentRevision = (model: ModelValue, revision: number) =>
  revision === model.trackerRevision;

interface FinishedWrite {
  readonly commands: readonly ReturnType<typeof writeCommand>[];
  readonly tracker: RemoteTrackerValue;
}

const finishedWrite = (
  model: ModelValue,
  revision: number
): Option.Option<FinishedWrite> =>
  pipe(
    remoteOf(model),
    Option.filter((tracker) =>
      Option.exists(
        Array.head(tracker.writes),
        (head) => head.revision === revision
      )
    ),
    Option.map((tracker) => {
      const rest = tracker.writes.slice(1);

      return {
        commands: pipe(
          Array.head(rest),
          Option.map(writeCommand),
          Option.toArray
        ),
        tracker: TrackerState.Remote({ ...tracker, writes: rest }),
      };
    })
  );

const withServerJobs = (
  tracker: RemoteTrackerValue,
  jobs: RemoteTrackerValue["jobs"]
): RemoteTrackerValue =>
  Array.reduce(
    tracker.writes,
    TrackerState.Remote({ ...tracker, adding: [], jobs, loaded: true }),
    (shown, { write }) =>
      TrackerWrite.match(write, {
        Change: ({ change }) => changedTracker(shown, change),
        Import: () => shown,
      })
  );

const withTracker = (model: ModelValue, tracker: RemoteTrackerValue) =>
  modifyFields(model, { tracker: () => TrackerState.Remote(tracker) });

const withServerList = (model: ModelValue, tracker: RemoteTrackerValue) =>
  modifyFields(withTracker(model, tracker), { marks: () => [] });

const withTrackerProblem = (model: ModelValue, message: string): ModelValue =>
  Option.match(remoteOf(model), {
    onNone: () => model,
    onSome: (tracker) =>
      modifyFields(model, {
        tracker: () =>
          TrackerState.Remote({ ...tracker, problem: Option.some(message) }),
      }),
  });

const withOffer = (
  model: ModelValue,
  next: (offer: ImportOfferValue) => ImportOfferValue
): ModelValue =>
  Option.match(remoteOf(model), {
    onNone: () => model,
    onSome: (tracker) =>
      modifyFields(model, {
        tracker: () =>
          TrackerState.Remote({ ...tracker, offer: next(tracker.offer) }),
      }),
  });

const movedShortlist = (model: ModelValue): UpdateReturn =>
  pipe(
    remoteOf(model),
    Option.flatMap((tracker) =>
      pipe(
        Option.some(tracker.offer),
        Option.filter(Schema.is(ImportOffer.Asking)),
        Option.map(({ count }) =>
          queuedWrite(
            model,
            TrackerState.Remote({
              ...tracker,
              offer: ImportOffer.Moving({ count }),
            }),
            TrackerWrite.Import()
          )
        )
      )
    ),
    Option.getOrElse(() => ({ model }))
  );

const followedBilling = (step: UpdateReturn): UpdateReturn =>
  SessionState.match<UpdateReturn>(step.model.account.session, {
    Checking: () => step,
    SignedIn: () =>
      joined(joined(step, foldBillingStep(Billing.signedIn)), (next) =>
        Schema.is(Route.Connect)(next.route)
          ? foldConnectSignedIn(next)
          : { model: next }
      ),
    SignedOut: () => ({
      ...step,
      model: modifyFields(step.model, {
        agentTokens: AgentTokens.invalidated,
        billing: Billing.signedOut,
      }),
    }),
  });

const unsentChanges = (
  tracker: RemoteTrackerValue
): readonly TrackerChangeValue[] =>
  Array.flatMap(tracker.writes.slice(1), ({ write }) =>
    TrackerWrite.match(write, {
      Change: ({ change }) => [change],
      Import: () => [],
    })
  );

const followedSession = (taken: UpdateReturn): UpdateReturn => {
  const step = followedBilling(taken);
  const { account, tracker } = step.model;
  const isLocal = Schema.is(TrackerState.Local)(tracker);

  if (Schema.is(SessionState.SignedIn)(account.session) && isLocal) {
    const sync = synced(
      modifyFields(step.model, { tracker: () => unloadedTracker })
    );

    return {
      commands: [...(step.commands ?? []), ...(sync.commands ?? [])],
      model: sync.model,
    };
  }

  if (Schema.is(SessionState.SignedOut)(account.session) && !isLocal) {
    const unsent = pipe(
      remoteOf(step.model),
      Option.map(unsentChanges),
      Option.getOrElse(() => [])
    );

    return {
      commands: [
        ...(step.commands ?? []),
        Array.isReadonlyArrayEmpty(unsent)
          ? ReadShortlist()
          : KeepUnsentMarks({ changes: unsent }),
      ],
      model: modifyFields(step.model, {
        marks: () => [],
        tracker: () => TrackerState.Local(),
      }),
    };
  }

  return step;
};

export const routing = {
  onUrlChange: (url: Url) => Message.ChangedUrl({ url }),
  onUrlRequest: (request: UrlRequest) => Message.ClickedLink({ request }),
};

const preloaded = (model: ModelValue, preload: PreloadValue): ModelValue => {
  const { route } = model;

  return Preload.match<ModelValue>(preload, {
    Board: ({ filters, generatedAt, jobs, stats, total }) =>
      Schema.is(Route.Board)(route) && sameFilters(route.filters, filters)
        ? modifyFields(model, {
            draftSearch: () => filters.search,
            filters: () => filters,
            jobs: () => JobsState.Loaded({ generatedAt, jobs, total }),
            stats: () =>
              stats === null
                ? StatsState.Unavailable()
                : StatsState.Loaded({ stats }),
          })
        : model,
    Job: ({ job }) =>
      Schema.is(Route.Job)(route) && route.id === job.id
        ? modifyFields(model, { job: () => JobState.Found({ job }) })
        : model,
    JobMissing: () =>
      Schema.is(Route.Job)(route)
        ? modifyFields(model, { job: () => JobState.Missing({ id: route.id }) })
        : model,
    Listing: ({ generatedAt, jobs, summary, total }) =>
      Schema.is(Route.Company)(route) || Schema.is(Route.Role)(route)
        ? modifyFields(model, {
            listing: () =>
              ListingState.Loaded({ generatedAt, jobs, route, summary, total }),
          })
        : model,
    Nothing: () => model,
  });
};

export const init = (flags: FlagsValue, url: Url): UpdateReturn => {
  const account = Account.init();
  const agentTokens = AgentTokens.init();
  const billing = Billing.init();
  const connect = Connect.init();
  const savedSearches = SavedSearches.init();

  const routed = arrivedAt(
    preloaded(
      {
        account: account.model,
        agentTokens: agentTokens.model,
        awaitingEcho: [],
        billing: billing.model,
        connect: connect.model,
        copied: Option.none(),
        draftSearch: "",
        filters: defaultFilters,
        filtersOpen: false,
        generation: 0,
        intel: IntelState.NotAsked(),
        job: JobState.NotAsked(),
        jobs: JobsState.NotAsked(),
        listing: ListingState.NotAsked(),
        marks: [],
        more: MoreState.Idle(),
        origin: flags.origin,
        proFiltersOpen: false,
        route: routeOfUrl(url),
        savedSearches: savedSearches.model,
        stats: StatsState.Unavailable(),
        tracker: TrackerState.Local(),
        trackerRevision: 0,
      },
      flags.preload
    ),
    url
  );

  return {
    commands: [
      ...(routed.commands ?? []),
      ReadShortlist(),
      ...Command.mapMessages(account.commands, accountChild.toParentMessage),
      ...Command.mapMessages(
        billing.commands ?? [],
        billingChild.toParentMessage
      ),
    ],
    model: modifyFields(routed.model, {
      filtersOpen: () => hasProSelection(routed.model.filters),
      proFiltersOpen: () => hasProSelection(routed.model.filters),
    }),
  };
};

const withCompanyIntel = (step: UpdateReturn): UpdateReturn => {
  const { model } = step;

  if (!Schema.is(Route.Company)(model.route) || !isProMember(model.billing)) {
    return step;
  }

  const { slug } = model.route;

  if (
    !Schema.is(IntelState.NotAsked)(model.intel) &&
    model.intel.slug === slug
  ) {
    return step;
  }

  return {
    commands: [...(step.commands ?? []), FetchCompanyIntel({ slug })],
    model: modifyFields(model, { intel: () => IntelState.Loading({ slug }) }),
  };
};

const isAwaitingIntel = (model: ModelValue, slug: string) =>
  Schema.is(IntelState.Loading)(model.intel) && model.intel.slug === slug;

const handled = (model: ModelValue, message: MessageValue): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    ChangedAge: ({ maxAgeDays }) =>
      navigatedTo(model, { ...model.filters, maxAgeDays }),
    ChangedNotes: ({ jobId, notes }) =>
      withTrackedJob(model, jobId, (tracker, job) =>
        job.notes === notes
          ? { model }
          : sentChange(model, tracker, TrackerChange.Note({ jobId, notes }))
      ),
    ChangedPayCurrency: ({ currency }) =>
      model.filters.salaryFloor === null
        ? { model }
        : navigatedTo(model, {
            ...model.filters,
            salaryFloor: { ...model.filters.salaryFloor, currency },
          }),
    ChangedPayFloor: ({ amount }) =>
      navigatedTo(model, {
        ...model.filters,
        salaryFloor:
          amount === null
            ? null
            : {
                amount,
                currency:
                  model.filters.salaryFloor?.currency ?? DEFAULT_PAY_CURRENCY,
              },
      }),
    ChangedSort: ({ sort }) => navigatedTo(model, { ...model.filters, sort }),
    ChangedStage: ({ jobId, stage }) =>
      withTrackedJob(model, jobId, (tracker, job) =>
        job.stage === stage
          ? { model }
          : sentChange(
              model,
              tracker,
              TrackerChange.Track({
                job: { jobId, snapshot: job.snapshot, stage },
              })
            )
      ),
    ChangedUrl: ({ url }) => echoed(model, url),
    ClickedAnySeniority: () =>
      navigatedTo(model, { ...model.filters, seniorities: [] }),
    ClickedClearMark: ({ id }) => unmarked(model, id),
    ClickedCopy: ({ text }) => ({ commands: [CopyText({ text })], model }),
    ClickedFilters: () => ({
      model: modifyFields(model, { filtersOpen: (isOpen) => !isOpen }),
    }),
    ClickedKeepShortlist: () => ({
      model: withOffer(model, (offer) =>
        Schema.is(ImportOffer.Asking)(offer) ? ImportOffer.Declined() : offer
      ),
    }),
    ClickedLink: ({ request }) =>
      UrlRequest.match(request, {
        External: ({ href }) => ({ commands: [LoadUrl({ href })], model }),
        Internal: ({ url }) =>
          visiting(
            { model },
            sameRoute(routeOfUrl(url), model.route) ? ReplaceUrl : PushUrl,
            hrefOf(url)
          ),
      }),
    ClickedLoadMore: () => {
      if (!Schema.is(JobsState.Loaded)(model.jobs)) {
        return { model };
      }

      return {
        commands: [
          FetchMoreJobs({
            generation: model.generation,
            query: queryOf(model.filters, model.jobs.jobs.length),
          }),
        ],
        model: modifyFields(model, { more: () => MoreState.Loading() }),
      };
    },
    ClickedMark: ({ job, kind }) =>
      marked(
        model,
        {
          company: job.company,
          id: job.id,
          kind,
          location: job.location,
          title: job.title,
          url: job.url,
        },
        kind
      ),
    ClickedMoveShortlist: () => movedShortlist(model),
    ClickedResetFilters: () =>
      navigatedTo(
        modifyFields(model, { draftSearch: () => "" }),
        defaultFilters
      ),
    ClickedRetry: () => withFilters(model, model.filters),
    ClickedRetryIntel: () => ({
      model: Schema.is(IntelState.Failed)(model.intel)
        ? modifyFields(model, { intel: () => IntelState.NotAsked() })
        : model,
    }),
    ClickedRetryJob: () =>
      Schema.is(Route.Job)(model.route)
        ? enteredJob(model, model.route.id)
        : { model },
    ClickedRetryListing: () =>
      Schema.is(Route.Company)(model.route) ||
      Schema.is(Route.Role)(model.route)
        ? enteredListing(model, model.route)
        : { model },
    ClickedRetryTracker: () =>
      Option.match(remoteOf(model), {
        onNone: () => ({ model }),
        onSome: (tracker) =>
          synced(
            modifyFields(model, {
              tracker: () =>
                TrackerState.Remote({ ...tracker, problem: Option.none() }),
            })
          ),
      }),
    CompletedCopy: ({ text }) => ({
      model: modifyFields(model, { copied: () => Option.some(text) }),
    }),
    CompletedForgetSignInToken: () => ({ model }),
    CompletedNavigation: () => ({ model }),
    CompletedReadShortlist: ({ marks }) => ({
      model: modifyFields(model, { marks: () => marks }),
    }),
    CompletedSyncTracker: ({ jobs, revision, waiting }) =>
      Option.match(finishedWrite(model, revision), {
        onNone: () =>
          Schema.is(TrackerState.Local)(model.tracker)
            ? { commands: [ReadShortlist()], model }
            : {
                model: pipe(
                  remoteOf(model),
                  Option.filter(() => isCurrentRevision(model, revision)),
                  Option.match({
                    onNone: () => model,
                    onSome: (tracker) =>
                      withServerList(model, {
                        ...withServerJobs(tracker, jobs),
                        offer: Schema.is(ImportOffer.Moving)(tracker.offer)
                          ? tracker.offer
                          : offerAfterSync(tracker.offer, waiting),
                      }),
                  })
                ),
              },
        onSome: ({ commands, tracker }) => ({
          commands: [ForgetStoredShortlist(), ...commands],
          model: withServerList(model, {
            ...withServerJobs(tracker, jobs),
            offer: offerAfterSync(tracker.offer, waiting),
          }),
        }),
      }),
    CompletedTrackAnalytics: () => ({ model }),
    CompletedWriteShortlist: () => ({ model }),
    FailedCopy: () => ({
      model: modifyFields(model, { copied: () => Option.none() }),
    }),
    FailedFetchIntel: ({ locked, slug }) => ({
      model: isAwaitingIntel(model, slug)
        ? modifyFields(model, {
            intel: () =>
              locked
                ? IntelState.Locked({ slug })
                : IntelState.Failed({ slug }),
          })
        : model,
    }),
    FailedFetchJob: ({ id, message: failure }) => ({
      model: isAwaitingJob(model, id)
        ? modifyFields(model, {
            job: () => JobState.Failed({ id, message: failure }),
          })
        : model,
    }),
    FailedFetchJobs: ({ generation, message: failure }) => ({
      model:
        generation === model.generation
          ? modifyFields(model, {
              jobs: () => JobsState.Failed({ message: failure }),
            })
          : model,
    }),
    FailedFetchListing: ({ message: failure, route }) => ({
      model: isAwaitingListing(model, route)
        ? modifyFields(model, {
            listing: () => ListingState.Failed({ message: failure, route }),
          })
        : model,
    }),
    FailedFetchMoreJobs: ({ generation }) => ({
      model:
        generation === model.generation
          ? modifyFields(model, { more: () => MoreState.Failed() })
          : model,
    }),
    FailedFetchStats: () => ({ model }),
    FailedSyncTracker: ({ message: failure, revision }) =>
      Option.match(finishedWrite(model, revision), {
        onNone: () => ({
          model: isCurrentRevision(model, revision)
            ? withTrackerProblem(model, failure)
            : model,
        }),
        onSome: ({ commands, tracker }) => {
          const flagged = withTracker(model, {
            ...tracker,
            offer: offerAfterFailure(tracker.offer),
            problem: Option.some(failure),
          });

          return Array.isReadonlyArrayEmpty(tracker.writes)
            ? synced(flagged)
            : { commands, model: flagged };
        },
      }),
    FailedTrackerChange: ({ message: failure, revision }) =>
      Option.match(finishedWrite(model, revision), {
        onNone: () => ({ model }),
        onSome: ({ commands, tracker }) => {
          const flagged = withTracker(model, {
            ...tracker,
            problem: Option.some(failure),
          });

          return Array.isReadonlyArrayEmpty(tracker.writes)
            ? synced(flagged)
            : { commands, model: flagged };
        },
      }),
    GotAccountMessage: ({ message: accountMessage }) => {
      const taken = foldAccount(model, accountMessage);
      const previous = model.account.session;
      const current = taken.model.account.session;

      const sameOwner =
        Schema.is(SessionState.SignedIn)(previous) &&
        Schema.is(SessionState.SignedIn)(current) &&
        previous.account.id === current.account.id;

      const invalidate =
        !sameOwner ||
        Predicate.isTagged(accountMessage, "ClickedSignOut") ||
        Predicate.isTagged(accountMessage, "CompletedSignOut");

      const switched =
        Schema.is(SessionState.SignedIn)(previous) &&
        Schema.is(SessionState.SignedIn)(current) &&
        !sameOwner;

      const ownerLeft =
        Schema.is(SessionState.SignedIn)(previous) &&
        !sameOwner &&
        !Schema.is(SessionState.SignedOut)(current);

      const scoped = invalidate
        ? {
            ...taken,
            model: modifyFields(taken.model, {
              agentTokens: AgentTokens.invalidated,
              billing: (billing) =>
                ownerLeft ? Billing.signedOut(billing) : billing,
              tracker: (tracker) => (switched ? TrackerState.Local() : tracker),
            }),
          }
        : taken;

      const refreshed =
        invalidate &&
        Schema.is(SessionState.SignedIn)(current) &&
        Schema.is(Route.Account)(scoped.model.route) &&
        !Predicate.isTagged(accountMessage, "ClickedSignOut")
          ? joined(scoped, foldAgentTokensEntered)
          : scoped;

      return followedEntitlement(model, followedSession(refreshed));
    },
    GotAgentTokensMessage: ({ message: agentTokensMessage }) =>
      isSignedIn(model)
        ? foldAgentTokens(model, agentTokensMessage)
        : { model },
    GotBillingMessage: ({ message: billingMessage }) =>
      followedEntitlement(model, foldBilling(model, billingMessage)),
    GotConnectMessage: ({ message: connectMessage }) =>
      foldConnect(model, connectMessage),
    GotSavedSearchesMessage: ({ message: savedSearchesMessage }) =>
      foldSavedSearches(model, savedSearchesMessage),
    SubmittedSearch: () =>
      navigatedTo(model, { ...model.filters, search: model.draftSearch }),
    SucceededFetchIntel: ({ intel, slug }) => ({
      model: isAwaitingIntel(model, slug)
        ? modifyFields(model, {
            intel: () => IntelState.Loaded({ intel, slug }),
          })
        : model,
    }),
    SucceededFetchJob: ({ id, job }) => ({
      model: isAwaitingJob(model, id)
        ? modifyFields(model, {
            job: () =>
              Option.match(job, {
                onNone: () => JobState.Missing({ id }),
                onSome: (found) => JobState.Found({ job: found }),
              }),
          })
        : model,
    }),
    SucceededFetchJobs: ({ generation, page }) => ({
      model:
        generation === model.generation
          ? modifyFields(model, {
              jobs: () =>
                JobsState.Loaded({
                  generatedAt: page.generatedAt,
                  jobs: page.jobs,
                  total: page.total,
                }),
            })
          : model,
    }),
    SucceededFetchListing: ({ listing, route }) => ({
      model: isAwaitingListing(model, route)
        ? modifyFields(model, {
            listing: () => ListingState.Loaded({ ...listing, route }),
          })
        : model,
    }),
    SucceededFetchMoreJobs: ({ generation, page }) => {
      if (
        generation !== model.generation ||
        !Schema.is(JobsState.Loaded)(model.jobs)
      ) {
        return { model };
      }

      const known = model.jobs.jobs;

      const fresh = pipe(
        page.jobs,
        Array.filter(
          (job) =>
            !pipe(
              known,
              Array.some((seen) => seen.id === job.id)
            )
        )
      );

      return {
        model: modifyFields(model, {
          jobs: () =>
            JobsState.Loaded({
              generatedAt: page.generatedAt,
              jobs: [...known, ...fresh],
              total: page.total,
            }),
          more: () => MoreState.Idle(),
        }),
      };
    },
    SucceededFetchStats: ({ stats }) => ({
      model: modifyFields(model, { stats: () => StatsState.Loaded({ stats }) }),
    }),
    SucceededTrackerChange: ({ jobs, revision }) =>
      Option.match(finishedWrite(model, revision), {
        onNone: () => ({ model }),
        onSome: ({ commands, tracker }) => ({
          commands,
          model: withTracker(model, withServerJobs(tracker, jobs)),
        }),
      }),
    ToggledProFilters: ({ isOpen }) => ({
      model: modifyFields(model, { proFiltersOpen: () => isOpen }),
    }),
    ToggledRegionGroup: ({ group }) =>
      navigatedTo(model, {
        ...model.filters,
        regionGroups: toggled(regionGroups, model.filters.regionGroups, group),
      }),
    ToggledRole: ({ role }) =>
      navigatedTo(model, {
        ...model.filters,
        roles: toggled(roleLevels, model.filters.roles, role),
      }),
    ToggledSalaryListed: () =>
      navigatedTo(model, {
        ...model.filters,
        salaryListed: !model.filters.salaryListed,
      }),
    ToggledSeniority: ({ seniority }) =>
      navigatedTo(model, {
        ...model.filters,
        seniorities: toggled(seniorities, model.filters.seniorities, seniority),
      }),
    UpdatedDraftSearch: ({ value }) => ({
      model: modifyFields(model, { draftSearch: () => value }),
    }),
  });

export const update = (
  model: ModelValue,
  message: MessageValue
): UpdateReturn => withCompanyIntel(handled(model, message));
