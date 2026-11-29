// @effect-diagnostics asyncFunction:off -- The module Worker fetch handler, its bindings, and the Cache API are Promise-based.
import { it as effectIt } from "@effect/vitest";
import { toRpcGroup } from "@rat-stack/capability/rpc-group";
import { jobBoardContracts } from "@rat-stack/core/contracts";
import type { JobQueryValue, ListedJobValue } from "@rat-stack/core/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { fromString } from "foldkit/url";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import indexHtml from "../index.html?raw";
import { Flags } from "../src/client/board/model.js";
import { init as startBoard } from "../src/client/board/update.js";
import { jobRouter } from "../src/client/route.js";
import { edgeRouteOf } from "../src/edge-routes.js";
import { addServerCommandOf } from "../src/features/agent-tokens/view.js";
import worker from "../src/worker.js";

const ORIGIN = "https://jobs.example";

const ROLE_PAGE = `${ORIGIN}/roles/director/remote-canada`;

const director: ListedJobValue = {
  arrangement: "Remote",
  company: "Acme",
  daysOpen: 2,
  enrichment: null,
  feed: "greenhouse:acme",
  firstSeenAt: 1_760_000_000_000,
  id: "greenhouse:acme/1",
  lastSeenAt: 1_760_500_000_000,
  location: "Remote, Canada",
  postedAt: 1_760_000_000_000,
  region: "RemoteCanada",
  relevance: 10,
  reposts: 0,
  role: "Director",
  salary: null,
  source: "Greenhouse",
  status: "on_time",
  title: "Director of Engineering",
  url: "https://boards.example/acme/1",
};

const { group } = toRpcGroup(jobBoardContracts);

const unlimited = {
  limit: async () => await Promise.resolve({ success: true }),
};

const publicJobs = vi.fn((query: JobQueryValue) =>
  Effect.succeed({
    generatedAt: 1_760_500_000_000,
    jobs:
      query.search === "absent" || !query.roles.includes(director.role)
        ? []
        : [director],
    total:
      query.search === "absent" || !query.roles.includes(director.role) ? 0 : 1,
  })
);

const statsQueries = vi.fn(() =>
  Effect.succeed({
    activeJobs: 1,
    companies: [{ company: director.company, count: 1, slug: "acme" }],
    feedsFailing: 0,
    feedsTotal: 1,
    generatedAt: 1_760_500_000_000,
    lastRun: null,
    newToday: 0,
    placements: [{ count: 1, region: director.region, role: director.role }],
    regions: [],
    roles: [],
  })
);

const sitemapRows = Array.from({ length: 250 }, (_, index) => ({
  company: director.company,
  firstSeenAt: director.firstSeenAt,
  id: `greenhouse:acme/${index}`,
  region: director.region,
  role: director.role,
}));

const backend = HttpRouter.toWebHandler(
  RpcServer.layerHttp({ group, path: "/rpc", protocol: "http" }).pipe(
    Layer.provide([
      group.toLayer({
        account: () => Effect.die("account is not served here"),
        agentTokens: () => Effect.die("agent tokens are not served here"),
        boardStats: statsQueries,
        companyIntel: () => Effect.die("company intel is not served here"),
        companyJobs: ({ slug }) =>
          Effect.succeed({
            generatedAt: 1_760_500_000_000,
            jobs: slug === "acme" ? [director] : [],
            summary: { longestOpenDays: 2, openRoles: slug === "acme" ? 1 : 0 },
            total: slug === "acme" ? 1 : 0,
          }),
        deleteSearch: () => Effect.die("deleteSearch is not served here"),
        getJob: () => Effect.succeedNone,
        importShortlist: () => Effect.die("the tracker is not served here"),
        issueAgentToken: () => Effect.die("agent tokens are not served here"),
        listJobs: publicJobs,
        membership: () => Effect.die("billing is not served here"),
        noteTrackedJob: () => Effect.die("the tracker is not served here"),
        openBillingPortal: () => Effect.die("billing is not served here"),
        proPlans: () => Effect.die("billing is not served here"),
        revokeAgentToken: () => Effect.die("agent tokens are not served here"),
        saveSearch: () => Effect.die("saveSearch is not served here"),
        savedSearches: () => Effect.die("savedSearches is not served here"),
        setInstantAlerts: () => Effect.die("billing is not served here"),
        signInOptions: () => Effect.succeed({ socialProviders: [] }),
        sitemapJobs: () => Effect.succeed(sitemapRows),
        startCheckout: () => Effect.die("billing is not served here"),
        trackJob: () => Effect.die("the tracker is not served here"),
        trackedJobs: () => Effect.die("the tracker is not served here"),
        untrackJob: () => Effect.die("the tracker is not served here"),
      }),
      RpcSerialization.layerJson,
    ])
  ),
  { disableLogger: true }
);

interface EdgeOptions {
  readonly backendStatus?: number;
  readonly indexing?: string;
  readonly publicReads?: number;
}

const edge = (shell: string, options: EdgeOptions = {}) => {
  const calls = { assets: 0, backend: 0 };
  const reads = { counted: 0 };
  const publicReads = options.publicReads ?? Number.POSITIVE_INFINITY;
  const backendCredentials: boolean[] = [];
  const forwarded: string[] = [];
  const pending: Promise<unknown>[] = [];
  const backendStatus = options.backendStatus ?? 200;

  const bindings = {
    ASSETS: {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.assets += 1;
        const { pathname } = new URL(new Request(input, init).url);

        if (pathname === "/assets/index-live.js") {
          return new Response("export {};", {
            headers: { "cache-control": "public, max-age=0, must-revalidate" },
          });
        }

        return await Promise.resolve(
          pathname === "/"
            ? new Response(shell)
            : new Response("missing", { status: 404 })
        );
      },
    },
    BACKEND: {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.backend += 1;
        const request = new Request(input, init);

        forwarded.push(`${request.method} ${request.url}`);
        backendCredentials.push(
          request.headers.has("cookie") || request.headers.has("authorization")
        );

        return backendStatus === 200
          ? await backend.handler(request)
          : new Response("down", { status: backendStatus });
      },
    },
    MCP_ANONYMOUS_LIMIT: unlimited,
    MCP_TOKEN_LIMIT: unlimited,
    PUBLIC_READ_LIMIT: {
      limit: async () => {
        reads.counted += 1;

        return await Promise.resolve({ success: reads.counted <= publicReads });
      },
    },
    SESSION_READ_LIMIT: unlimited,
    SITE_INDEXING: options.indexing ?? "index",
  };

  const lifetime = {
    waitUntil: (work: Promise<unknown>) => {
      pending.push(work);
    },
  };

  const send = async (request: Request) =>
    await worker.fetch(request, bindings, lifetime);

  const get = async (url: string, headers: Record<string, string> = {}) => {
    const response = await send(new Request(url, { headers }));

    const html = await response.text();

    await Promise.all(pending);

    return { headers: response.headers, html, status: response.status };
  };

  return { backendCredentials, calls, forwarded, get, reads, send };
};

const stored = new Map<string, Response>();

const pageCache = {
  match: async (key: Request) =>
    await Promise.resolve(stored.get(key.url)?.clone()),
  put: async (key: Request, response: Response) => {
    stored.set(key.url, await Promise.resolve(response));
  },
};

const storedPages = () =>
  [...stored.keys()].filter((key) => !key.includes("/board-stats"));

const searchOf = (key: string) => {
  const url = new URL(key);

  url.searchParams.delete("shell");

  return url.search;
};

const SHARED_CACHE_CONTROL = "public, max-age=0, s-maxage=600";

beforeEach(() => {
  publicJobs.mockClear();
  statsQueries.mockClear();
  vi.stubGlobal("caches", {
    open: async () => await Promise.resolve(pageCache),
  });
});

describe("public landing pages", () => {
  it.each([
    ["/about", "About this board"],
    ["/privacy", "Privacy"],
    ["/terms", "Using this board"],
    ["/contact", "Contact and support"],
  ])(
    "serves public information at %s without backend data",
    async (path, title) => {
      const site = edge(indexHtml, { backendStatus: 503 });
      const page = await site.get(`${ORIGIN}${path}`);

      expect(page.status).toBe(200);
      expect(page.html).toContain(`<title>${title} · Gate Change</title>`);
      expect(page.html).toContain(
        `<link rel="canonical" href="${ORIGIN}${path}"`
      );
      expect(page.html).toContain("data-foldkit-app");
      expect(site.calls.backend).toBe(0);
    }
  );

  it("serves useful homepage roles, links and metadata before JavaScript", async () => {
    const site = edge(indexHtml);
    const page = await site.get(`${ORIGIN}/`);

    expect(page.status).toBe(200);
    expect(page.html).toContain("data-foldkit-app");
    expect(page.html).toContain("Director of Engineering");
    expect(page.html).toContain(`href="${jobRouter({ id: director.id })}"`);
    expect(page.html).toContain(`href="${director.url}"`);
    expect(page.html).toContain(`<link rel="canonical" href="${ORIGIN}/"`);
    expect(page.html).toContain('property="og:description"');
    expect(page.html).not.toContain('<meta name="robots" content="noindex"');
    expect(page.headers.has("x-robots-tag")).toBe(false);
    expect(page.html).toContain(`href="${ROLE_PAGE.replace(ORIGIN, "")}"`);
    expect(page.html).toContain('href="/companies/acme"');
    expect(publicJobs.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ limit: 15, offset: 0, search: "" })
    );
    expect(site.calls.backend).toBe(2);
  });

  it("renders public pricing without requesting account, membership or any backend data", async () => {
    const site = edge(indexHtml, { backendStatus: 503 });
    const page = await site.get(`${ORIGIN}/pricing`);

    expect(page.status).toBe(200);
    expect(page.html).toContain("Pro for engineering leaders");
    expect(page.html).toContain(
      "Every listing, with links to apply at the source"
    );
    expect(page.html).not.toContain("Pro is not on sale");
    expect(page.html).toContain(
      `<link rel="canonical" href="${ORIGIN}/pricing"`
    );
    expect(page.html).toContain('property="og:description"');
    expect(site.calls.backend).toBe(0);
  });

  it("retains URL filters in their own cache entry, apart from the root", async () => {
    const site = edge(indexHtml);
    const plain = await site.get(`${ORIGIN}/`);
    const filtered = await site.get(`${ORIGIN}/?q=absent&role=director&age=30`);
    const plainAgain = await site.get(`${ORIGIN}/`);

    expect(filtered.html).toContain("No roles match");
    expect(filtered.html).not.toContain("Director of Engineering");
    expect(filtered.html).toContain('value="absent"');
    expect(filtered.html).toContain('<meta name="robots" content="noindex"');
    expect(filtered.headers.get("x-robots-tag")).toBe("noindex");
    expect(filtered.headers.get("cache-control")).toBe(SHARED_CACHE_CONTROL);
    expect(plainAgain.html).toBe(plain.html);
    expect(publicJobs.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        maxAgeDays: 30,
        roles: ["Director"],
        search: "absent",
      })
    );
    expect(storedPages().map(searchOf)).toStrictEqual([
      "",
      "?age=30&q=absent&role=director",
    ]);
    expect(site.calls.backend).toBe(3);
  });

  it.each(["?shell=0", "?role="])(
    "keeps query variant %s noindex and out of the root cache",
    async (query) => {
      const site = edge(indexHtml);
      const variant = await site.get(`${ORIGIN}/${query}`);
      const plain = await site.get(`${ORIGIN}/`);

      expect(variant.headers.get("x-robots-tag")).toBe("noindex");
      expect(variant.html).toContain('<meta name="robots" content="noindex"');
      expect(plain.headers.has("x-robots-tag")).toBe(false);
      expect(plain.html).not.toContain('<meta name="robots" content="noindex"');
      expect(storedPages().filter((key) => searchOf(key) === "")).toHaveLength(
        1
      );
    }
  );

  it.each([
    { cookie: "session=private-member" },
    { authorization: "Bearer private-member" },
  ])(
    "preloads only public anonymous data for credentials %o",
    async (credentials) => {
      const site = edge(indexHtml);
      const page = await site.get(`${ORIGIN}/`, credentials);

      expect(page.html).toContain("Director of Engineering");
      expect(page.html).not.toContain("private-member");
      expect(page.html).not.toContain("You have Pro");
      expect(page.headers.get("cache-control")).toBe("private, no-store");
      expect(site.backendCredentials).toStrictEqual([false, false]);
      expect(storedPages()).toHaveLength(0);
    }
  );
});

afterEach(() => {
  stored.clear();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await backend.dispose();
});

describe("moved hosts", () => {
  it.each([
    [
      "https://jobs.rowlandekemezie.com/jobs/greenhouse%3Aacme%2F1?q=staff&utm_source=x",
      "https://gatechange.dev/jobs/greenhouse%3Aacme%2F1?q=staff&utm_source=x",
    ],
    [
      "https://jobs.rowlandekemezie.com/api/auth/magic-link/verify?token=abc",
      "https://gatechange.dev/api/auth/magic-link/verify?token=abc",
    ],
    ["https://www.gatechange.dev/", "https://gatechange.dev/"],
  ])(
    "answers %s with a permanent 301 to %s before touching the site",
    async (from, to) => {
      const site = edge(indexHtml);

      const responses = await Promise.all(
        ["GET", "HEAD"].map(
          async (method) => await site.send(new Request(from, { method }))
        )
      );

      for (const response of responses) {
        expect(response.status).toBe(301);
        expect(response.headers.get("location")).toBe(to);
        expect(response.headers.get("cache-control")).toBe(
          "public, max-age=86400"
        );
        expect(response.headers.has("set-cookie")).toBe(false);
      }

      expect(site.calls).toStrictEqual({ assets: 0, backend: 0 });
      expect(stored.size).toBe(0);
    }
  );

  it("keeps the method and body of a moved MCP call with a 308", async () => {
    const site = edge(indexHtml);

    const response = await site.send(
      new Request("https://jobs.rowlandekemezie.com/mcp?x=1", {
        body: "{}",
        method: "POST",
      })
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://gatechange.dev/mcp?x=1"
    );
    expect(site.calls.backend).toBe(0);
  });

  it.each([
    "https://jobs.rowlandekemezie.com//evil.com/x?a=1",
    "https://jobs.rowlandekemezie.com/\\evil.com",
    "https://jobs.rowlandekemezie.com/%2F%2Fevil.com",
    "https://jobs.rowlandekemezie.com///evil.com",
    "https://jobs.rowlandekemezie.com/\\\\evil.com",
  ])("keeps the redirect for %s on gatechange.dev", async (from) => {
    const response = await edge(indexHtml).send(new Request(from));

    expect(response.status).toBe(301);
    expect(new URL(response.headers.get("location") ?? "", from).origin).toBe(
      "https://gatechange.dev"
    );
  });

  it.each([
    new Request("https://jobs.rowlandekemezie.com/unsubscribe?token=t"),
    new Request("https://jobs.rowlandekemezie.com/unsubscribe?token=t", {
      body: "List-Unsubscribe=One-Click",
      method: "POST",
    }),
    new Request("https://jobs.rowlandekemezie.com/webhooks/stripe", {
      body: "{}",
      method: "POST",
    }),
  ])(
    "answers $method $url on the old host without a redirect",
    async (request) => {
      const site = edge(indexHtml);

      const response = await site.send(request);

      expect(response.headers.has("location")).toBe(false);
      expect(site.forwarded).toStrictEqual([
        `${request.method} ${request.url}`,
      ]);
    }
  );

  const OLD_PREVIEW = "https://jobs-preview.rowland-ekemezie.workers.dev";

  it.each([
    [`${OLD_PREVIEW}/`, "https://uat.gatechange.dev/"],
    [
      `${OLD_PREVIEW}/jobs/greenhouse%3Aacme%2F1?q=staff`,
      "https://uat.gatechange.dev/jobs/greenhouse%3Aacme%2F1?q=staff",
    ],
    [
      `${OLD_PREVIEW}/api/auth/magic-link/verify?token=abc`,
      "https://uat.gatechange.dev/api/auth/magic-link/verify?token=abc",
    ],
    [`${OLD_PREVIEW}/robots.txt`, "https://uat.gatechange.dev/robots.txt"],
  ])(
    "answers the old preview URL %s with a 301 to %s before touching the site",
    async (from, to) => {
      const site = edge(indexHtml, { indexing: "noindex" });

      const response = await site.send(new Request(from));

      expect(response.status).toBe(301);
      expect(response.headers.get("location")).toBe(to);
      expect(site.calls).toStrictEqual({ assets: 0, backend: 0 });
    }
  );

  it("keeps the method and body of an old preview POST with a 308", async () => {
    const site = edge(indexHtml, { indexing: "noindex" });

    const response = await site.send(
      new Request(`${OLD_PREVIEW}/api/auth/sign-in/magic-link`, {
        body: "{}",
        method: "POST",
      })
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://uat.gatechange.dev/api/auth/sign-in/magic-link"
    );
    expect(site.calls.backend).toBe(0);
  });

  it.each([
    new Request(`${OLD_PREVIEW}/unsubscribe?token=t`),
    new Request(`${OLD_PREVIEW}/unsubscribe?token=t`, {
      body: "List-Unsubscribe=One-Click",
      method: "POST",
    }),
    new Request(`${OLD_PREVIEW}/webhooks/stripe`, {
      body: "{}",
      method: "POST",
    }),
  ])(
    "answers $method $url on the old preview URL without a redirect",
    async (request) => {
      const site = edge(indexHtml, { indexing: "noindex" });

      const response = await site.send(request);

      expect(response.headers.has("location")).toBe(false);
      expect(site.forwarded).toStrictEqual([
        `${request.method} ${request.url}`,
      ]);
    }
  );

  it("serves a native PR preview on its own workers.dev host", async () => {
    const page = await edge(indexHtml, { indexing: "noindex" }).get(
      "https://pr-17-jobs-preview.rowland-ekemezie.workers.dev/pricing"
    );

    expect(page.status).toBe(200);
    expect(page.html).toContain(
      '<link rel="canonical" href="https://pr-17-jobs-preview.rowland-ekemezie.workers.dev/pricing"'
    );
  });

  it("serves gatechange.dev itself", async () => {
    const page = await edge(indexHtml).get("https://gatechange.dev/pricing");

    expect(page.status).toBe(200);
    expect(page.html).toContain(
      '<link rel="canonical" href="https://gatechange.dev/pricing"'
    );
  });
});

describe("tracking parameters", () => {
  it.each([
    "?ref=producthunt",
    "?utm_source=producthunt&utm_medium=launch",
    "?fbclid=a&gclid=b&mc_cid=c&mc_eid=d",
  ])("serves the root page %s from the shared cache", async (query) => {
    const site = edge(indexHtml);
    const plain = await site.get(`${ORIGIN}/`);
    const tagged = await site.get(`${ORIGIN}/${query}`);

    expect(tagged.status).toBe(200);
    expect(tagged.html).toBe(plain.html);
    expect(tagged.html).toContain(`<link rel="canonical" href="${ORIGIN}/"`);
    expect(tagged.headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=600"
    );
    expect(tagged.headers.has("x-robots-tag")).toBe(false);
    expect(site.calls.backend).toBe(2);
    expect(storedPages()).toHaveLength(1);
  });

  it("caches real filters under their own key, noindex, next to a tracking parameter", async () => {
    const site = edge(indexHtml);
    const page = await site.get(`${ORIGIN}/?ref=producthunt&q=absent`);

    expect(page.html).toContain('value="absent"');
    expect(page.headers.get("cache-control")).toBe(SHARED_CACHE_CONTROL);
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
    expect(storedPages().map(searchOf)).toStrictEqual(["?q=absent"]);
  });
});

const FLAGS_PAYLOAD =
  /<script type="application\/json" data-foldkit-flags="[^"]*">(?<flags>.*?)<\/script>/su;

const flagsOf = (html: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Flags))(
    FLAGS_PAYLOAD.exec(html)?.groups?.flags
  );

describe("double-slash paths", () => {
  it.each([
    "//evil.example/x",
    "//evil.example/about",
    String.raw`/\evil.example/x`,
  ])("keeps %s on the site origin", async (path) => {
    const address = `${ORIGIN}${path}`;
    const page = await edge(indexHtml).get(address);

    const started = startBoard(
      flagsOf(page.html),
      Option.getOrThrow(fromString(address))
    );

    expect(page.status).toBe(404);
    expect(page.headers.get("cache-control")).toBe("private, no-store");
    expect(flagsOf(page.html).origin).toBe(ORIGIN);
    expect(page.html).toContain(
      `<meta property="og:image" content="${ORIGIN}/og.png" />`
    );
    expect(page.html).toContain(
      `<meta name="twitter:image" content="${ORIGIN}/og.png" />`
    );
    expect(page.html).not.toContain('rel="canonical"');
    expect(page.html).not.toContain("og:url");
    expect(page.html).not.toContain("https://evil.example");
    expect(addServerCommandOf(started.model.origin)).toContain(`${ORIGIN}/mcp`);
    expect(storedPages()).toHaveLength(0);
  });
});

describe("unknown paths", () => {
  it.each(["/nope", "/jobs"])(
    "answers %s with an uncached, noindex 404 page that needs no backend",
    async (path) => {
      const site = edge(indexHtml, { backendStatus: 503 });
      const page = await site.get(`${ORIGIN}${path}`);

      expect(page.status).toBe(404);
      expect(page.html).toContain(
        "<title>Page not found · Gate Change</title>"
      );
      expect(page.html).toContain('<meta name="robots" content="noindex"');
      expect(page.headers.get("x-robots-tag")).toBe("noindex");
      expect(page.headers.get("cache-control")).toBe("private, no-store");
      expect(site.calls.backend).toBe(0);
      expect(storedPages()).toHaveLength(0);
    }
  );

  it("serves a hashed asset immutable for a year", async () => {
    const page = await edge(indexHtml).get(`${ORIGIN}/assets/index-live.js`);

    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    );
  });

  it("answers a missing hashed asset with a plain 404, never the HTML shell", async () => {
    const page = await edge(indexHtml).get(`${ORIGIN}/assets/index-gone.js`);

    expect(page.status).toBe(404);
    expect(page.html).not.toContain("<html");
  });

  it.each(["/shortlist", "/account", "/account/confirm?token=abc"])(
    "serves the client-only route %s from the shell with noindex",
    async (path) => {
      const page = await edge(indexHtml).get(`${ORIGIN}${path}`);

      expect(page.status).toBe(200);
      expect(page.html).toBe(indexHtml);
      expect(page.headers.get("x-robots-tag")).toBe("noindex");
    }
  );
});

describe("company pages", () => {
  it("serve the free intel summary and leave each role's days open and reposts out of the HTML", async () => {
    const page = await edge(indexHtml).get(`${ORIGIN}/companies/acme`);

    expect(page.status).toBe(200);
    expect(page.html).toContain("Director of Engineering");
    expect(page.html).toContain("1 open leadership role, listed for 2 days.");
    expect(page.html).not.toContain("daysOpen");
    expect(page.html).not.toContain("reposts");
  });
});

describe("rendered page cache", () => {
  it("serves a repeat request from the cache without the backend", async () => {
    const site = edge(indexHtml);

    const first = await site.get(ROLE_PAGE);
    const second = await site.get(ROLE_PAGE);

    expect(first.status).toBe(200);
    expect(first.html).toContain("Director of Engineering");
    expect(first.headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=600"
    );
    expect(second.html).toBe(first.html);
    expect(site.calls.backend).toBe(1);
  });

  it("renders again when a deploy changes the shell", async () => {
    await edge(indexHtml).get(ROLE_PAGE);

    const redeployed = edge(indexHtml.replace("</head>", "<meta />\n</head>"));
    const page = await redeployed.get(ROLE_PAGE);

    expect(page.html).toContain("Director of Engineering");
    expect(redeployed.calls.backend).toBe(1);
  });

  it("caches nothing when the render falls back to the SPA shell", async () => {
    const page = await edge(indexHtml, { backendStatus: 503 }).get(ROLE_PAGE);

    expect(page.html).toBe(indexHtml);
    expect(storedPages()).toHaveLength(0);
  });

  it("keys a page on its route, so query strings share one render", async () => {
    const site = edge(indexHtml);

    const plain = await site.get(ROLE_PAGE);
    const tagged = await site.get(`${ROLE_PAGE}?utm_source=feed`);
    const busted = await site.get(`${ROLE_PAGE}?x=%E2%9C%93&shell=0`);

    expect(tagged.html).toBe(plain.html);
    expect(busted.html).toBe(plain.html);
    expect(site.calls.backend).toBe(1);
    expect(storedPages()).toHaveLength(1);
  });

  it.each([
    `${ORIGIN}/roles/director/remote%2Dcanada`,
    `${ORIGIN}/roles/%64irector/remote-canada`,
  ])(
    "answers the percent-encoded variant %s with an uncached 404",
    async (variant) => {
      const site = edge(indexHtml);

      await site.get(ROLE_PAGE);
      const page = await site.get(variant);

      expect(page.status).toBe(404);
      expect(storedPages()).toHaveLength(1);
    }
  );

  it("serves the trailing-slash variant from the canonical entry", async () => {
    const site = edge(indexHtml);

    const plain = await site.get(ROLE_PAGE);
    const slashed = await site.get(`${ROLE_PAGE}/`);

    expect(slashed.html).toBe(plain.html);
    expect(site.calls.backend).toBe(1);
    expect(storedPages()).toHaveLength(1);
  });
});

describe("not-found pages", () => {
  it.each([
    ["a pruned job", `${ORIGIN}${jobRouter({ id: "greenhouse:gone/1" })}`],
    ["a company with no open roles", `${ORIGIN}/companies/nobody-here`],
    ["a malformed job path", `${ORIGIN}/jobs/not!an!id`],
  ])("answers %s with an uncached 404", async (_case, url) => {
    const site = edge(indexHtml);

    const first = await site.get(url);
    const second = await site.get(url);

    expect(first.status).toBe(404);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(second.status).toBe(404);
    expect(storedPages()).toHaveLength(0);
  });

  it("asks the backend again for a job that was missing", async () => {
    const site = edge(indexHtml);
    const missing = `${ORIGIN}${jobRouter({ id: "greenhouse:gone/1" })}`;

    await site.get(missing);
    await site.get(missing);

    expect(site.calls.backend).toBe(2);
  });
});

describe("filtered board cache", () => {
  it("serves equivalent filter URLs from one canonical entry", async () => {
    const site = edge(indexHtml);

    const first = await site.get(
      `${ORIGIN}/?role=director,vice-president&age=30`
    );

    const reordered = await site.get(
      `${ORIGIN}/?age=30&role=vice-president,director`
    );

    const repeated = await site.get(
      `${ORIGIN}/?role=director,director,vice-president&age=30&utm_source=mail`
    );

    expect(reordered.html).toBe(first.html);
    expect(repeated.html).toBe(first.html);
    expect(publicJobs).toHaveBeenCalledOnce();
    expect(first.html).toContain(
      `<link rel="canonical" href="${ORIGIN}/?age=30&amp;role=vice-president%2Cdirector"`
    );
    expect(storedPages().map(searchOf)).toStrictEqual([
      "?age=30&role=vice-president%2Cdirector",
    ]);
  });

  it("answers a repeat without the backend or the read limit", async () => {
    const site = edge(indexHtml, { publicReads: 1 });

    const first = await site.get(`${ORIGIN}/?role=director`);
    const second = await site.get(`${ORIGIN}/?role=director`);

    expect(second.status).toBe(200);
    expect(second.html).toBe(first.html);
    expect(second.headers.get("cache-control")).toBe(SHARED_CACHE_CONTROL);
    expect(second.headers.get("x-robots-tag")).toBe("noindex");
    expect(site.reads.counted).toBe(1);
    expect(publicJobs).toHaveBeenCalledOnce();
  });

  it("counts a miss against the read limit and caches no refusal", async () => {
    const site = edge(indexHtml, { publicReads: 0 });

    const refused = await site.get(`${ORIGIN}/?role=director`);

    expect(refused.status).toBe(429);
    expect(refused.headers.get("cache-control")).toBe("private, no-store");
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(site.reads.counted).toBe(1);
    expect(publicJobs).not.toHaveBeenCalled();
    expect(storedPages()).toHaveLength(0);
  });

  it.each([
    "/?role=director&sort=oldest",
    "/?role=director,chief",
    "/?role=director&role=vice-president",
    "/?role=director&page=2",
    "/?role=director&shell=0",
    `/?q=${"a".repeat(81)}`,
    "/?age=7",
  ])("renders %s fresh every time and stores nothing", async (path) => {
    const site = edge(indexHtml);

    const first = await site.get(`${ORIGIN}${path}`);
    await site.get(`${ORIGIN}${path}`);

    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(first.headers.get("x-robots-tag")).toBe("noindex");
    expect(storedPages()).toHaveLength(0);
    expect(site.reads.counted).toBe(2);
  });

  it.each([{ cookie: "session=abc" }, { authorization: "Bearer abc" }])(
    "never stores a filtered page for %o and marks a hit private",
    async (credentials) => {
      const site = edge(indexHtml);

      const personalMiss = await site.get(
        `${ORIGIN}/?role=director`,
        credentials
      );

      expect(personalMiss.headers.get("cache-control")).toBe(
        "private, no-store"
      );
      expect(storedPages()).toHaveLength(0);

      const shared = await site.get(`${ORIGIN}/?role=director`);

      const personalHit = await site.get(
        `${ORIGIN}/?role=director`,
        credentials
      );

      expect(personalHit.html).toBe(shared.html);
      expect(personalHit.headers.get("cache-control")).toBe(
        "private, no-store"
      );
      expect(site.backendCredentials.every((sent) => !sent)).toBe(true);
    }
  );

  it.each([
    ["/?role=director", "/?role=vice-president"],
    ["/?q=absent", "/?q=Absent"],
    ["/?role=", "/"],
    ["/?age=30", "/?age=30&sort=newest"],
    ["/?pay=200000", "/?pay=200000&currency=cad"],
  ])("keeps %s and %s in separate entries", async (left, right) => {
    const site = edge(indexHtml);

    const first = await site.get(`${ORIGIN}${left}`);
    const second = await site.get(`${ORIGIN}${right}`);

    expect(second.html).not.toBe(first.html);
    expect(storedPages()).toHaveLength(2);
  });
});

describe("per-viewer requests", () => {
  it.each([{ cookie: "session=abc" }, { authorization: "Bearer abc" }])(
    "never stores a page rendered for a request with %o",
    async (credentials) => {
      const page = await edge(indexHtml).get(ROLE_PAGE, credentials);

      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("private, no-store");
      expect(storedPages()).toHaveLength(0);
    }
  );

  it("marks a cached page private when the request carries a cookie", async () => {
    const site = edge(indexHtml);

    const shared = await site.get(ROLE_PAGE);
    const personal = await site.get(ROLE_PAGE, { cookie: "session=abc" });

    expect(personal.html).toBe(shared.html);
    expect(personal.headers.get("cache-control")).toBe("private, no-store");
    expect(site.calls.backend).toBe(1);
  });

  it.each([`${ORIGIN}/account/confirm?token=secret`, `${ORIGIN}/shortlist`])(
    "passes %s to the assets without rendering or caching",
    async (url) => {
      const site = edge(indexHtml);

      const page = await site.get(url);

      expect(page.html).toBe(indexHtml);
      expect(site.calls.backend).toBe(0);
      expect(storedPages()).toHaveLength(0);
    }
  );
});

describe("sitemap", () => {
  it("serves a closed preview with an empty sitemap and no catalog query", async () => {
    const site = edge(indexHtml, { indexing: "noindex" });
    const page = await site.get(`${ORIGIN}/sitemap.xml`);

    expect(page.status).toBe(200);
    expect(page.html).toContain("<urlset");
    expect(page.html).not.toContain("<loc>");
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
    expect(site.calls.backend).toBe(0);
    expect(storedPages()).toHaveLength(0);
  });
  it("serves repeat sitemap requests from the cache", async () => {
    const site = edge(indexHtml);

    const first = await site.get(`${ORIGIN}/sitemap.xml`);
    const second = await site.get(`${ORIGIN}/sitemap.xml?refresh=1`);

    expect(first.status).toBe(200);
    expect(first.html).toContain("<urlset");
    expect(second.html).toBe(first.html);
    expect(site.calls.backend).toBe(1);
  });

  it("fills the cache from a request that carries a cookie", async () => {
    const site = edge(indexHtml);
    const cookie = { cookie: "a=1" };

    const first = await site.get(`${ORIGIN}/sitemap.xml`, cookie);
    const second = await site.get(`${ORIGIN}/sitemap.xml`, cookie);

    expect(first.status).toBe(200);
    expect(second.html).toBe(first.html);
    expect(site.calls.backend).toBe(1);
    expect(site.backendCredentials).toStrictEqual([false]);
    expect(storedPages()).toHaveLength(1);
  });

  it("caches nothing when the backend is down", async () => {
    const page = await edge(indexHtml, { backendStatus: 503 }).get(
      `${ORIGIN}/sitemap.xml`
    );

    expect(page.status).toBe(503);
    expect(storedPages()).toHaveLength(0);
  });
});

describe("sitemap reads", () => {
  it("lists every role from one backend call", async () => {
    const site = edge(indexHtml);

    const { html } = await site.get(`${ORIGIN}/sitemap.xml`);

    expect(site.calls.backend).toBe(1);
    expect(html.match(/\/companies\//gu)).toHaveLength(1);
    expect(html).toContain("/roles/");
    expect(html).not.toContain("/jobs/");
    expect(publicJobs).not.toHaveBeenCalled();
  });
});

describe("board stats", () => {
  it("costs one query across a burst of filtered pages and signed-in viewers", async () => {
    const site = edge(indexHtml);

    await site.get(`${ORIGIN}/?role=director`);
    await site.get(`${ORIGIN}/?role=vice-president`);

    const signedIn = await site.get(`${ORIGIN}/?role=director`, {
      cookie: "session=abc",
    });

    expect(statsQueries).toHaveBeenCalledOnce();
    expect(signedIn.html).toContain("1 live roles");
  });

  it("keeps its cache entry out of reach of a page URL", async () => {
    const site = edge(indexHtml);

    await site.get(`${ORIGIN}/?role=director`);

    const page = await site.get(`${ORIGIN}/board-stats`);

    expect(page.status).toBe(404);
    expect(page.headers.get("x-robots-tag")).toContain("noindex");
  });

  effectIt.effect.prop(
    "stores every internal entry under a path no page request reaches",
    {
      visits: Schema.NonEmptyArray(
        Schema.Literals([
          "/",
          "/?role=director",
          "/?role=vice-president",
          "/pricing",
          "/about",
          "/board-stats",
          "/companies/acme-robotics",
        ])
      ).check(Schema.isMaxLength(3)),
    },
    ({ visits }) =>
      Effect.promise(async () => {
        stored.clear();
        const site = edge(indexHtml);

        await Promise.all(
          ["/?role=director", ...visits].map(
            async (path) => await site.get(`${ORIGIN}${path}`)
          )
        );

        const internal = [...stored].flatMap(([key, response]) =>
          (response.headers.get("content-type") ?? "").includes("html")
            ? []
            : [new URL(key).pathname]
        );

        expect(internal.length).toBeGreaterThan(0);
        expect(
          internal.filter((path) => edgeRouteOf(path) === "public")
        ).toStrictEqual([]);
      }),
    { arbitrary: { runs: 25 } }
  );

  it("caches nothing when the backend is down", async () => {
    await edge(indexHtml, { backendStatus: 503 }).get(
      `${ORIGIN}/?role=director`
    );

    expect(stored.size).toBe(0);
  });
});

describe("robots", () => {
  it("serves prod the same robots.txt as before, with no noindex header", async () => {
    const robots = await edge(indexHtml, { indexing: "index" }).get(
      `${ORIGIN}/robots.txt`
    );

    expect(robots.html).toBe(
      "User-agent: *\nAllow: /\nSitemap: https://jobs.example/sitemap.xml\n"
    );
    expect(robots.headers.has("x-robots-tag")).toBe(false);
  });

  it.each([
    `${ORIGIN}/robots.txt`,
    `${ORIGIN}/sitemap.xml`,
    `${ORIGIN}/assets/application.js`,
    `${ORIGIN}/favicon.svg`,
    ROLE_PAGE,
    `${ORIGIN}/`,
  ])("keeps crawlers off %s on a non-prod stage", async (url) => {
    const page = await edge(indexHtml, { indexing: "noindex" }).get(url);

    expect(page.headers.get("x-robots-tag")).toBe("noindex");
  });

  const UAT = "https://uat.gatechange.dev";

  it.each([
    `${UAT}/`,
    `${UAT}/pricing`,
    `${UAT}/roles/director/remote-canada`,
    `${UAT}/robots.txt`,
    `${UAT}/sitemap.xml`,
    `${UAT}/assets/application.js`,
    `${UAT}/favicon.svg`,
  ])("keeps crawlers off %s, on a cache miss and a hit", async (url) => {
    const site = edge(indexHtml, { indexing: "noindex" });

    const first = await site.get(url);
    const second = await site.get(url);

    expect(first.headers.has("location")).toBe(false);
    expect(first.headers.get("x-robots-tag")).toBe("noindex");
    expect(second.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("closes robots.txt and empties the sitemap on the UAT host", async () => {
    const site = edge(indexHtml, { indexing: "noindex" });

    const robots = await site.get(`${UAT}/robots.txt`);
    const sitemap = await site.get(`${UAT}/sitemap.xml`);

    expect(robots.html).toBe("User-agent: *\nDisallow: /\n");
    expect(sitemap.html).toContain("<urlset");
    expect(sitemap.html).not.toContain("<loc>");
    expect(site.calls.backend).toBe(0);
  });

  it("disallows everything on a non-prod stage", async () => {
    const robots = await edge(indexHtml, { indexing: "noindex" }).get(
      `${ORIGIN}/robots.txt`
    );

    expect(robots.html).toBe("User-agent: *\nDisallow: /\n");
  });
});
