import { Effect, Option, pipe, Schema } from "effect";

export const SHORTLIST_KEY = "jobs.shortlist.v1";

export const MarkKind = Schema.Literals(["Saved", "Applied"]);

export type MarkKindValue = typeof MarkKind.Type;

export const MarkedJob = Schema.Struct({
  company: Schema.String,
  id: Schema.String,
  kind: MarkKind,
  location: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

export type MarkedJobValue = typeof MarkedJob.Type;

export const Shortlist = Schema.Array(MarkedJob);

const decodeShortlist = Schema.decodeUnknownOption(
  Schema.fromJsonString(Shortlist)
);

export const storedShortlist = (): readonly MarkedJobValue[] => {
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

export const storeShortlist = (marks: readonly MarkedJobValue[]) =>
  Effect.try(() => {
    window.localStorage.setItem(SHORTLIST_KEY, JSON.stringify(marks));
  }).pipe(Effect.ignore);
