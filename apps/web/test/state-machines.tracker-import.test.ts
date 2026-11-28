import { describe, expect, it } from "@effect/vitest";
import {
  MAX_NEW_TRACKED_JOB_ID_BYTES,
  offSiteHref,
  TrackRequest,
} from "@rat-stack/core/contracts";
import { Option, Schema } from "effect";

import {
  importRequestsOf,
  trackRequestOf,
} from "../src/client/board/tracker.js";
import { jobOf, markOf } from "./state-machines.support.js";

const longUrl = `https://careers.example/jobs/director-of-engineering?${"utm=x&".repeat(100)}id=42`;

const ImportedJobs = Schema.Array(TrackRequest);

describe("Shortlist snapshot", () => {
  it.fails("OriginalPostingLinksToTheListing: a saved job whose URL is longer than 500 characters links to that URL or to nothing", () => {
    const job = { ...jobOf("himalayas:long-url", "Director"), url: longUrl };
    const request = trackRequestOf(job, "Saved");

    expect(longUrl.length).toBeGreaterThan(500);
    expect([offSiteHref(longUrl), Option.none()]).toContainEqual(
      offSiteHref(request.snapshot.url)
    );
  });
});

describe("Shortlist import", () => {
  it.fails("ImportKeepsEveryValidJob: one browser mark with an over-long id does not stop the other marks importing", () => {
    const overLong = `himalayas:engineering:${"x".repeat(MAX_NEW_TRACKED_JOB_ID_BYTES)}`;

    const requests = importRequestsOf([
      markOf(jobOf("himalayas:short", "Director")),
      markOf(jobOf(overLong, "Director")),
    ]);

    expect(requests.map((request) => request.jobId)).toContain(
      "himalayas:short"
    );
    expect(Schema.is(ImportedJobs)(requests)).toBe(true);
  });
});
