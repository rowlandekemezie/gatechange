import {
  JobQuery,
  MAX_IMPORTED_JOBS,
  TRACKER_LIMIT,
} from "@rat-stack/core/contracts";
import type { TrackedJobValue } from "@rat-stack/core/contracts";
import { Array, Cause, Effect, Option, pipe, Predicate, Schema } from "effect";
import { Command, Dom, Render } from "foldkit";
import { load, pushUrl, replaceUrl } from "foldkit/navigation";

import { Analytics } from "../analytics/client.js";
import { AnalyticsCall } from "../analytics/events.js";
import { collectListing, ListingRoute } from "../listing.js";
import { Message } from "./message.js";
import { Shortlist, TrackerChange } from "./model.js";
import type { MarkedJobValue } from "./model.js";
import { isRateLimited, JobQueries } from "./queries.js";
import { importRequestsOf, marksWithUnsent } from "./tracker.js";

const SHORTLIST_KEY = "jobs.shortlist.v1";

const RATE_LIMITED_TEXT =
  "Too many requests from your network. Wait a minute, then try again.";

const failureText = (failure: { readonly _tag: string }) => {
  if (isRateLimited(failure)) {
    return RATE_LIMITED_TEXT;
  }

  return Predicate.isTagged(failure, "JobStoreUnavailable")
    ? "The job list is unavailable right now. It usually comes back within a few minutes."
    : "Could not reach the job list. Check your connection, then try again.";
};

export const FetchJobs = Command.define("FetchJobs", {
  args: { generation: Schema.Finite, query: JobQuery },
  execute: ({ generation, query }) =>
    JobQueries.use((queries) => queries.listJobs(query)).pipe(
      Effect.match({
        onFailure: (failure) =>
          Message.FailedFetchJobs({
            generation,
            message: failureText(failure),
          }),
        onSuccess: (page) => Message.SucceededFetchJobs({ generation, page }),
      })
    ),
  messages: [Message.SucceededFetchJobs, Message.FailedFetchJobs],
});

export const FetchJob = Command.define("FetchJob", {
  args: { id: Schema.String },
  execute: ({ id }) =>
    JobQueries.use((queries) => queries.getJob(id)).pipe(
      Effect.match({
        onFailure: (failure) =>
          Message.FailedFetchJob({ id, message: failureText(failure) }),
        onSuccess: (job) => Message.SucceededFetchJob({ id, job }),
      })
    ),
  messages: [Message.SucceededFetchJob, Message.FailedFetchJob],
});

export const FetchListing = Command.define("FetchListing", {
  args: { route: ListingRoute },
  execute: ({ route }) =>
    JobQueries.use((queries) => collectListing(queries, route)).pipe(
      Effect.match({
        onFailure: (failure) =>
          Message.FailedFetchListing({ message: failureText(failure), route }),
        onSuccess: (listing) =>
          Message.SucceededFetchListing({ listing, route }),
      })
    ),
  messages: [Message.SucceededFetchListing, Message.FailedFetchListing],
});

export const FetchCompanyIntel = Command.define("FetchCompanyIntel", {
  args: { slug: Schema.String },
  execute: ({ slug }) =>
    JobQueries.use((queries) => queries.companyIntel(slug)).pipe(
      Effect.match({
        onFailure: (failure) =>
          Message.FailedFetchIntel({
            locked:
              Predicate.isTagged(failure, "ProRequired") ||
              Predicate.isTagged(failure, "Unauthorized"),
            slug,
          }),
        onSuccess: (intel) => Message.SucceededFetchIntel({ intel, slug }),
      })
    ),
  messages: [Message.SucceededFetchIntel, Message.FailedFetchIntel],
});

export const PushUrl = Command.define("PushUrl", {
  args: { url: Schema.String },
  execute: ({ url }) =>
    pushUrl(url).pipe(Effect.as(Message.CompletedNavigation())),
  messages: [Message.CompletedNavigation],
});

export const ScrollToTop = Command.define("ScrollToTop", {
  execute: Render.afterCommit.pipe(
    Effect.andThen(
      Effect.sync(() => {
        window.scrollTo(0, 0);
      })
    ),
    Effect.as(Message.CompletedNavigation())
  ),
  messages: [Message.CompletedNavigation],
});

export const ReplaceUrl = Command.define("ReplaceUrl", {
  args: { url: Schema.String },
  execute: ({ url }) =>
    replaceUrl(url).pipe(Effect.as(Message.CompletedNavigation())),
  messages: [Message.CompletedNavigation],
});

export const ScrollToFragment = Command.define("ScrollToFragment", {
  args: { fragment: Schema.String },
  execute: ({ fragment }) =>
    Dom.scrollIntoViewAfterPaint(`#${CSS.escape(fragment)}`, {
      block: "start",
    }).pipe(Effect.ignore, Effect.as(Message.CompletedNavigation())),
  messages: [Message.CompletedNavigation],
});

export const LoadUrl = Command.define("LoadUrl", {
  args: { href: Schema.String },
  execute: ({ href }) =>
    load(href).pipe(Effect.as(Message.CompletedNavigation())),
  messages: [Message.CompletedNavigation],
});

export const FetchMoreJobs = Command.define("FetchMoreJobs", {
  args: { generation: Schema.Finite, query: JobQuery },
  execute: ({ generation, query }) =>
    JobQueries.use((queries) => queries.listJobs(query)).pipe(
      Effect.match({
        onFailure: () => Message.FailedFetchMoreJobs({ generation }),
        onSuccess: (page) =>
          Message.SucceededFetchMoreJobs({ generation, page }),
      })
    ),
  messages: [Message.SucceededFetchMoreJobs, Message.FailedFetchMoreJobs],
});

export const FetchStats = Command.define("FetchStats", {
  execute: JobQueries.use((queries) => queries.stats).pipe(
    Effect.match({
      onFailure: () => Message.FailedFetchStats(),
      onSuccess: (stats) => Message.SucceededFetchStats({ stats }),
    })
  ),
  messages: [Message.SucceededFetchStats, Message.FailedFetchStats],
});

const decodeShortlist = Schema.decodeUnknownOption(
  Schema.fromJsonString(Shortlist)
);

const storedShortlist = (): readonly MarkedJobValue[] => {
  try {
    return Option.getOrElse(
      pipe(
        Option.fromNullishOr(window.localStorage.getItem(SHORTLIST_KEY)),
        Option.flatMap(decodeShortlist)
      ),
      () => []
    );
  } catch {
    return [];
  }
};

const forgetStoredShortlist = Effect.try(() => {
  window.localStorage.removeItem(SHORTLIST_KEY);
}).pipe(Effect.ignore);

export const CopyText = Command.define("CopyText", {
  args: { text: Schema.String },
  execute: ({ text }) =>
    Effect.tryPromise(
      // @effect-diagnostics-next-line asyncFunction:off -- The Clipboard API is Promise-based.
      async () => {
        await navigator.clipboard.writeText(text);
      }
    ).pipe(
      Effect.as(Message.CompletedCopy({ text })),
      Effect.orElseSucceed(() => Message.FailedCopy())
    ),
  messages: [Message.CompletedCopy, Message.FailedCopy],
});

export const ReadShortlist = Command.define("ReadShortlist", {
  execute: Effect.sync(() =>
    Message.CompletedReadShortlist({ marks: storedShortlist() })
  ),
  messages: [Message.CompletedReadShortlist],
});

export const ForgetSignInToken = Command.define("ForgetSignInToken", {
  execute: Effect.sync(() => {
    window.history.replaceState(window.history.state, "", "/account/confirm");

    return Message.CompletedForgetSignInToken();
  }),
  messages: [Message.CompletedForgetSignInToken],
});

const storeShortlist = (marks: readonly MarkedJobValue[]) =>
  Effect.try(() => {
    window.localStorage.setItem(SHORTLIST_KEY, JSON.stringify(marks));
  }).pipe(Effect.ignore);

export const WriteShortlist = Command.define("WriteShortlist", {
  args: { marks: Shortlist },
  execute: ({ marks }) =>
    storeShortlist(marks).pipe(Effect.as(Message.CompletedWriteShortlist())),
  messages: [Message.CompletedWriteShortlist],
});

export const KeepUnsentMarks = Command.define("KeepUnsentMarks", {
  args: { changes: Schema.Array(TrackerChange) },
  execute: ({ changes }) =>
    Effect.suspend(() => {
      const marks = marksWithUnsent(storedShortlist(), changes);

      return storeShortlist(marks).pipe(
        Effect.as(Message.CompletedReadShortlist({ marks }))
      );
    }),
  messages: [Message.CompletedReadShortlist],
});

export const ForgetStoredShortlist = Command.define("ForgetStoredShortlist", {
  execute: forgetStoredShortlist.pipe(
    Effect.as(Message.CompletedWriteShortlist())
  ),
  messages: [Message.CompletedWriteShortlist],
});

const TRACKER_UNREACHABLE_TEXT =
  "Could not reach your tracker. Check your connection, then try again.";

export const TRACKER_WRITE_TIMEOUT = "20 seconds";

const trackerFailureText = (failure: { readonly _tag: string }) => {
  if (isRateLimited(failure)) {
    return RATE_LIMITED_TEXT;
  }

  if (Predicate.isTagged(failure, "Unauthorized")) {
    return "Your session ended. Sign in again to keep tracking.";
  }

  if (Predicate.isTagged(failure, "TrackerJobIdTooLong")) {
    return "This job’s identifier exceeds the 200-byte limit for new tracker entries. You can still open its original posting.";
  }

  if (Predicate.isTagged(failure, "TrackerStorageFull")) {
    return "Your tracker has reached its storage limit. Shorten some notes or remove jobs you no longer need, then try again.";
  }

  if (Predicate.isTagged(failure, "TrackerFull")) {
    return `Your tracker can hold up to ${TRACKER_LIMIT} jobs. Remove jobs you no longer need, then try again.`;
  }

  return Predicate.isTagged(failure, "JobStoreUnavailable")
    ? "Your tracker is unavailable right now. Try again in a minute."
    : TRACKER_UNREACHABLE_TEXT;
};

const trackerCauseText = <E extends { readonly _tag: string }>(
  cause: Cause.Cause<E>
) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => TRACKER_UNREACHABLE_TEXT,
    onSome: trackerFailureText,
  });

const syncReply =
  (revision: number) =>
  <E extends { readonly _tag: string }, R>(
    sync: Effect.Effect<
      { readonly jobs: readonly TrackedJobValue[]; readonly waiting: number },
      E,
      R
    >
  ) =>
    sync.pipe(
      Effect.match({
        onFailure: (failure) =>
          Message.FailedSyncTracker({
            message: trackerFailureText(failure),
            revision,
          }),
        onSuccess: ({ jobs, waiting }) =>
          Message.CompletedSyncTracker({ jobs, revision, waiting }),
      })
    );

export const SyncTracker = Command.define("SyncTracker", {
  args: { revision: Schema.Finite },
  execute: ({ revision }) =>
    JobQueries.use((queries) =>
      queries.trackedJobs.pipe(
        Effect.map((jobs) => ({
          jobs,
          waiting: importRequestsOf(storedShortlist()).length,
        }))
      )
    ).pipe(syncReply(revision)),
  messages: [Message.CompletedSyncTracker, Message.FailedSyncTracker],
});

export const ImportStoredShortlist = Command.define("ImportStoredShortlist", {
  args: { revision: Schema.Finite },
  execute: ({ revision }) =>
    JobQueries.use((queries) => {
      const requests = importRequestsOf(storedShortlist());
      let completed = 0;

      return Effect.gen(function* importStoredShortlist() {
        if (!Array.isReadonlyArrayNonEmpty(requests)) {
          return {
            jobs: yield* queries.trackedJobs.pipe(
              Effect.timeout(TRACKER_WRITE_TIMEOUT)
            ),
            waiting: 0,
          };
        }

        const imported = yield* Effect.forEach(
          Array.chunksOf(requests, MAX_IMPORTED_JOBS),
          (chunk) =>
            queries.importShortlist(chunk).pipe(
              Effect.timeout(TRACKER_WRITE_TIMEOUT),
              Effect.tap(() =>
                Effect.sync(() => {
                  completed += chunk.length;
                })
              )
            )
        );

        return { jobs: Array.lastNonEmpty(imported), waiting: 0 };
      }).pipe(
        Effect.matchCause({
          onFailure: (cause) =>
            Message.FailedSyncTracker({
              message: `Confirmed ${completed} of ${requests.length} browser jobs in your tracker. ${requests.length - completed} remain unconfirmed. Your browser list is kept; retrying skips jobs already tracked. ${trackerCauseText(cause)}`,
              revision,
            }),
          onSuccess: ({ jobs, waiting }) =>
            Message.CompletedSyncTracker({ jobs, revision, waiting }),
        })
      );
    }),
  messages: [Message.CompletedSyncTracker, Message.FailedSyncTracker],
});

export const SendTrackerChange = Command.define("SendTrackerChange", {
  args: { change: TrackerChange, revision: Schema.Finite },
  execute: ({ change, revision }) =>
    JobQueries.use((queries) =>
      TrackerChange.match(change, {
        Note: ({ jobId, notes }) => queries.noteTrackedJob(jobId, notes),
        Track: ({ job }) => queries.trackJob(job),
        Untrack: ({ jobId }) => queries.untrackJob(jobId),
      })
    ).pipe(
      Effect.timeout(TRACKER_WRITE_TIMEOUT),
      Effect.matchCause({
        onFailure: (cause) =>
          Message.FailedTrackerChange({
            message: trackerCauseText(cause),
            revision,
          }),
        onSuccess: (jobs) => Message.SucceededTrackerChange({ jobs, revision }),
      })
    ),
  messages: [Message.SucceededTrackerChange, Message.FailedTrackerChange],
});

export const TrackAnalytics = Command.define("TrackAnalytics", {
  args: { calls: Schema.Array(AnalyticsCall) },
  execute: ({ calls }) =>
    Analytics.use((analytics) => analytics.send(calls)).pipe(
      Effect.as(Message.CompletedTrackAnalytics())
    ),
  messages: [Message.CompletedTrackAnalytics],
});
