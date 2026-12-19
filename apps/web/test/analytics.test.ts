// @effect-diagnostics asyncFunction:off -- The module Worker fetch handler and its bindings are Promise-based.
import { describe, expect, it } from "@effect/vitest";
import {
  Account,
  AgentTokenId,
  FREE,
  IssuedAgentToken,
} from "@rat-stack/core/contracts";
import { Effect, Option, Schema } from "effect";
import { fromString } from "foldkit/url";
import { afterEach, vi } from "vitest";

import { Message as AccountMessage } from "../src/client/account/message.js";
import { Message as AgentTokensMessage } from "../src/client/agent-tokens/message.js";
import {
  analyticsKeyOf,
  campaignOf,
  uuidV7Of,
} from "../src/client/analytics/client.js";
import {
  AnalyticsCall,
  AnalyticsEvent,
  callsOf,
  eventNames,
  landingCallsOf,
  propertiesOf,
} from "../src/client/analytics/events.js";
import { application } from "../src/client/application.js";
import { Message as BillingMessage } from "../src/client/billing/message.js";
import { defaultFilters } from "../src/client/board/filters.js";
import { Message } from "../src/client/board/message.js";
import { Preload } from "../src/client/board/model.js";
import type { ModelValue } from "../src/client/board/model.js";
import { companyRouter, jobRouter, Route } from "../src/client/route.js";
import { Message as SavedSearchesMessage } from "../src/client/saved-searches/message.js";
import {
  analyticsOf,
  analyticsAllowedFor,
  proxyIngest,
  withAnalyticsKey,
} from "../src/server/analytics.js";
import worker from "../src/worker.js";

const ORIGIN = "https://jobs.example";

const KEY = "phc_testProjectKey123";

const configured = analyticsOf({
  POSTHOG_PROJECT_KEY: KEY,
  POSTHOG_REGION: "eu",
});

const ada = Schema.decodeSync(Account)({
  email: "ada@example.com",
  id: "user_ada",
  name: "Ada",
});

const modelAt = (path: string): ModelValue =>
  application.init(
    { origin: ORIGIN, preload: Preload.Nothing() },
    Option.getOrThrow(fromString(`${ORIGIN}${path}`))
  ).model;

const step = (model: ModelValue, message: typeof Message.Type) => {
  const after = application.update(model, message).model;

  return { after, calls: callsOf(message, model, after) };
};

const tracked = (calls: readonly (typeof AnalyticsCall.Type)[]) =>
  calls.flatMap((call) =>
    Schema.is(AnalyticsCall.Track)(call) ? [call.event] : []
  );

const account = (message: typeof AccountMessage.Type) =>
  Message.GotAccountMessage({ message });

const signedOutAtAccount = () =>
  step(
    modelAt("/account"),
    account(AccountMessage.CompletedFetchSession({ account: Option.none() }))
  ).after;

const pressedFourTimes = (start: ModelValue, message: typeof Message.Type) => {
  const events: (typeof AnalyticsEvent.Type)[] = [];
  let model = start;

  for (const _press of [1, 2, 3, 4]) {
    const { after, calls } = step(model, message);

    events.push(...tracked(calls));
    model = after;
  }

  return events;
};

const saveCompleted = (outcome: "AtLimit" | "Saved") =>
  step(
    modelAt("/"),
    Message.GotSavedSearchesMessage({
      message: SavedSearchesMessage.CompletedSaveSearch({
        filters: { regions: ["RemoteCanada"], roles: ["Director"], search: "" },
        outcome,
      }),
    })
  ).calls;

describe("analytics events", () => {
  it("names every event on the wire in snake case", () => {
    expect(Object.values(eventNames)).toContain("search_submitted");
    expect(
      propertiesOf(AnalyticsEvent.SearchSubmitted({ queryLength: 4 }))
    ).toStrictEqual({ query_length: 4 });
  });

  it("counts a submitted search by length and never sends its text", () => {
    const typed = step(
      modelAt("/"),
      Message.UpdatedDraftSearch({ value: " staff platform " })
    ).after;

    const { calls } = step(typed, Message.SubmittedSearch());

    expect(tracked(calls)).toContainEqual(
      AnalyticsEvent.SearchSubmitted({ queryLength: 14 })
    );
    expect(JSON.stringify(calls)).not.toContain("platform");
  });

  it("reports which filter changed without a page view for the same board", () => {
    const { calls } = step(
      modelAt("/"),
      Message.ChangedSort({ sort: "Newest" })
    );

    expect(tracked(calls)).toStrictEqual([
      AnalyticsEvent.FilterChanged({ filter: "sort" }),
    ]);
  });

  it("views a page on landing and marks pricing and job pages", () => {
    expect(tracked(landingCallsOf(modelAt("/pricing")))).toStrictEqual([
      AnalyticsEvent.PageViewed({ route: "Pricing" }),
      AnalyticsEvent.PricingViewed(),
    ]);
    expect(
      tracked(landingCallsOf(modelAt(jobRouter({ id: "greenhouse:acme/1" }))))
    ).toContainEqual(AnalyticsEvent.JobOpened());
  });

  it("identifies a signed-in member by account id, never email, and resets on sign-out", () => {
    const signedOut = step(
      modelAt("/"),
      Message.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.none(),
        }),
      })
    ).after;

    const signIn = step(
      signedOut,
      Message.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.some(ada),
        }),
      })
    );

    expect(signIn.calls).toStrictEqual([
      AnalyticsCall.Identify({ userId: ada.id }),
    ]);
    expect(JSON.stringify(signIn.calls)).not.toContain(ada.email);

    const signOut = step(
      signIn.after,
      Message.GotAccountMessage({ message: AccountMessage.CompletedSignOut() })
    );

    expect(signOut.calls).toContainEqual(AnalyticsCall.Reset());
  });

  describe("signup_started", () => {
    it("counts one per GitHub flow however many times the button is pressed", () => {
      const events = pressedFourTimes(
        signedOutAtAccount(),
        account(AccountMessage.ClickedSocialSignIn({ provider: "github" }))
      );

      expect(events).toStrictEqual([
        AnalyticsEvent.SignupStarted({ method: "github" }),
      ]);
    });

    it("counts a fresh flow after the first one failed", () => {
      const clicked = account(
        AccountMessage.ClickedSocialSignIn({ provider: "github" })
      );

      const failed = step(
        step(signedOutAtAccount(), clicked).after,
        account(AccountMessage.FailedSocialSignIn({ provider: "github" }))
      ).after;

      expect(tracked(step(failed, clicked).calls)).toStrictEqual([
        AnalyticsEvent.SignupStarted({ method: "github" }),
      ]);
    });

    it("counts one per email sent while the link is on its way", () => {
      const filled = step(
        signedOutAtAccount(),
        account(AccountMessage.UpdatedSignInEmail({ value: "ada@example.com" }))
      ).after;

      expect(
        pressedFourTimes(filled, account(AccountMessage.SubmittedSignIn()))
      ).toStrictEqual([AnalyticsEvent.SignupStarted({ method: "email" })]);
    });

    it("keeps counting each submit of an email that fails the format check", () => {
      const events = pressedFourTimes(
        signedOutAtAccount(),
        account(AccountMessage.SubmittedSignIn())
      );

      expect(events).toHaveLength(4);
    });
  });

  it("tells the client a visitor is anonymous once the session answer is out", () => {
    const { calls } = step(
      modelAt("/"),
      Message.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.none(),
        }),
      })
    );

    expect(calls).toStrictEqual([AnalyticsCall.Anonymous()]);
  });

  it("counts a saved search only once the server keeps it", () => {
    expect(tracked(saveCompleted("Saved"))).toStrictEqual([
      AnalyticsEvent.SavedSearchCreated(),
    ]);
    expect(tracked(saveCompleted("AtLimit"))).toStrictEqual([]);
  });

  it("reports the instant alert setting the server confirmed", () => {
    const { calls } = step(
      modelAt("/pricing"),
      Message.GotBillingMessage({
        message: BillingMessage.CompletedSetInstantAlerts({
          generation: 0,
          membership: { entitlement: FREE, instantAlerts: true },
        }),
      })
    );

    expect(tracked(calls)).toStrictEqual([
      AnalyticsEvent.InstantAlertsChanged({ enabled: true }),
    ]);
    expect(eventNames.InstantAlertsChanged).toBe("instant_alerts_changed");
    expect(
      tracked(
        step(
          modelAt("/pricing"),
          Message.GotBillingMessage({
            message: BillingMessage.ToggledInstantAlerts({ enabled: true }),
          })
        ).calls
      )
    ).toStrictEqual([]);
  });

  it("counts agent tokens without their label or secret", () => {
    const token = {
      createdAt: 1,
      id: "token_1",
      label: "laptop-private-label",
      lastUsedAt: null,
      prefix: "gc_abc",
    };

    const created = step(
      modelAt("/account"),
      Message.GotAgentTokensMessage({
        message: AgentTokensMessage.CompletedIssueToken({
          generation: 0,
          issued: Schema.decodeUnknownSync(IssuedAgentToken)({
            secret: "gc_abc_the_secret",
            token,
          }),
        }),
      })
    ).calls;

    const revoked = (ok: boolean) =>
      step(
        modelAt("/account"),
        Message.GotAgentTokensMessage({
          message: AgentTokensMessage.CompletedRevokeToken({
            generation: 0,
            id: Schema.decodeUnknownSync(AgentTokenId)(token.id),
            ok,
          }),
        })
      ).calls;

    expect(tracked(created)).toStrictEqual([
      AnalyticsEvent.AgentTokenCreated(),
    ]);
    expect(JSON.stringify(created)).not.toContain("gc_abc");
    expect(JSON.stringify(created)).not.toContain("laptop-private-label");
    expect(tracked(revoked(true))).toStrictEqual([
      AnalyticsEvent.AgentTokenRevoked(),
    ]);
    expect(tracked(revoked(false))).toStrictEqual([]);
  });

  it("reports a search that finds nothing by length and filter count only", () => {
    const searched = modelAt("/?q=nothing-matches&age=1");

    const { calls } = step(
      searched,
      Message.SucceededFetchJobs({
        generation: searched.generation,
        page: { generatedAt: 1, jobs: [], total: 0 },
      })
    );

    expect(tracked(calls)).toStrictEqual([
      AnalyticsEvent.SearchNoResults({
        emptySelection: false,
        filterCount: 1,
        queryLength: 15,
      }),
    ]);
    expect(JSON.stringify(calls)).not.toContain("nothing-matches");
  });

  it("ignores a stale empty answer and a page with results", () => {
    const board = modelAt("/");

    expect(
      tracked(
        step(
          board,
          Message.SucceededFetchJobs({
            generation: board.generation - 1,
            page: { generatedAt: 1, jobs: [], total: 0 },
          })
        ).calls
      )
    ).toStrictEqual([]);
    expect(
      tracked(
        step(
          board,
          Message.SucceededFetchJobs({
            generation: board.generation,
            page: { generatedAt: 1, jobs: [], total: 3 },
          })
        ).calls
      )
    ).toStrictEqual([]);
  });

  it("reports a board with no selection as finding nothing", () => {
    const { calls } = step(
      { ...modelAt("/"), filters: { ...defaultFilters, roles: ["Director"] } },
      Message.ToggledRole({ role: "Director" })
    );

    expect(tracked(calls)).toContainEqual(
      AnalyticsEvent.SearchNoResults({
        emptySelection: true,
        filterCount: 1,
        queryLength: 0,
      })
    );
  });

  it("reports an empty board served to a landing visitor", () => {
    const landed = application.init(
      {
        origin: ORIGIN,
        preload: Preload.Board({
          filters: defaultFilters,
          generatedAt: 1,
          jobs: [],
          stats: null,
          total: 0,
        }),
      },
      Option.getOrThrow(fromString(`${ORIGIN}/`))
    ).model;

    expect(tracked(landingCallsOf(landed))).toContainEqual(
      AnalyticsEvent.SearchNoResults({
        emptySelection: false,
        filterCount: 0,
        queryLength: 0,
      })
    );
  });

  it("reports a missing job on landing and after an in-app fetch", () => {
    const path = jobRouter({ id: "gone" });

    const served = application.init(
      { origin: ORIGIN, preload: Preload.JobMissing() },
      Option.getOrThrow(fromString(`${ORIGIN}${path}`))
    ).model;

    expect(tracked(landingCallsOf(served))).toContainEqual(
      AnalyticsEvent.JobNotFound()
    );

    const { calls } = step(
      modelAt(path),
      Message.SucceededFetchJob({ id: "gone", job: Option.none() })
    );

    expect(tracked(calls)).toStrictEqual([AnalyticsEvent.JobNotFound()]);
  });

  it("names which listing page was empty, never its slug", () => {
    const route = Route.Company({ slug: "no-such-company" });

    const { calls } = step(
      modelAt(companyRouter({ slug: "no-such-company" })),
      Message.SucceededFetchListing({
        listing: { generatedAt: 1, jobs: [], summary: null, total: 0 },
        route,
      })
    );

    expect(tracked(calls)).toStrictEqual([
      AnalyticsEvent.ListingNotFound({ kind: "company" }),
    ]);
    expect(JSON.stringify(calls)).not.toContain("no-such-company");

    const served = application.init(
      {
        origin: ORIGIN,
        preload: Preload.Listing({
          generatedAt: 1,
          jobs: [],
          summary: null,
          total: 0,
        }),
      },
      Option.getOrThrow(fromString(`${ORIGIN}/roles/director/remote-canada`))
    ).model;

    expect(tracked(landingCallsOf(served))).toContainEqual(
      AnalyticsEvent.ListingNotFound({ kind: "role" })
    );
  });

  it("keeps only campaign parameters from the landing URL", () => {
    expect(
      campaignOf("?ref=producthunt&utm_source=ph&q=director&utm_medium=")
    ).toStrictEqual({ ref: "producthunt", utm_source: "ph" });
  });

  it("builds version 7 identifiers that sort by time", () => {
    const id = uuidV7Of(
      1_760_000_000_000,
      Array.from({ length: 16 }, () => 255)
    );

    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
    );
    expect(uuidV7Of(1, []) < uuidV7Of(2, [])).toBe(true);
  });

  it("stays off without a key, when the browser asks not to be tracked, or under automation", () => {
    const signals = {
      anonymousId: "01a1b6e0-c62b-7b4b-a9dd-ebde4bc35a99",
      automated: false,
      doNotTrack: null,
      gpc: false,
      hostname: "gatechange.dev",
      protocol: "https:",
    };

    expect(analyticsKeyOf(null, signals)).toStrictEqual(Option.none());
    expect(analyticsKeyOf("not-a-key", signals)).toStrictEqual(Option.none());
    expect(analyticsKeyOf(KEY, { ...signals, gpc: true })).toStrictEqual(
      Option.none()
    );
    expect(analyticsKeyOf(KEY, { ...signals, doNotTrack: "1" })).toStrictEqual(
      Option.none()
    );
    expect(analyticsKeyOf(KEY, { ...signals, automated: true })).toStrictEqual(
      Option.none()
    );
    expect(analyticsKeyOf(KEY, signals)).toStrictEqual(Option.some(KEY));
  });
});

const page = () =>
  new Response("<html><head></head><body></body></html>", {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const upstreamSpy = () =>
  vi.fn(async (_request: Request) => {
    await Promise.resolve();

    return new Response('{"status":1}', {
      headers: {
        "cache-control": "public, max-age=3600",
        "set-cookie": "ph=1",
      },
      status: 200,
    });
  });

const batchFor = (key: string) => JSON.stringify({ api_key: key, batch: [] });

const ingest = (path: string, init: RequestInit = {}, body = batchFor(KEY)) =>
  new Request(`${ORIGIN}/ingest${path}`, {
    body: init.method === "GET" ? null : body,
    headers: {
      authorization: "Bearer member-token",
      "content-length": String(body.length),
      "content-type": "application/json",
      cookie: "better-auth.session_token=secret",
    },
    method: "POST",
    ...init,
  });

describe("ingest proxy", () => {
  it.effect(
    "forwards allowlisted paths to the region host without credentials or caching",
    () =>
      Effect.gen(function* proxyForwards() {
        const upstream = upstreamSpy();

        const response = yield* proxyIngest(
          ingest("/batch/?compression=none"),
          configured,
          upstream
        );

        const sent = upstream.mock.calls[0]?.[0];

        expect(sent?.url).toBe(
          "https://eu.i.posthog.com/batch/?compression=none"
        );
        expect(sent?.headers.has("cookie")).toBe(false);
        expect(sent?.headers.has("authorization")).toBe(false);
        expect(sent?.headers.get("content-type")).toBe("application/json");
        expect(response.status).toBe(200);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.headers.get("cache-control")).toBe("no-store");
      })
  );

  it.effect("refuses paths outside the allowlist and non-POST methods", () =>
    Effect.gen(function* proxyRefuses() {
      const upstream = upstreamSpy();

      const decoy = yield* proxyIngest(
        ingest("/api/projects/"),
        configured,
        upstream
      );

      const read = yield* proxyIngest(
        ingest("/flags/", { method: "GET" }),
        configured,
        upstream
      );

      expect(decoy.status).toBe(404);
      expect(read.status).toBe(405);
      expect(upstream).not.toHaveBeenCalled();
    })
  );

  it.effect(
    "relays only this project's events and refuses oversized or encoded bodies",
    () =>
      Effect.gen(function* proxyGuards() {
        const upstream = upstreamSpy();

        const foreign = yield* proxyIngest(
          ingest("/e/", {}, batchFor("phc_someoneElsesKey99")),
          configured,
          upstream
        );

        const oversized = yield* proxyIngest(
          ingest("/e/", {
            headers: { "content-length": String(1024 * 1024) },
          }),
          configured,
          upstream
        );

        const encoded = yield* proxyIngest(
          ingest("/e/", {
            headers: {
              "content-encoding": "gzip",
              "content-length": "10",
            },
          }),
          configured,
          upstream
        );

        expect(foreign.status).toBe(403);
        expect(oversized.status).toBe(413);
        expect(encoded.status).toBe(415);
        expect(upstream).not.toHaveBeenCalled();
      })
  );

  it.effect("is a no-op without PostHog config", () =>
    Effect.gen(function* proxyOff() {
      const upstream = upstreamSpy();

      const response = yield* proxyIngest(
        ingest("/batch/"),
        analyticsOf({}),
        upstream
      );

      expect(response.status).toBe(404);
      expect(upstream).not.toHaveBeenCalled();
    })
  );

  it.effect("puts the project key in HTML only when configured", () =>
    Effect.gen(function* injectKey() {
      const off = yield* withAnalyticsKey(page(), analyticsOf({}), true);
      const on = yield* withAnalyticsKey(page(), configured, true);

      const json = yield* withAnalyticsKey(
        Response.json({ ok: true }),
        configured,
        true
      );

      expect(yield* Effect.promise(async () => await off.text())).not.toContain(
        "posthog-key"
      );
      expect(yield* Effect.promise(async () => await on.text())).toContain(
        `<meta name="posthog-key" content="${KEY}"></head>`
      );
      expect(yield* Effect.promise(async () => await json.text())).toBe(
        '{"ok":true}'
      );
    })
  );
});

const shared = () =>
  new Response("<html><head></head><body></body></html>", {
    headers: {
      "cache-control": "public, max-age=0, s-maxage=600",
      "content-type": "text/html; charset=utf-8",
    },
  });

const workerBindings = {
  ASSETS: { fetch: async () => await Promise.resolve(new Response("x")) },
  BACKEND: { fetch: async () => await Promise.resolve(new Response("x")) },
  MCP_ANONYMOUS_LIMIT: {
    limit: async () => await Promise.resolve({ success: true }),
  },
  MCP_TOKEN_LIMIT: {
    limit: async () => await Promise.resolve({ success: true }),
  },
  PUBLIC_READ_LIMIT: {
    limit: async () => await Promise.resolve({ success: true }),
  },
  SESSION_READ_LIMIT: {
    limit: async () => await Promise.resolve({ success: true }),
  },
};

const visitorFrom = (cf: Readonly<Record<string, string>> | undefined) =>
  Object.assign(new Request(ORIGIN), { cf });

describe("analytics by location", () => {
  it.each([
    [{ country: "US", regionCode: "CA" }, true],
    [{ country: "CA", regionCode: "BC" }, true],
    [{ country: "CA", regionCode: "QC" }, false],
    [{ country: "CA" }, false],
    [{ country: "GB", regionCode: "ENG" }, false],
    [{ country: "DE", regionCode: "BE" }, false],
    [{ country: "NG", regionCode: "LA" }, false],
    [{}, false],
    [undefined, false],
  ])("allows it for %o: %s", (cf, allowed) => {
    expect(analyticsAllowedFor(visitorFrom(cf))).toBe(allowed);
  });

  it("refuses a visitor whose browser sends a privacy signal", () => {
    const location = { country: "US", regionCode: "TX" };

    for (const [name, value] of [
      ["DNT", "1"],
      ["Sec-GPC", "1"],
    ] as const) {
      const request = Object.assign(
        new Request(ORIGIN, { headers: { [name]: value } }),
        { cf: location }
      );

      expect(analyticsAllowedFor(request)).toBe(false);
    }
  });

  it("keeps no-store on a private page that gets the key", async () => {
    const response = await worker.fetch(
      Object.assign(new Request(`${ORIGIN}/account`), {
        cf: { country: "US", regionCode: "TX" },
      }),
      {
        ...workerBindings,
        ASSETS: { fetch: async () => await Promise.resolve(shared()) },
        POSTHOG_PROJECT_KEY: KEY,
        POSTHOG_REGION: "eu",
      },
      {
        waitUntil: (work: Promise<unknown>) => {
          void work;
        },
      }
    );

    expect(await response.text()).toContain("posthog-key");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it.effect("adds no key where analytics are not allowed", () =>
    Effect.gen(function* refused() {
      const response = yield* withAnalyticsKey(shared(), configured, false);

      expect(
        yield* Effect.promise(async () => await response.text())
      ).not.toContain("posthog-key");
      expect(response.headers.get("cache-control")).toBe(
        "public, max-age=0, s-maxage=600"
      );
    })
  );

  it.effect("keeps a page with the key out of shared caches", () =>
    Effect.gen(function* tagged() {
      const response = yield* withAnalyticsKey(shared(), configured, true);

      expect(response.headers.get("cache-control")).toBe("private, max-age=0");
    })
  );

  it("reads the location of the request the Worker serves", async () => {
    const htmlAssets = {
      fetch: async () => await Promise.resolve(shared()),
    };

    const serve = async (cf: Readonly<Record<string, string>>) => {
      const response = await worker.fetch(
        Object.assign(new Request(`${ORIGIN}/favicon.svg`), { cf }),
        {
          ...workerBindings,
          ASSETS: htmlAssets,
          POSTHOG_PROJECT_KEY: KEY,
          POSTHOG_REGION: "eu",
        },
        {
          waitUntil: (work: Promise<unknown>) => {
            void work;
          },
        }
      );

      return await response.text();
    };

    expect(await serve({ country: "US", regionCode: "TX" })).toContain(
      "posthog-key"
    );
    expect(await serve({ country: "DE", regionCode: "BE" })).not.toContain(
      "posthog-key"
    );
  });
});

describe("worker ingest route", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const bindings = {
    ASSETS: { fetch: async () => await Promise.resolve(new Response("x")) },
    BACKEND: { fetch: async () => await Promise.resolve(new Response("x")) },
    MCP_ANONYMOUS_LIMIT: {
      limit: async () => await Promise.resolve({ success: true }),
    },
    MCP_TOKEN_LIMIT: {
      limit: async () => await Promise.resolve({ success: true }),
    },
    PUBLIC_READ_LIMIT: {
      limit: async () => await Promise.resolve({ success: true }),
    },
    SESSION_READ_LIMIT: {
      limit: async () => await Promise.resolve({ success: true }),
    },
  };

  const lifetime = {
    waitUntil: () => {
      expect.fail("the ingest route schedules no background work");
    },
  };

  it("never reaches the backend, and proxies only when configured", async () => {
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}", { status: 200 }));

    const off = await worker.fetch(ingest("/e/"), bindings, lifetime);

    expect(off.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();

    const on = await worker.fetch(
      ingest("/e/"),
      { ...bindings, POSTHOG_PROJECT_KEY: KEY, POSTHOG_REGION: "us" },
      lifetime
    );

    expect(on.status).toBe(200);
    expect(upstream.mock.calls[0]?.[0]).toBeInstanceOf(Request);
    expect(new Request(upstream.mock.calls[0]?.[0] ?? "").url).toBe(
      "https://us.i.posthog.com/e/"
    );
  });
});
