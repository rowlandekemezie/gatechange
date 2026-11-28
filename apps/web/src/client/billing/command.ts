import { Plan } from "@rat-stack/core/contracts";
import type { BillingFailureValue } from "@rat-stack/core/contracts";
import { Duration, Effect, Match, Option, Schema } from "effect";
import type { RpcClientError } from "effect/rpc";
import { Command } from "foldkit";
import { load } from "foldkit/navigation";

import { JobQueries } from "../board/queries.js";
import { Message } from "./message.js";

const UNAVAILABLE = "Billing is unavailable right now. Try again in a minute.";

type Failure = BillingFailureValue | RpcClientError.RpcClientError;

const problemOf = (failure: Failure) =>
  Match.valueTags(failure, {
    AlreadyPro: () => "You already have Pro. Manage it from your account page.",
    BillingUnavailable: ({ message }) => message,
    JobStoreUnavailable: () => UNAVAILABLE,
    NoBillingAccount: () =>
      "There is no subscription to manage yet. Choose a plan on the pricing page.",
    ProRequired: () =>
      "Instant alerts come with Pro. Choose a plan to turn them on.",
    RpcClientError: () => UNAVAILABLE,
    Unauthorized: () => "Sign in first, then choose a plan.",
  });

export const restoredFromCache = (page: EventTarget) =>
  Effect.callback<undefined>((resume, signal) => {
    page.addEventListener(
      "pageshow",
      (event) => {
        if ("persisted" in event && event.persisted === true) {
          resume(Effect.undefined);
        }
      },
      { signal }
    );
  });

const redirectTo = <E extends Failure>(
  generation: number,
  link: Effect.Effect<{ readonly url: string }, E, JobQueries>
) =>
  link.pipe(
    Effect.flatMap(({ url }) => load(url)),
    Effect.andThen(restoredFromCache(window)),
    Effect.match({
      onFailure: (failure) =>
        Message.FailedBillingAction({
          generation,
          message: problemOf(failure),
        }),
      onSuccess: () => Message.ReturnedFromRedirect(),
    })
  );

const fetched = (delay: Duration.Duration, generation: number) =>
  Effect.sleep(delay).pipe(
    Effect.andThen(JobQueries.use((queries) => queries.membership)),
    Effect.match({
      onFailure: () =>
        Message.CompletedFetchMembership({
          generation,
          membership: Option.none(),
        }),
      onSuccess: (membership) =>
        Message.CompletedFetchMembership({
          generation,
          membership: Option.some(membership),
        }),
    })
  );

export const FetchMembership = Command.define("FetchMembership", {
  args: { generation: Schema.Finite },
  execute: ({ generation }) => fetched(Duration.zero, generation),
  messages: [Message.CompletedFetchMembership],
});

export const PollMembership = Command.define("PollMembership", {
  args: { generation: Schema.Finite },
  execute: ({ generation }) => fetched(Duration.seconds(2), generation),
  messages: [Message.CompletedFetchMembership],
});

export const FetchPlans = Command.define("FetchPlans", {
  execute: JobQueries.use((queries) => queries.proPlans).pipe(
    Effect.match({
      onFailure: () => Message.CompletedFetchPlans({ plans: [] }),
      onSuccess: (plans) => Message.CompletedFetchPlans({ plans }),
    })
  ),
  messages: [Message.CompletedFetchPlans],
});

export const StartCheckout = Command.define("StartCheckout", {
  args: { generation: Schema.Finite, plan: Plan },
  execute: ({ generation, plan }) =>
    redirectTo(
      generation,
      JobQueries.use((queries) => queries.startCheckout(plan))
    ),
  messages: [Message.FailedBillingAction, Message.ReturnedFromRedirect],
});

export const OpenBillingPortal = Command.define("OpenBillingPortal", {
  args: { generation: Schema.Finite },
  execute: ({ generation }) =>
    redirectTo(
      generation,
      JobQueries.use((queries) => queries.openBillingPortal)
    ),
  messages: [Message.FailedBillingAction, Message.ReturnedFromRedirect],
});

export const SetInstantAlerts = Command.define("SetInstantAlerts", {
  args: { enabled: Schema.Boolean, generation: Schema.Finite },
  execute: ({ enabled, generation }) =>
    JobQueries.use((queries) => queries.setInstantAlerts(enabled)).pipe(
      Effect.match({
        onFailure: (failure) =>
          Message.FailedBillingAction({
            generation,
            message: problemOf(failure),
          }),
        onSuccess: (membership) =>
          Message.CompletedSetInstantAlerts({ generation, membership }),
      })
    ),
  messages: [Message.FailedBillingAction, Message.CompletedSetInstantAlerts],
});
