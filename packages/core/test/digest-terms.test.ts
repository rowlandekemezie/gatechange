import { describe, expect, it } from "@effect/vitest";

import {
  AccountId,
  DAY_MILLIS,
  digestFor,
  emailable,
  Permission,
  SavedSearchId,
  SourceTerms,
} from "../src/index.js";
import type { JobValue, SavedSearchValue } from "../src/index.js";

const search: SavedSearchValue = {
  createdAt: 0,
  filters: {
    regions: ["RemoteCanada"],
    roles: ["EngineeringManager"],
    search: "",
  },
  frequency: "Weekly",
  id: SavedSearchId.make("s1"),
  owner: AccountId.make("user_ada"),
};

const recipient = {
  account: AccountId.make("user_ada"),
  email: "ada@example.com",
  searches: [search],
  since: 0,
};

const role = (source: JobValue["source"]): JobValue => ({
  arrangement: "Remote",
  company: "Acme",
  feed: `${source}:all`,
  firstSeenAt: 10,
  id: `${source}:1`,
  lastSeenAt: 10,
  location: "Remote - Canada",
  postedAt: 10,
  region: "RemoteCanada",
  relevance: 50,
  role: "EngineeringManager",
  salary: null,
  source,
  title: "Engineering Manager",
  url: "https://jobs.example/1",
});

const citation = { quote: "Alerts are fine.", url: "https://example.com" };

describe("digest freshness", () => {
  it("leaves out a long-open company board role", () => {
    const firstSeenAt = 200 * DAY_MILLIS;

    const longOpen = {
      ...role("Greenhouse"),
      firstSeenAt,
      postedAt: firstSeenAt - 31 * DAY_MILLIS,
    };

    const justPosted = { ...longOpen, id: "fresh", postedAt: firstSeenAt };

    expect(digestFor(recipient, 0, [longOpen]).total).toBe(0);
    expect(digestFor(recipient, 0, [justPosted]).total).toBe(1);
  });
});

describe("digest eligibility follows SourceTerms", () => {
  it("includes company board roles", () => {
    for (const source of [
      "Ashby",
      "Greenhouse",
      "Lever",
      "SmartRecruiters",
      "Workable",
    ] as const) {
      expect(digestFor(recipient, 0, [role(source)]).total).toBe(1);
    }
  });

  it("includes a job site whose alert terms are Allowed", () => {
    expect(digestFor(recipient, 0, [role("Jobicy")]).total).toBe(1);
  });

  it("excludes job sites whose alert terms are Unstated or Forbidden", () => {
    for (const source of [
      "Himalayas",
      "RemoteOK",
      "Remotive",
      "HackerNews",
    ] as const) {
      expect(emailable(source)).toBe(false);
      expect(digestFor(recipient, 0, [role(source)]).total).toBe(0);
    }
  });

  it("includes a job site once its terms flip to Allowed", () => {
    const flipped = {
      ...SourceTerms,
      RemoteOK: {
        ...SourceTerms.RemoteOK,
        emailAlerts: Permission.Allowed(citation),
      },
    };

    expect(digestFor(recipient, 0, [role("RemoteOK")], flipped).total).toBe(1);
  });

  it("drops a company board once its terms flip to Forbidden", () => {
    const flipped = {
      ...SourceTerms,
      Greenhouse: {
        ...SourceTerms.Greenhouse,
        emailAlerts: Permission.Forbidden(citation),
      },
    };

    expect(digestFor(recipient, 0, [role("Greenhouse")], flipped).total).toBe(
      0
    );
  });

  it("sends instant alerts for company board roles but not Remotive", () => {
    expect(
      digestFor(recipient, 0, [role("Greenhouse")], SourceTerms, "Instant")
        .total
    ).toBe(1);
    expect(
      digestFor(recipient, 0, [role("Remotive")], SourceTerms, "Instant").total
    ).toBe(0);
  });
});
