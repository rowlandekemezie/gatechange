import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  arrivedLongOpen,
  coverageRules,
  DAY_MILLIS,
  listingStatus,
  ListingStatus,
  UNSEEN_RETENTION_MILLIS,
  WINDOW_HOLD_MILLIS,
} from "../src/index.js";
import type { FeedCoverageValue } from "../src/index.js";

const Offset = Schema.Int.check(
  Schema.isBetween({ maximum: 60 * DAY_MILLIS, minimum: 0 })
);

const offsets = Arbitrary.schema(
  Schema.Struct({
    departedAfter: Schema.NullOr(Offset),
    firstSeenAfter: Offset,
    laterBy: Offset,
    postedAt: Offset,
    viewedAfter: Offset,
  })
);

const journey = ListingStatus.literals;

describe("listingStatus", () => {
  it("a long-open role first seen today is not new", () => {
    const firstSeenAt = 200 * DAY_MILLIS;

    expect(
      listingStatus(
        {
          departedAt: null,
          firstSeenAt,
          postedAt: firstSeenAt - 31 * DAY_MILLIS,
        },
        firstSeenAt
      )
    ).toBe("on_time");
    expect(
      listingStatus(
        {
          departedAt: null,
          firstSeenAt,
          postedAt: firstSeenAt - 30 * DAY_MILLIS,
        },
        firstSeenAt
      )
    ).toBe("new");
  });

  it.effect.prop(
    "a departed listing reads departed, and a live one never does",
    { at: offsets },
    ({ at }) =>
      Effect.sync(() => {
        const firstSeenAt = at.postedAt + at.firstSeenAfter;

        const departedAt =
          at.departedAfter === null ? null : firstSeenAt + at.departedAfter;

        const status = listingStatus(
          { departedAt, firstSeenAt, postedAt: at.postedAt },
          firstSeenAt + at.viewedAfter
        );

        expect(status === "departed").toBe(departedAt !== null);
      })
  );

  it.effect.prop(
    "a live listing is new exactly in its first day and only moves forward through boarding to on time",
    { at: offsets },
    ({ at }) =>
      Effect.sync(() => {
        const lifecycle = {
          departedAt: null,
          firstSeenAt: at.postedAt + at.firstSeenAfter,
          postedAt: at.postedAt,
        };

        const now = lifecycle.firstSeenAt + at.viewedAfter;
        const earlier = listingStatus(lifecycle, now);
        const later = listingStatus(lifecycle, now + at.laterBy);

        expect(earlier === "new").toBe(
          at.viewedAfter < DAY_MILLIS && !arrivedLongOpen(lifecycle)
        );
        expect(journey.indexOf(later)).toBeGreaterThanOrEqual(
          journey.indexOf(earlier)
        );
      })
  );
});

const listedSighting = {
  coverage: Schema.Literals(["Complete", "Window"]),
  postedAt: Offset,
  seenAfterPosting: Schema.Int.check(
    Schema.isBetween({ maximum: 120 * DAY_MILLIS, minimum: 0 })
  ),
  viewedAfterSeen: Schema.Int.check(
    Schema.isBetween({ maximum: DAY_MILLIS - 1, minimum: 1 })
  ),
};

const latestDeparture = (
  coverage: FeedCoverageValue,
  {
    lastSeenAt,
    postedAt,
  }: { readonly lastSeenAt: number; readonly postedAt: number }
) =>
  coverage === "Window"
    ? Math.min(
        Math.max(postedAt + WINDOW_HOLD_MILLIS, lastSeenAt + DAY_MILLIS),
        lastSeenAt + UNSEEN_RETENTION_MILLIS
      )
    : lastSeenAt + UNSEEN_RETENTION_MILLIS;

const SEEN = 400 * DAY_MILLIS;

const sightingsThatBrokeValidThrough: readonly (readonly [
  string,
  FeedCoverageValue,
  number,
  number,
])[] = [
  ["a window role posted 29 days ago", "Window", SEEN - 29 * DAY_MILLIS, SEEN],
  ["a window role posted 40 days ago", "Window", SEEN - 40 * DAY_MILLIS, SEEN],
  [
    "a company board role posted 90 days ago",
    "Complete",
    SEEN - 90 * DAY_MILLIS,
    SEEN,
  ],
];

describe("validThrough of a listed role", () => {
  it.each(sightingsThatBrokeValidThrough)(
    "%s and seen an hour ago is valid now and departs no earlier",
    (_role, coverage, postedAt, lastSeenAt) => {
      const now = lastSeenAt + DAY_MILLIS / 24;

      const validThrough = coverageRules[coverage].validThrough({
        lastSeenAt,
        postedAt,
      });

      expect(validThrough).toBeGreaterThan(now);
      expect(validThrough).toBeLessThanOrEqual(
        latestDeparture(coverage, { lastSeenAt, postedAt })
      );
    }
  );

  it.prop(
    "is in the future and never later than the role could depart once its feed stops listing it",
    listedSighting,
    ({ coverage, postedAt, seenAfterPosting, viewedAfterSeen }) => {
      const lastSeenAt = postedAt + seenAfterPosting;

      const validThrough = coverageRules[coverage].validThrough({
        lastSeenAt,
        postedAt,
      });

      expect(validThrough).toBeGreaterThan(lastSeenAt + viewedAfterSeen);
      expect(validThrough).toBeLessThanOrEqual(
        latestDeparture(coverage, { lastSeenAt, postedAt })
      );
    }
  );
});
