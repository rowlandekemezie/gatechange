import { inspect } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import {
  ANONYMOUS_MCP_CALLS_PER_MINUTE,
  TOKEN_MCP_CALLS_PER_MINUTE,
} from "@rat-stack/core";
import { Effect, Schema } from "effect";
import { vi } from "vitest";

import {
  ASSET_HEADERS,
  PRIVATE_CACHE_CONTROL,
  workerFirstPaths,
} from "../src/edge-routes.js";
import worker from "../src/worker.js";

const PUBLIC_CACHE_CONTROL = "public, max-age=0, s-maxage=600";

type BindingName = "ASSETS" | "BACKEND";

const stored = new Map<string, Response>();

const pending: Promise<unknown>[] = [];

const pageCache = {
  // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-based Cache API.
  match: async (key: Request) => await Promise.resolve(stored.get(key.url)),
  // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-based Cache API.
  put: async (key: Request, response: Response) => {
    stored.set(key.url, await Promise.resolve(response));
  },
};

type LimiterName = "anonymous" | "publicRead" | "sessionRead" | "token";

const UNLIMITED: Readonly<Record<LimiterName, number>> = {
  anonymous: Number.POSITIVE_INFINITY,
  publicRead: Number.POSITIVE_INFINITY,
  sessionRead: Number.POSITIVE_INFINITY,
  token: Number.POSITIVE_INFINITY,
};

const edge = (
  backendHeaders: Record<string, string> = {},
  allowed: Partial<Record<LimiterName, number>> = {}
) => {
  const seen: { binding: BindingName; path: string }[] = [];
  const limited: { key: string; limiter: LimiterName }[] = [];
  const limits = { ...UNLIMITED, ...allowed };

  const limiter = (name: LimiterName) => ({
    // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-returning Rate Limiting binding.
    limit: async ({ key }: { readonly key: string }) => {
      limited.push({ key, limiter: name });

      return await Promise.resolve({
        success:
          limited.filter((call) => call.limiter === name && call.key === key)
            .length <= limits[name],
      });
    },
  });

  const binding = (name: BindingName, headers: HeadersInit) => ({
    // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-returning service binding contract.
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      seen.push({ binding: name, path: new URL(request.url).pathname });

      return await Promise.resolve(new Response(name, { headers }));
    },
  });

  const bindings = {
    ASSETS: binding("ASSETS", { "cache-control": PUBLIC_CACHE_CONTROL }),
    BACKEND: binding("BACKEND", backendHeaders),
    MCP_ANONYMOUS_LIMIT: limiter("anonymous"),
    MCP_TOKEN_LIMIT: limiter("token"),
    PUBLIC_READ_LIMIT: limiter("publicRead"),
    SESSION_READ_LIMIT: limiter("sessionRead"),
    SITE_INDEXING: "index",
  };

  const lifetime = {
    waitUntil: (work: Promise<unknown>) => {
      pending.push(work);
    },
  };

  const get = (path: string, headers: HeadersInit = {}, method = "GET") =>
    Effect.promise(
      // @effect-diagnostics-next-line asyncFunction:off -- The edge Worker's fetch is Promise-based.
      async () =>
        await worker.fetch(
          new Request(`https://jobs.example${path}`, { headers, method }),
          bindings,
          lifetime
        )
    );

  return { bindings, get, lifetime, limited, seen };
};

const servedByBrokenLimiter = (
  path: string,
  method: string,
  headers: HeadersInit = {}
) => {
  const site = edge();

  const broken = {
    // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-returning Rate Limiting binding.
    limit: async () => await Promise.reject(new Error("binding down")),
  };

  return Effect.promise(
    // @effect-diagnostics-next-line asyncFunction:off -- The edge Worker's fetch is Promise-based.
    async () =>
      await worker.fetch(
        new Request(`https://jobs.example${path}`, { headers, method }),
        {
          ...site.bindings,
          MCP_ANONYMOUS_LIMIT: broken,
          MCP_TOKEN_LIMIT: broken,
          PUBLIC_READ_LIMIT: broken,
          SESSION_READ_LIMIT: broken,
        },
        site.lifetime
      )
  ).pipe(Effect.map((response) => ({ response, seen: site.seen })));
};

const brokenMcpCall = (
  credentials: Readonly<Record<string, string>>,
  address: string
) =>
  servedByBrokenLimiter("/mcp", "POST", {
    ...credentials,
    "cf-connecting-ip": address,
  }).pipe(Effect.map(({ response }) => response));

const Octet = Schema.Int.check(Schema.isBetween({ maximum: 255, minimum: 0 }));

const bodyOf = (response: Response) =>
  Effect.promise(
    // @effect-diagnostics-next-line asyncFunction:off -- Response.text is Promise-based.
    async () => await response.text()
  );

beforeEach(() => {
  vi.stubGlobal("caches", {
    // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-based Cache API.
    open: async () => await Promise.resolve(pageCache),
  });
});

afterEach(() => {
  stored.clear();
  pending.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("public read limit", () => {
  it.effect(
    "answers an anonymous /rpc call past the limit with a clean 429",
    () =>
      Effect.gen(function* overLimit() {
        const site = edge({}, { publicRead: 1 });
        const address = { "cf-connecting-ip": "203.0.113.9" };

        const allowed = yield* site.get("/rpc/", address, "POST");
        const refused = yield* site.get("/rpc/", address, "POST");

        expect(allowed.status).toBe(200);
        expect(refused.status).toBe(429);
        expect(refused.headers.get("retry-after")).toBe("60");
        expect(refused.headers.get("cache-control")).toBe("private, no-store");
        expect(
          site.seen.filter(({ binding }) => binding === "BACKEND")
        ).toHaveLength(1);
      })
  );

  it.effect("keeps a cookie's calls out of the anonymous bucket", () =>
    Effect.gen(function* separateBuckets() {
      const site = edge({}, { publicRead: 0 });

      const member = yield* site.get(
        "/rpc/",
        { "cf-connecting-ip": "203.0.113.9", cookie: "session=abc" },
        "POST"
      );

      expect(member.status).toBe(200);
      expect(site.limited.map(({ limiter }) => limiter)).toStrictEqual([
        "sessionRead",
      ]);
    })
  );

  it.effect("limits a cookie's calls in their own bucket too", () =>
    Effect.gen(function* boundedCookie() {
      const site = edge({}, { sessionRead: 0 });

      const refused = yield* site.get(
        "/rpc/",
        { cookie: "anything=1" },
        "POST"
      );

      expect(refused.status).toBe(429);
    })
  );

  it.effect(
    "answers a filtered board past the limit with the static shell",
    () =>
      Effect.gen(function* limitedBoard() {
        const site = edge({}, { publicRead: 0 });

        const refused = yield* site.get("/?q=a");

        expect(refused.status).toBe(429);
        expect(refused.headers.get("retry-after")).toBe("60");
        expect(refused.headers.get("cache-control")).toBe("private, no-store");
        expect(refused.headers.get("x-robots-tag")).toBe("noindex");
        expect(yield* bodyOf(refused)).toBe("ASSETS");
        expect(
          site.seen.filter(({ binding }) => binding === "BACKEND")
        ).toHaveLength(0);
      })
  );

  it.effect.each(["/", "/?utm_source=mail", "/pricing", "/about"])(
    "spends nothing on %s, which the edge cache serves",
    (path) =>
      Effect.gen(function* cached() {
        const site = edge({}, { publicRead: 0 });

        yield* site.get(path);

        expect(site.limited).toHaveLength(0);
      })
  );

  it.effect.each([
    ["/api/auth/get-session", "GET"],
    ["/unsubscribe", "POST"],
    ["/webhooks/stripe", "POST"],
    ["/.well-known/mcp.json", "GET"],
  ] as const)("leaves %s to its own rules", ([path, method]) =>
    Effect.gen(function* untouched() {
      const site = edge({}, { publicRead: 0, sessionRead: 0 });

      const response = yield* site.get(path, {}, method);

      expect(response.status).toBe(200);
      expect(site.limited).toHaveLength(0);
    })
  );

  it.effect.each([
    ["POST", "/rpc"],
    ["GET", "/?q=a"],
  ] as const)(
    "counts %s %s locally when the limiter rejects",
    ([method, path]) =>
      Effect.gen(function* localFallback() {
        const logged = vi.spyOn(console, "log").mockImplementation(() => {});

        const { response, seen } = yield* servedByBrokenLimiter(path, method);

        expect(response.status).toBe(200);
        expect(seen.some(({ binding }) => binding === "BACKEND")).toBe(true);
        expect(inspect(logged.mock.calls, { depth: 4 })).toContain(
          "binding down"
        );
      })
  );

  it.effect("counts one IPv6 subnet as one address", () =>
    Effect.gen(function* subnet() {
      const site = edge();

      for (const address of [
        "2001:db8:1:2:aaaa:bbbb:cccc:dddd",
        "2001:0DB8:1:2::1",
        "2001:db8:1:2::",
      ]) {
        yield* site.get("/rpc/", { "cf-connecting-ip": address }, "POST");
      }

      expect(new Set(site.limited.map(({ key }) => key))).toStrictEqual(
        new Set(["jobs.example|2001:db8:1:2"])
      );
    })
  );

  it.effect("keeps IPv4 addresses and short IPv6 subnets distinct", () =>
    Effect.gen(function* distinct() {
      const site = edge();

      for (const address of ["203.0.113.9", "::1", "2001:db8::1"]) {
        yield* site.get("/rpc/", { "cf-connecting-ip": address }, "POST");
      }

      expect(site.limited.map(({ key }) => key)).toStrictEqual([
        "jobs.example|203.0.113.9",
        "jobs.example|0:0:0:0",
        "jobs.example|2001:db8:0:0",
      ]);
    })
  );
});

describe("site headers", () => {
  const FRAME_POLICY = "frame-ancestors 'none'";

  it.effect.each([
    ["the rendered board", "/", "GET"],
    ["a page the asset binding serves", "/assets/app.js", "GET"],
    ["the signed-in shell", "/account", "GET"],
    ["an OAuth callback", "/api/auth/callback/github?code=x", "GET"],
    ["an RPC call", "/rpc", "POST"],
    ["an MCP call", "/mcp", "POST"],
    ["the Stripe webhook", "/webhooks/stripe", "POST"],
    ["the analytics proxy", "/ingest/batch/", "POST"],
  ] as const)("refuses framing and sniffing on %s", ([, path, method]) =>
    Effect.gen(function* guarded() {
      const { get } = edge();

      const response = yield* get(path, {}, method);

      expect(response.headers.get("content-security-policy")).toBe(
        FRAME_POLICY
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    })
  );

  it.effect("guards a canonical redirect", () =>
    Effect.gen(function* redirected() {
      const response = yield* Effect.promise(
        // @effect-diagnostics-next-line asyncFunction:off -- The edge Worker's fetch is Promise-based.
        async () =>
          await worker.fetch(
            new Request("https://www.gatechange.dev/pricing"),
            edge().bindings,
            edge().lifetime
          )
      );

      expect(response.status).toBe(301);
      expect(response.headers.get("location")).toBe(
        "https://gatechange.dev/pricing"
      );
      expect(response.headers.get("content-security-policy")).toBe(
        FRAME_POLICY
      );
    })
  );

  it.effect("keeps a stricter policy a backend page set for itself", () =>
    Effect.gen(function* strict() {
      const policy = "default-src 'none'; frame-ancestors 'none'";

      const { get } = edge({ "content-security-policy": policy });

      const response = yield* get("/unsubscribe?token=x");

      expect(response.headers.get("content-security-policy")).toBe(policy);
    })
  );

  it.effect("keeps a backend redirect and its cookies intact", () =>
    Effect.gen(function* oauth() {
      const site = edge();

      const redirecting = {
        ...site.bindings,
        BACKEND: {
          // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-returning service binding.
          fetch: async () => {
            const headers = new Headers({
              location: "https://github.com/login/oauth/authorize",
            });

            headers.append("set-cookie", "state=a; Secure");
            headers.append("set-cookie", "nonce=b; Secure");

            return await Promise.resolve(
              new Response(null, { headers, status: 302 })
            );
          },
        },
      };

      const response = yield* Effect.promise(
        // @effect-diagnostics-next-line asyncFunction:off -- The edge Worker's fetch is Promise-based.
        async () =>
          await worker.fetch(
            new Request("https://jobs.example/api/auth/sign-in/social", {
              method: "POST",
            }),
            redirecting,
            site.lifetime
          )
      );

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "https://github.com/login/oauth/authorize"
      );
      expect(response.headers.getSetCookie()).toStrictEqual([
        "state=a; Secure",
        "nonce=b; Secure",
      ]);
    })
  );

  it("gives assets the Worker never touches the same headers", () => {
    expect(ASSET_HEADERS).toContain(
      `/*\n  Content-Security-Policy: ${FRAME_POLICY}\n  X-Content-Type-Options: nosniff\n`
    );
    expect(ASSET_HEADERS).toContain("/assets/*\n  Cache-Control:");
  });
});

describe("edge routing", () => {
  it.effect.each([
    "/rpc",
    "/api/auth/sign-in/magic-link",
    "/api/auth/get-session",
    "/.well-known/oauth-authorization-server/api/auth",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ])("sends %s to the backend and nothing else", (path) =>
    Effect.gen(function* backendRoute() {
      const { get, seen } = edge();

      expect(yield* bodyOf(yield* get(path))).toBe("BACKEND");
      expect(seen).toStrictEqual([{ binding: "BACKEND", path }]);
    })
  );

  it.effect.each(["/account", "/account/confirm?token=abc"])(
    "serves %s from the static shell and forbids shared caching",
    (path) =>
      Effect.gen(function* privateRoute() {
        const { get, seen } = edge();
        const response = yield* get(path);

        expect(yield* bodyOf(response)).toBe("ASSETS");
        expect(seen.map(({ binding }) => binding)).toStrictEqual(["ASSETS"]);
        expect(response.headers.get("cache-control")).toBe(
          PRIVATE_CACHE_CONTROL
        );
      })
  );

  it.effect(
    "forbids shared caching of any response that sets a session cookie",
    () =>
      Effect.gen(function* sessionCookie() {
        const { get } = edge({
          "cache-control": PUBLIC_CACHE_CONTROL,
          "set-cookie":
            "__Secure-better-auth.session_token=t; Secure; HttpOnly",
        });

        const response = yield* get("/api/auth/magic-link/verify");

        expect(response.headers.get("cache-control")).toBe(
          PRIVATE_CACHE_CONTROL
        );
        expect(response.headers.get("set-cookie")).toContain("session_token=t");
      })
  );

  it.effect.each(["/jobs/abc", "/accounting-jobs"])(
    "leaves the public path %s cacheable",
    (path) =>
      Effect.gen(function* publicRoute() {
        const { get } = edge();
        const response = yield* get(path);

        expect(response.headers.get("cache-control")).toBe(
          PUBLIC_CACHE_CONTROL
        );
      })
  );

  it.effect.each(["/rpc", "/api/auth/get-session"])(
    "keeps %s private even when the backend sets no cookie",
    (path) =>
      Effect.gen(function* backendWithoutCookie() {
        const { get } = edge({ "cache-control": PUBLIC_CACHE_CONTROL });
        const response = yield* get(path);

        expect(response.headers.get("cache-control")).toBe(
          PRIVATE_CACHE_CONTROL
        );
      })
  );

  it.effect.each(["/account", "/account/confirm?token=abc"])(
    "sends no referrer from %s",
    (path) =>
      Effect.gen(function* noReferrer() {
        const { get } = edge();
        const response = yield* get(path);

        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      })
  );

  it.effect("leaves referrers alone on public pages", () =>
    Effect.gen(function* publicReferrer() {
      const { get } = edge();
      const response = yield* get("/accounting-jobs");

      expect(response.headers.get("referrer-policy")).toBeNull();
    })
  );

  it("runs the Worker first for every backend and private path", () => {
    expect(workerFirstPaths).toStrictEqual(
      expect.arrayContaining([
        "/rpc/*",
        "/api/auth/*",
        "/account",
        "/account/*",
      ])
    );
  });

  it("runs the Worker first for the MCP endpoint and its discovery document", () => {
    expect(workerFirstPaths).toStrictEqual(
      expect.arrayContaining([
        "/mcp",
        "/.well-known/mcp.json",
        "/.well-known/oauth-authorization-server/*",
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/*",
      ])
    );
  });

  it.effect("forwards MCP calls to the backend and keeps them private", () =>
    Effect.gen(function* mcpForwarded() {
      const { get, limited, seen } = edge({
        "cache-control": PUBLIC_CACHE_CONTROL,
      });

      const response = yield* get(
        "/mcp",
        { "cf-connecting-ip": "203.0.113.7" },
        "POST"
      );

      expect(yield* bodyOf(response)).toBe("BACKEND");
      expect(seen).toStrictEqual([{ binding: "BACKEND", path: "/mcp" }]);
      expect(limited).toStrictEqual([
        { key: "jobs.example|203.0.113.7", limiter: "anonymous" },
      ]);
      expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    })
  );

  it.effect(
    "refuses anonymous MCP calls past the per-address limit with retry guidance",
    () =>
      Effect.gen(function* anonymousLimit() {
        const { get, seen } = edge({}, { anonymous: 2, token: 2 });
        const caller = { "cf-connecting-ip": "203.0.113.7" };

        yield* get("/mcp", caller, "POST");
        yield* get("/mcp", caller, "POST");

        const refused = yield* get("/mcp", caller, "POST");

        const other = yield* get(
          "/mcp",
          { "cf-connecting-ip": "198.51.100.9" },
          "POST"
        );

        expect(refused.status).toBe(429);
        expect(refused.headers.get("retry-after")).toBe("60");
        expect(yield* bodyOf(refused)).toContain("Retry in 60 seconds");
        expect(other.status).toBe(200);
        expect(seen).toHaveLength(3);
      })
  );

  describe("when the limiter binding fails", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.effect.each([
      ["anonymous", {}, ANONYMOUS_MCP_CALLS_PER_MINUTE, "198.51.100.1"],
      [
        "token",
        { authorization: "Bearer t" },
        TOKEN_MCP_CALLS_PER_MINUTE,
        "198.51.100.2",
      ],
    ] as const)(
      "keeps serving %s calls and holds each address to its limit",
      ([, credentials, perMinute, address]) =>
        Effect.gen(function* degraded() {
          vi.spyOn(console, "log").mockImplementation(() => {});
          vi.useFakeTimers({ toFake: ["Date"] });

          const statuses = yield* Effect.forEach(
            Array.from({ length: perMinute + 1 }),
            () =>
              brokenMcpCall(credentials, address).pipe(
                Effect.map(({ status }) => status)
              )
          );

          const refused = yield* brokenMcpCall(credentials, address);
          const neighbour = yield* brokenMcpCall(credentials, `${address}0`);

          vi.advanceTimersByTime(60_000);

          const nextMinute = yield* brokenMcpCall(credentials, address);

          expect(statuses.filter((status) => status === 200)).toHaveLength(
            perMinute
          );
          expect(statuses.at(-1)).toBe(429);
          expect(refused.headers.get("retry-after")).toBe("60");
          expect(neighbour.status).toBe(200);
          expect(nextMinute.status).toBe(200);
        })
    );

    it.effect("still counts anonymous and token calls apart", () =>
      Effect.gen(function* separate() {
        vi.spyOn(console, "log").mockImplementation(() => {});

        const address = { "cf-connecting-ip": "198.51.100.3" };

        yield* Effect.forEach(
          Array.from({ length: ANONYMOUS_MCP_CALLS_PER_MINUTE + 1 }),
          () => servedByBrokenLimiter("/mcp", "POST", address),
          { discard: true }
        );

        const { response } = yield* servedByBrokenLimiter("/mcp", "POST", {
          ...address,
          authorization: "Bearer t",
        });

        expect(response.status).toBe(200);
      })
    );

    it.effect.prop(
      "answers an agent from the backend whatever way the binding fails",
      {
        failure: Schema.Literals(["rejected", "timedOut", "thrown"]),
        octets: Schema.Tuple([Octet, Octet, Octet, Octet]),
        token: Schema.Boolean,
      },
      ({ failure, octets, token }) =>
        Effect.gen(function* anyFailure() {
          vi.spyOn(console, "log").mockImplementation(() => {});

          const site = edge();

          const failing = {
            // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-returning Rate Limiting binding.
            rejected: async () =>
              await Promise.reject(new Error("binding down")),
            thrown: () => {
              throw new TypeError("limit is not a function");
            },
            // @effect-diagnostics-next-line asyncFunction:off -- Fakes the Promise-returning Rate Limiting binding.
            timedOut: async () =>
              await Promise.reject(
                new DOMException("limit timed out", "TimeoutError")
              ),
          }[failure];

          const broken = { limit: failing };

          const headers = new Headers({ "cf-connecting-ip": octets.join(".") });

          if (token) {
            headers.set("authorization", "Bearer t");
          }

          const response = yield* Effect.promise(
            // @effect-diagnostics-next-line asyncFunction:off -- The edge Worker's fetch is Promise-based.
            async () =>
              await worker.fetch(
                new Request("https://jobs.example/mcp", {
                  headers,
                  method: "POST",
                }),
                {
                  ...site.bindings,
                  MCP_ANONYMOUS_LIMIT: broken,
                  MCP_TOKEN_LIMIT: broken,
                },
                site.lifetime
              )
          );

          expect(response.status).toBe(200);
          expect(site.seen).toStrictEqual([
            { binding: "BACKEND", path: "/mcp" },
          ]);
        })
    );
  });

  it.effect("counts one IPv6 subnet as one MCP caller", () =>
    Effect.gen(function* subnet() {
      const { get, limited } = edge();

      for (const address of ["2001:db8:1:2::1", "2001:db8:1:2:ffff::9"]) {
        yield* get("/mcp", { "cf-connecting-ip": address }, "POST");
      }

      expect(new Set(limited.map(({ key }) => key))).toStrictEqual(
        new Set(["jobs.example|2001:db8:1:2"])
      );
    })
  );

  it.effect("counts token-bearing MCP calls on their own limiter", () =>
    Effect.gen(function* tokenLimit() {
      const { get, limited } = edge({}, { anonymous: 0, token: 1 });

      const response = yield* get(
        "/mcp",
        {
          authorization: "Bearer jobs_pat_x",
          "cf-connecting-ip": "203.0.113.7",
        },
        "POST"
      );

      expect(response.status).toBe(200);
      expect(limited.map(({ limiter }) => limiter)).toStrictEqual(["token"]);
    })
  );

  it.effect(
    "serves the MCP discovery document without counting it against the limit",
    () =>
      Effect.gen(function* discovery() {
        const { get, limited, seen } = edge({}, { anonymous: 0, token: 0 });

        expect(yield* bodyOf(yield* get("/.well-known/mcp.json"))).toBe(
          "BACKEND"
        );
        expect(seen).toStrictEqual([
          { binding: "BACKEND", path: "/.well-known/mcp.json" },
        ]);
        expect(limited).toStrictEqual([]);
      })
  );
});
