// @effect-diagnostics asyncFunction:off nodeBuiltinImport:off -- The stubbed fetch is Promise-based, and its background request settles on a real timer.
import { setTimeout } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { AccountId } from "@rat-stack/core/contracts";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { AuthClient } from "../src/client/account/auth-client.js";
import {
  Analytics,
  deviceOf,
  SESSION_IDLE_MS,
  visitOf,
} from "../src/client/analytics/client.js";
import {
  AnalyticsCall,
  AnalyticsEvent,
} from "../src/client/analytics/events.js";
import { JobQueries } from "../src/client/board/queries.js";

const KEY = "phc_testProjectKey123";

const ada = Schema.decodeSync(AccountId)("user_ada");

const pageView = AnalyticsCall.Track({
  event: AnalyticsEvent.PageViewed({ route: "Board" }),
});

const SentEvent = Schema.Struct({
  distinct_id: Schema.String,
  event: Schema.String,
  properties: Schema.Record(
    Schema.String,
    Schema.Union([Schema.Boolean, Schema.Finite, Schema.String])
  ),
});

const decodeBatch = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ batch: Schema.Array(SentEvent) }))
);

const stubBrowser = (
  address = "https://jobs.example",
  tab = new Map<string, string>()
) => {
  const idle: (() => void)[] = [];
  const pageListeners = new Map<string, () => void>();

  const page = {
    addEventListener: (name: string, listener: () => void) => {
      pageListeners.set(name, listener);
    },
    querySelector: (selector: string) =>
      selector.startsWith("meta") ? { getAttribute: () => KEY } : null,
    referrer: "",
    visibilityState: "visible",
  };

  vi.stubGlobal("document", page);
  vi.stubGlobal("navigator", { doNotTrack: null });
  const { host, hostname, origin, protocol } = new URL(address);

  vi.stubGlobal("location", {
    host,
    hostname,
    origin,
    pathname: "/",
    protocol,
  });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly observe = vi.fn();
    }
  );
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    requestIdleCallback: (task: () => void) => {
      idle.push(task);
    },
    sessionStorage: {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => {
        tab.set(key, value);
      },
    },
  });

  return {
    becomeIdle: () => {
      for (const task of idle.splice(0)) {
        task();
      }
    },
    hide: () => {
      page.visibilityState = "hidden";
      pageListeners.get("visibilitychange")?.();
    },
  };
};

const pathOf = (url: URL | RequestInfo) =>
  url instanceof URL ? url.pathname : "";

const postings = () => {
  const bodies: string[] = [];

  return {
    bodies,
    events: () => bodies.flatMap((body) => decodeBatch(body).batch),
    fetch: async (_url: URL | RequestInfo, init?: RequestInit) => {
      bodies.push(await new Response(init?.body).text());

      return new Response("{}");
    },
  };
};

const settled = Effect.promise(async () => {
  await setTimeout(5);
});

const withAnalytics = <A, E>(
  fetch: ReturnType<typeof postings>["fetch"],
  body: (send: Analytics["Service"]["send"]) => Effect.Effect<A, E>
) =>
  Analytics.use(({ send }) => body(send)).pipe(
    Effect.provide(Analytics.layer({})),
    Effect.provideService(FetchHttpClient.Fetch, fetch)
  );

describe("analytics transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.effect("omits credentials for ingest and keeps them for the board", () =>
    Effect.gen(function* transports() {
      const browser = stubBrowser();
      const seen = new Map<string, RequestInit | undefined>();

      const fetch = async (url: URL | RequestInfo, init?: RequestInit) => {
        seen.set(pathOf(url), init);

        return await Promise.resolve(new Response("{}", { status: 503 }));
      };

      yield* Effect.gen(function* visit() {
        const { send } = yield* Analytics;
        const queries = yield* JobQueries;
        const auth = yield* AuthClient;

        yield* send([AnalyticsCall.Anonymous(), pageView]);
        browser.becomeIdle();
        yield* Effect.ignore(queries.stats);
        yield* Effect.ignore(auth.currentAccount);
        yield* settled;
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            JobQueries.layer.pipe(Layer.provideMerge(Analytics.layer({}))),
            AuthClient.layer
          )
        ),
        Effect.scoped,
        Effect.provideService(FetchHttpClient.Fetch, fetch)
      );

      expect(seen.get("/ingest/batch/")).toMatchObject({
        credentials: "omit",
        keepalive: true,
      });
      expect(seen.has("/rpc/")).toBe(true);
      expect(seen.get("/rpc/")?.credentials).not.toBe("omit");
      expect(seen.has("/api/auth/get-session")).toBe(true);
      expect(seen.get("/api/auth/get-session")?.credentials).not.toBe("omit");
    })
  );
});

describe("analytics identity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.effect(
    "sends a signed-in visitor's first page view as their account",
    () =>
      Effect.gen(function* signedIn() {
        const browser = stubBrowser();
        const wire = postings();

        yield* withAnalytics(wire.fetch, (send) =>
          Effect.gen(function* visit() {
            yield* send([pageView]);
            browser.becomeIdle();
            yield* settled;

            expect(wire.bodies).toStrictEqual([]);

            yield* send([AnalyticsCall.Identify({ userId: ada })]);
            yield* settled;
          })
        );

        expect(
          wire.events().map(({ distinct_id, event, properties }) => ({
            distinct_id,
            event,
            person: properties.$process_person_profile,
          }))
        ).toStrictEqual([
          { distinct_id: ada, event: "$pageview", person: true },
        ]);
      })
  );

  it.effect(
    "sends an anonymous visitor's page view once the session is out",
    () =>
      Effect.gen(function* anonymous() {
        const browser = stubBrowser();
        const wire = postings();

        yield* withAnalytics(wire.fetch, (send) =>
          Effect.gen(function* visit() {
            yield* send([AnalyticsCall.Anonymous()]);
            yield* send([pageView]);
            browser.becomeIdle();
            yield* settled;
          })
        );

        const [view, ...rest] = wire.events();

        expect(rest).toStrictEqual([]);
        expect(view?.event).toBe("$pageview");
        expect(view?.distinct_id).not.toBe(ada);
        expect(view?.properties.$process_person_profile).toBe(false);
      })
  );

  it.effect("does not wait for the idle callback any longer than before", () =>
    Effect.gen(function* idleFirst() {
      const browser = stubBrowser();
      const wire = postings();

      yield* withAnalytics(wire.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([pageView]);
          browser.becomeIdle();
          yield* send([AnalyticsCall.Anonymous()]);
          yield* settled;
        })
      );

      expect(wire.events().map(({ event }) => event)).toStrictEqual([
        "$pageview",
      ]);
    })
  );

  it.effect("releases held events when the tab hides, then merges them", () =>
    Effect.gen(function* hidden() {
      const browser = stubBrowser();
      const wire = postings();

      yield* withAnalytics(wire.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([pageView]);
          browser.hide();
          yield* settled;

          expect(wire.events().map(({ event }) => event)).toStrictEqual([
            "$pageview",
            "$pageleave",
          ]);

          yield* send([AnalyticsCall.Identify({ userId: ada })]);
          yield* settled;
        })
      );

      const [view, , identify] = wire.events();

      expect(identify?.event).toBe("$identify");
      expect(identify?.distinct_id).toBe(ada);
      expect(identify?.properties.$anon_distinct_id).toBe(view?.distinct_id);
    })
  );

  it.effect("merges a visit that signs in after the session was out", () =>
    Effect.gen(function* midVisit() {
      const browser = stubBrowser();
      const wire = postings();

      yield* withAnalytics(wire.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([AnalyticsCall.Anonymous(), pageView]);
          browser.becomeIdle();
          yield* settled;
          yield* send([AnalyticsCall.Identify({ userId: ada })]);
          yield* settled;
        })
      );

      const [view, identify] = wire.events();

      expect(view?.properties.$process_person_profile).toBe(false);
      expect(identify?.event).toBe("$identify");
      expect(identify?.properties.$anon_distinct_id).toBe(view?.distinct_id);
    })
  );
});

const anonymousVisit = (browser: ReturnType<typeof stubBrowser>) =>
  Effect.gen(function* visit() {
    const wire = postings();

    yield* withAnalytics(wire.fetch, (send) =>
      Effect.gen(function* landing() {
        yield* send([AnalyticsCall.Anonymous(), pageView]);
        browser.becomeIdle();
        yield* settled;
      })
    );

    return wire.events();
  });

const drawsFor = (bytes: readonly number[]) => {
  const draws = bytes.map((byte) => (byte + 0.5) / 256);

  vi.spyOn(Math, "random").mockImplementation(() => draws.shift() ?? 0.5);
};

const SESSION_DRAWS = Array.from({ length: 16 }, () => 0);

const CLOCK_BYTES = [0, 0, 0, 0, 0, 0];

const SEEDED_ID_BYTES = [
  0x07, 0x2e, 0x04, 0xd9, 0x91, 0xa3, 0xb0, 0x05, 0xd5, 0xfc,
];

describe("analytics for automated renderers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.effect("sends nothing from a page loaded over http", () =>
    Effect.gen(function* insecure() {
      expect(
        yield* anonymousVisit(stubBrowser("http://jobs.example"))
      ).toStrictEqual([]);
    })
  );

  it.effect("sends nothing from an http host that only looks local", () =>
    Effect.gen(function* lookalike() {
      expect(
        yield* anonymousVisit(stubBrowser("http://localhost.jobs.example"))
      ).toStrictEqual([]);
    })
  );

  it.effect("sends from a local stage over http", () =>
    Effect.gen(function* local() {
      const [view] = yield* anonymousVisit(
        stubBrowser("http://localhost:1337")
      );

      expect(view?.event).toBe("$pageview");
      expect(view?.properties.$current_url).toBe("http://localhost:1337/");
    })
  );

  it.effect("sends nothing from the seeded renderer", () =>
    Effect.gen(function* seeded() {
      drawsFor([...SESSION_DRAWS, ...CLOCK_BYTES, ...SEEDED_ID_BYTES]);

      expect(yield* anonymousVisit(stubBrowser())).toStrictEqual([]);
    })
  );

  it.effect("still sends from a browser one byte away from that id", () =>
    Effect.gen(function* nearby() {
      drawsFor([
        ...SESSION_DRAWS,
        ...CLOCK_BYTES,
        ...SEEDED_ID_BYTES.slice(0, -1),
        0xfd,
      ]);

      const [view] = yield* anonymousVisit(stubBrowser());

      expect(view?.distinct_id.endsWith("-772e-84d9-91a3b005d5fd")).toBe(true);
    })
  );
});

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

const ANDROID_EDGE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 EdgA/141.0.0.0";

const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

describe("analytics visit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.effect("keeps one visit across reloads in the same tab", () =>
    Effect.gen(function* reloads() {
      const tab = new Map<string, string>();
      const [first] = yield* anonymousVisit(stubBrowser(undefined, tab));
      const [second] = yield* anonymousVisit(stubBrowser(undefined, tab));
      const [otherTab] = yield* anonymousVisit(stubBrowser());

      expect(second?.distinct_id).toBe(first?.distinct_id);
      expect(second?.properties.$session_id).toBe(
        first?.properties.$session_id
      );
      expect(otherTab?.distinct_id).not.toBe(first?.distinct_id);
    })
  );

  it.effect("reads nothing from the device on a page without the key", () =>
    Effect.gen(function* untagged() {
      const reads: string[] = [];

      stubBrowser();
      vi.stubGlobal("document", {
        addEventListener: vi.fn(),
        querySelector: () => null,
        referrer: "",
        visibilityState: "visible",
      });
      vi.stubGlobal(
        "navigator",
        new Proxy(
          {},
          {
            get: (_target, name) => {
              reads.push(String(name));

              return null;
            },
          }
        )
      );
      vi.stubGlobal("window", {
        addEventListener: vi.fn(),
        get sessionStorage() {
          reads.push("sessionStorage");

          return null;
        },
      });

      const wire = postings();

      yield* withAnalytics(wire.fetch, (send) => send([pageView]));

      expect(reads).toStrictEqual([]);
      expect(wire.bodies).toStrictEqual([]);
    })
  );

  it("starts a new session after 30 idle minutes, same visitor", () => {
    const stored = JSON.stringify({
      anonymousId: "anon",
      seenAt: 0,
      sessionId: "old",
    });

    const fresh = { anonymousId: "new-anon", sessionId: "new" };

    expect(visitOf(stored, 29 * 60 * 1000, fresh)).toStrictEqual({
      anonymousId: "anon",
      identified: false,
      sessionId: "old",
    });
    expect(visitOf(stored, 30 * 60 * 1000, fresh)).toStrictEqual({
      anonymousId: "anon",
      identified: false,
      sessionId: "new",
    });
    expect(visitOf("not json", 0, fresh)).toStrictEqual({
      ...fresh,
      identified: false,
    });
  });

  it.effect("starts a new session in an open tab after 30 idle minutes", () =>
    Effect.gen(function* idle() {
      const browser = stubBrowser();
      const wire = postings();

      yield* withAnalytics(wire.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([AnalyticsCall.Anonymous(), pageView]);
          browser.becomeIdle();
          yield* TestClock.adjust(SESSION_IDLE_MS - 1);
          yield* send([pageView]);
          yield* TestClock.adjust(SESSION_IDLE_MS);
          yield* send([pageView]);
          yield* settled;
        })
      );

      const [first, active, afterIdle] = wire.events();

      expect(active?.properties.$session_id).toBe(
        first?.properties.$session_id
      );
      expect(afterIdle?.properties.$session_id).not.toBe(
        first?.properties.$session_id
      );
      expect(afterIdle?.distinct_id).toBe(first?.distinct_id);
    })
  );

  it.effect("starts a new visit in storage when the visitor signs out", () =>
    Effect.gen(function* signOut() {
      const tab = new Map<string, string>();
      const [signedIn] = yield* anonymousVisit(stubBrowser(undefined, tab));
      const wire = postings();

      stubBrowser(undefined, tab);
      yield* withAnalytics(wire.fetch, (send) => send([AnalyticsCall.Reset()]));

      const [afterReload] = yield* anonymousVisit(stubBrowser(undefined, tab));

      expect(afterReload?.distinct_id).not.toBe(signedIn?.distinct_id);
      expect(afterReload?.properties.$session_id).not.toBe(
        signedIn?.properties.$session_id
      );
    })
  );

  it.effect("drops an identified id when the tab reloads signed out", () =>
    Effect.gen(function* signedOutElsewhere() {
      const tab = new Map<string, string>();
      const signIn = postings();
      let browser = stubBrowser(undefined, tab);

      yield* withAnalytics(signIn.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([AnalyticsCall.Anonymous(), pageView]);
          browser.becomeIdle();
          yield* send([AnalyticsCall.Identify({ userId: ada })]);
          yield* settled;
        })
      );

      const [anonymousView] = signIn.events();
      const reload = postings();

      browser = stubBrowser(undefined, tab);
      yield* withAnalytics(reload.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([pageView]);
          yield* send([AnalyticsCall.Anonymous()]);
          browser.becomeIdle();
          yield* settled;
        })
      );

      const [view, ...rest] = reload.events();

      expect(rest).toStrictEqual([]);
      expect(view?.distinct_id).not.toBe(anonymousView?.distinct_id);
      expect(view?.properties.$session_id).not.toBe(
        anonymousView?.properties.$session_id
      );
    })
  );

  it.effect("drops an identified id when the tab hides before the check", () =>
    Effect.gen(function* hiddenEarly() {
      const tab = new Map<string, string>();
      const signIn = postings();
      let browser = stubBrowser(undefined, tab);

      yield* withAnalytics(signIn.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([AnalyticsCall.Anonymous(), pageView]);
          browser.becomeIdle();
          yield* send([AnalyticsCall.Identify({ userId: ada })]);
          yield* settled;
        })
      );

      const [anonymousView] = signIn.events();
      const reload = postings();

      browser = stubBrowser(undefined, tab);
      yield* withAnalytics(reload.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([pageView]);
          browser.hide();
          yield* settled;
        })
      );

      const sent = reload.events();

      expect(sent.map(({ event }) => event)).toStrictEqual([
        "$pageview",
        "$pageleave",
      ]);
      expect(
        sent.some(
          ({ distinct_id }) => distinct_id === anonymousView?.distinct_id
        )
      ).toBe(false);
    })
  );

  it.effect(
    "closes the page under the old visit when the visitor signs out",
    () =>
      Effect.gen(function* signOutThenLeave() {
        const browser = stubBrowser();
        const wire = postings();

        yield* withAnalytics(wire.fetch, (send) =>
          Effect.gen(function* visit() {
            yield* send([AnalyticsCall.Anonymous(), pageView]);
            browser.becomeIdle();
            yield* send([AnalyticsCall.Reset()]);
            browser.hide();
            yield* settled;
          })
        );

        const [view, leave, ...rest] = wire.events();

        expect(rest).toStrictEqual([]);
        expect(leave?.event).toBe("$pageleave");
        expect(leave?.distinct_id).toBe(view?.distinct_id);
        expect(leave?.properties.$session_id).toBe(
          view?.properties.$session_id
        );
      })
  );

  it.effect(
    "starts the page leave request before the hide handler returns",
    () =>
      Effect.gen(function* synchronous() {
        const browser = stubBrowser();
        const calls: string[] = [];

        const fetch = async (url: URL | RequestInfo) => {
          calls.push(pathOf(url));

          return await Promise.resolve(new Response("{}"));
        };

        yield* withAnalytics(fetch, (send) =>
          Effect.gen(function* visit() {
            yield* send([AnalyticsCall.Anonymous(), pageView]);
            browser.becomeIdle();
            yield* settled;
            calls.length = 0;
            browser.hide();

            expect(calls).toStrictEqual(["/ingest/batch/"]);
          })
        );
      })
  );

  it.effect("sends one page leave when the tab hides after a page view", () =>
    Effect.gen(function* leaves() {
      const browser = stubBrowser();
      const wire = postings();

      yield* withAnalytics(wire.fetch, (send) =>
        Effect.gen(function* visit() {
          yield* send([AnalyticsCall.Anonymous(), pageView]);
          browser.becomeIdle();
          yield* settled;
          browser.hide();
          browser.hide();
          yield* settled;
        })
      );

      const [view, leave, ...rest] = wire.events();

      expect(rest).toStrictEqual([]);
      expect(leave?.event).toBe("$pageleave");
      expect(leave?.properties.$session_id).toBe(view?.properties.$session_id);
    })
  );

  it("names the device, browser and system from the user agent", () => {
    expect(deviceOf(IPHONE)).toStrictEqual({
      $browser: "Safari",
      $device_type: "Mobile",
      $os: "iOS",
    });
    expect(deviceOf(MAC_CHROME)).toStrictEqual({
      $browser: "Chrome",
      $device_type: "Desktop",
      $os: "Mac OS X",
    });
    expect(deviceOf(ANDROID_TABLET)).toMatchObject({
      $device_type: "Tablet",
      $os: "Android",
    });
    expect(deviceOf(MAC_SAFARI, 5)).toStrictEqual({
      $browser: "Safari",
      $device_type: "Tablet",
      $os: "iOS",
    });
    expect(deviceOf(MAC_SAFARI)).toMatchObject({ $device_type: "Desktop" });
    expect(deviceOf(ANDROID_EDGE)).toMatchObject({
      $browser: "Microsoft Edge",
      $device_type: "Mobile",
    });
  });
});
