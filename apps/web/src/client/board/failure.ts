import { Predicate, Schema } from "effect";

export const isRateLimited = Schema.is(
  Schema.Struct({
    reason: Schema.Struct({
      cause: Schema.Struct({
        response: Schema.Struct({ status: Schema.Literal(429) }),
      }),
    }),
  })
);

export const RATE_LIMITED_TEXT =
  "Too many requests from your network. Wait a minute, then try again.";

export const failureText = (failure: { readonly _tag: string }) => {
  if (isRateLimited(failure)) {
    return RATE_LIMITED_TEXT;
  }

  return Predicate.isTagged(failure, "JobStoreUnavailable")
    ? "The job list is unavailable right now. It usually comes back within a few minutes."
    : "Could not reach the job list. Check your connection, then try again.";
};
