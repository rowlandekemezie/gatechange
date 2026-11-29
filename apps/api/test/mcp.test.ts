import { describe, expect, it } from "@effect/vitest";
import {
  Account,
  agentCapabilities,
  AgentTokenStore,
  AlertStore,
  BillingStore,
  freeAgentCapabilities,
  jobBoardContracts,
  JobStore,
  OAuthAccessTokens,
  proAgentCapabilities,
  PostingFeeds,
  SavedSearchId,
  secretHashOf,
  TrackerStore,
  UNAUTHORIZED_MESSAGE,
  Viewer,
} from "@rat-stack/core";
import type {
  AccountStore,
  AccountValue,
  JobValue,
  SourceNameValue,
  SubscriptionRecordValue,
} from "@rat-stack/core";
import { Array, Effect, Layer, Option, Schema } from "effect";
import { HttpEffect, HttpRouter, HttpServerResponse } from "effect/http";

import {
  mcpAppLayer,
  serveMcp,
  serveMcpDiscovery,
  serveProtectedResourceMetadata,
} from "../src/mcp.js";
import { handleRoutes } from "../src/route.js";
import { migratedDatabase, storeOn } from "./sqlite-job-store.js";

const ORIGIN = "https://jobs.example";

const NOW = 1_760_000_000_000;

const PROTOCOL = "2026-07-28";

const PRO_SECRET = "jobs_pat_pro";

const OTHER_PRO_SECRET = "jobs_pat_other_pro";

const FREE_SECRET = "jobs_pat_free";

const OAUTH_PRO = "jobs_oat_pro";

const OAUTH_FREE = "jobs_oat_free";

const accountOf = (id: string): AccountValue =>
  Schema.decodeSync(Account)({ email: `${id}@example.com`, id, name: id });

const pro = accountOf("user_pro");

const otherPro = accountOf("user_other_pro");

const free = accountOf("user_free");

const activeSubscription = (
  account: AccountValue["id"]
): SubscriptionRecordValue => ({
  account,
  cancelAtPeriodEnd: false,
  periodEnd: Number.MAX_SAFE_INTEGER,
  plan: "Monthly",
  status: "active",
  subscriptionId: `sub_${account}`,
  version: { created: 1, eventId: "evt_1", rank: 0 },
});

const unserved = (name: string) => () =>
  Effect.die(`${name} is not served here`);

const job = (source: SourceNameValue, id: string): JobValue => ({
  arrangement: "Remote",
  company: `${source} Co`,
  feed: `${source}:all`,
  firstSeenAt: NOW,
  id,
  lastSeenAt: NOW,
  location: "Remote - Canada",
  postedAt: NOW,
  region: "RemoteCanada",
  relevance: 50,
  role: "Director",
  salary: null,
  source,
  title: "Director of Engineering",
  url: `https://jobs.example.org/${id}`,
});

const placed = (
  source: SourceNameValue,
  id: string,
  region: JobValue["region"]
): JobValue => ({ ...job(source, id), region, title: `Director ${id}` });

const board = [job("Greenhouse", "g:1"), job("Remotive", "r:1")];

const served = (sources: readonly SourceNameValue[]) =>
  board.filter((row) => sources.includes(row.source));

const fixtureWith = (boardStore?: Layer.Layer<JobStore>) =>
  Effect.gen(function* fixture() {
    const listedSources: (readonly SourceNameValue[])[] = [];
    const countedSources: (readonly SourceNameValue[])[] = [];
    const countedCatalogs: (readonly string[])[] = [];

    const attempted = [
      { failing: false, key: "Greenhouse:all" },
      { failing: true, key: "Remotive:all" },
      { failing: true, key: "Greenhouse:removed" },
    ];

    const savedBy: string[] = [];

    const hashes = new Map<string, AccountValue>([
      [yield* secretHashOf(PRO_SECRET), pro],
      [yield* secretHashOf(OTHER_PRO_SECRET), otherPro],
      [yield* secretHashOf(FREE_SECRET), free],
    ]);

    const stores = Layer.mergeAll(
      Layer.succeed(PostingFeeds, {
        catalog: [
          ...board.map((row) => ({
            company: Option.some(row.company),
            coverage: "Complete" as const,
            key: row.feed,
            minIntervalMinutes: 60,
            source: row.source,
          })),
          {
            company: Option.none(),
            coverage: "Complete" as const,
            key: "Greenhouse:unattempted",
            minIntervalMinutes: 60,
            source: "Greenhouse" as const,
          },
        ],
        fetch: () => Effect.die("MCP stats must not fetch postings"),
      }),
      boardStore ??
        Layer.succeed(
          JobStore,
          JobStore.of({
            claimIngest: unserved("claimIngest"),
            claimNeurons: unserved("claimNeurons"),
            companyJobs: unserved("companyJobs"),
            companyRecords: unserved("companyRecords"),
            feedStates: Effect.die("feedStates is not served here"),
            find: (id) =>
              Effect.succeed(
                Option.fromNullishOr(board.find((row) => row.id === id)).pipe(
                  Option.map((row) => ({ ...row, enrichment: null }))
                )
              ),
            findIncludingDeparted: unserved("findIncludingDeparted"),
            heldListings: unserved("heldListings"),
            historyOf: unserved("historyOf"),
            list: (_query, _now, sources) => {
              listedSources.push(sources);

              const jobs = served(sources).map((row) => ({
                ...row,
                daysOpen: 0,
                enrichment: null,
                reposts: 0,
                status: "on_time" as const,
              }));

              return Effect.succeed({ jobs, total: jobs.length });
            },
            markListed: unserved("markListed"),
            neuronsClaimed: unserved("neuronsClaimed"),
            prune: unserved("prune"),
            recordFeedFailure: unserved("recordFeedFailure"),
            recordNeuronsUsed: unserved("recordNeuronsUsed"),
            recordRun: unserved("recordRun"),
            recordSightings: unserved("recordSightings"),
            recordSkip: unserved("recordSkip"),
            releaseIngest: unserved("releaseIngest"),
            replaceFeed: unserved("replaceFeed"),
            saveBoardFacts: unserved("saveBoardFacts"),
            saveEnrichment: unserved("saveEnrichment"),
            sitemapJobs: unserved("sitemapJobs"),
            stats: (_now, sources, catalogKeys) => {
              countedCatalogs.push(catalogKeys);

              const current = attempted.filter((feed) =>
                catalogKeys.includes(feed.key)
              );

              countedSources.push(sources);

              return Effect.succeed({
                activeJobs: served(sources).length,
                companies: [],
                feedsFailing: current.filter((feed) => feed.failing).length,
                feedsTotal: current.length,
                lastRun: null,
                newToday: 0,
                placements: [],
                regions: [],
                roles: [],
              });
            },
            unenrichedListings: unserved("unenrichedListings"),
          })
        ),
      Layer.succeed(
        BillingStore,
        BillingStore.of({
          accountOfCustomer: unserved("accountOfCustomer"),
          applySubscription: unserved("applySubscription"),
          claimCheckout: unserved("claimCheckout"),
          customerOf: unserved("customerOf"),
          linkCustomer: unserved("linkCustomer"),
          openCheckout: unserved("openCheckout"),
          releaseCheckout: unserved("releaseCheckout"),
          subscriptionsOf: (account) =>
            Effect.succeed(
              account === pro.id || account === otherPro.id
                ? [activeSubscription(account)]
                : []
            ),
        })
      ),
      Layer.succeed(
        AlertStore,
        AlertStore.of({
          claimDigest: unserved("claimDigest"),
          deleteSearch: unserved("deleteSearch"),
          dueRecipients: unserved("dueRecipients"),
          instantAlertsOf: unserved("instantAlertsOf"),
          jobsSeenBetween: unserved("jobsSeenBetween"),
          markSent: unserved("markSent"),
          releaseDigest: unserved("releaseDigest"),
          saveSearch: (owner, filters, createdAt) => {
            savedBy.push(owner);

            return Effect.succeed(
              Option.some({
                createdAt,
                filters,
                frequency: "Weekly" as const,
                id: SavedSearchId.make("s1"),
                owner,
              })
            );
          },
          searchesOf: unserved("searchesOf"),
          sendsSince: unserved("sendsSince"),
          setInstantAlerts: unserved("setInstantAlerts"),
          settledUntil: unserved("settledUntil"),
          unsubscribe: unserved("unsubscribe"),
        })
      ),
      Layer.succeed(
        TrackerStore,
        TrackerStore.of({
          importMissing: unserved("importMissing"),
          list: unserved("list"),
          note: unserved("note"),
          track: unserved("track"),
          untrack: unserved("untrack"),
        })
      )
    );

    const tokens = Layer.succeed(
      AgentTokenStore,
      AgentTokenStore.of({
        holderOf: (hash) =>
          Effect.succeed(Option.fromNullishOr(hashes.get(hash))),
        issue: unserved("issue"),
        revoke: unserved("revoke"),
        tokensOf: unserved("tokensOf"),
      })
    );

    const oauthHolders = new Map<string, AccountValue>([
      [OAUTH_PRO, pro],
      [OAUTH_FREE, free],
    ]);

    const oauth = Layer.succeed(
      OAuthAccessTokens,
      OAuthAccessTokens.of({
        holderOf: (token, resource) =>
          Effect.succeed(
            resource === `${ORIGIN}/mcp`
              ? Option.fromNullishOr(oauthHolders.get(token))
              : Option.none()
          ),
      })
    );

    const mcpHttp = yield* HttpRouter.toHttpEffect(mcpAppLayer(stores));

    const accountStore: AccountStore["Service"] = {
      signInOptions: { socialProviders: [] },
      viewerOf: () => Effect.succeed(Viewer.Anonymous()),
    };

    const webHandler = HttpEffect.toWebHandler(
      handleRoutes({
        accountStore,
        auth: Effect.succeed(HttpServerResponse.text("auth")),
        mcp: (request) =>
          serveMcp(mcpHttp)(request).pipe(
            Effect.provide(Layer.mergeAll(tokens, oauth, stores))
          ),
        mcpDiscovery: serveMcpDiscovery,
        protectedResourceMetadata: serveProtectedResourceMetadata,
        rpc: () => Effect.succeed(HttpServerResponse.text("rpc")),
        stripeWebhook: () => Effect.succeed(HttpServerResponse.text("stripe")),
        unsubscribe: () =>
          Effect.succeed(HttpServerResponse.text("unsubscribe")),
      })
    );

    const send = (path: string, init: RequestInit = {}) =>
      Effect.gen(function* sent() {
        const web = yield* Effect.promise(
          // @effect-diagnostics-next-line asyncFunction:off -- The Web handler is Promise-based.
          async () => await webHandler(new Request(`${ORIGIN}${path}`, init))
        );

        const text = yield* Effect.promise(
          // @effect-diagnostics-next-line asyncFunction:off -- Web Response bodies are Promise-based.
          async () => await web.text()
        );

        return { headers: web.headers, status: web.status, text };
      });

    return { countedCatalogs, countedSources, listedSources, savedBy, send };
  });

const fixture = fixtureWith();

type Send = Effect.Success<typeof fixture>["send"];

const RESOURCE_CHALLENGE = `Bearer error="invalid_token", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`;

const MCP_HEADERS = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};

const RpcResult = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optional(
      Schema.Struct({ code: Schema.Int, message: Schema.String })
    ),
    result: Schema.optional(Schema.Json),
  })
);

const rpcResultOf = (text: string) =>
  Schema.decodeSync(RpcResult)(
    text
      .split("\n")
      .findLast((line) => line.startsWith("data: "))
      ?.slice("data: ".length) ?? text
  );

const ToolResult = Schema.Struct({
  content: Schema.Array(Schema.Struct({ text: Schema.String })),
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Unknown),
});

const ToolList = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      annotations: Schema.optional(
        Schema.Struct({
          destructiveHint: Schema.optional(Schema.Boolean),
          readOnlyHint: Schema.optional(Schema.Boolean),
          title: Schema.optional(Schema.String),
        })
      ),
      name: Schema.String,
    })
  ),
});

const requestMeta = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
};

const client = (send: Send, authorization?: string) => {
  let id = 0;

  const call = (
    method: string,
    params: Readonly<Record<string, Schema.Json>>,
    name?: string
  ) =>
    Effect.gen(function* rpcCall() {
      id += 1;

      const headers = new Headers({
        ...MCP_HEADERS,
        "mcp-method": method,
        "mcp-protocol-version": PROTOCOL,
      });

      if (authorization !== undefined) {
        headers.set("authorization", authorization);
      }

      if (name !== undefined) {
        headers.set("mcp-name", name);
      }

      const response = yield* send("/mcp", {
        body: JSON.stringify({
          id,
          jsonrpc: "2.0",
          method,
          params: { _meta: requestMeta, ...params },
        }),
        headers,
        method: "POST",
      });

      return {
        headers: response.headers,
        message: rpcResultOf(response.text),
        status: response.status,
      };
    });

  const tool = (name: string, args: Schema.JsonObject) =>
    call("tools/call", { arguments: args, name }, name).pipe(
      Effect.map(({ message }) =>
        Schema.decodeUnknownSync(ToolResult)(message.result)
      )
    );

  return { call, tool };
};

const listQuery = {
  limit: 10,
  maxAgeDays: 30,
  offset: 0,
  regions: ["RemoteCanada"],
  roles: ["Director"],
  search: "",
  sort: "Relevance",
};

const textOf = (result: typeof ToolResult.Type) =>
  result.content.map(({ text }) => text).join("");

const legacyRequest = (
  method: string,
  params: Schema.JsonObject = {},
  version: string | null = "2025-11-25",
  id: number | undefined = method.startsWith("notifications/") ? undefined : 1,
  extraHeaders: Readonly<Record<string, string>> = {}
) =>
  Effect.gen(function* isolatedRequest() {
    const { listedSources, savedBy, send } = yield* fixture;
    const headers = new Headers({ ...MCP_HEADERS, ...extraHeaders });

    if (version !== null) {
      headers.set("mcp-protocol-version", version);
    }

    const response = yield* send("/mcp", {
      body: JSON.stringify({ id, jsonrpc: "2.0", method, params }),
      headers,
      method: "POST",
    });

    return { ...response, listedSources, savedBy };
  }).pipe(Effect.scoped);

describe("board over MCP", () => {
  for (const version of ["2025-11-25", "2025-06-18"]) {
    it.effect(
      `serves the ${version} lifecycle across fresh runtimes without sessions`,
      () =>
        Effect.gen(function* legacyLifecycle() {
          const initialize = yield* legacyRequest(
            "initialize",
            {
              capabilities: { sampling: {} },
              clientInfo: { name: "ordinary-client", version: "1" },
              protocolVersion: version,
            },
            null
          );

          expect(initialize.status).toBe(200);
          expect(rpcResultOf(initialize.text).result).toMatchObject({
            capabilities: { tools: {} },
            protocolVersion: version,
          });
          expect(initialize.headers.get("mcp-session-id")).toBeNull();

          const initialized = yield* legacyRequest(
            "notifications/initialized",
            {},
            version
          );

          expect(initialized).toMatchObject({ status: 202 });
          expect(initialized.text).toBe("");

          const ping = yield* legacyRequest("ping", {}, version);

          expect(ping.status).toBe(200);
          expect(rpcResultOf(ping.text).result).toStrictEqual({});

          const listed = yield* legacyRequest("tools/list", {}, version);

          const tools = yield* Schema.decodeUnknownEffect(ToolList)(
            rpcResultOf(listed.text).result
          );

          expect(listed.status).toBe(200);
          expect(tools.tools.map(({ name }) => name).toSorted()).toStrictEqual(
            agentCapabilities.map(({ contract }) => contract.name).toSorted()
          );

          expect(
            tools.tools
              .filter(({ annotations }) => annotations?.title === undefined)
              .map(({ name }) => name)
          ).toStrictEqual([]);
          expect(
            tools.tools
              .filter(({ annotations }) => annotations?.readOnlyHint === true)
              .map(({ name }) => name)
              .toSorted()
          ).toStrictEqual([
            "boardStats",
            "getJob",
            "listJobs",
            "savedSearches",
            "trackedJobs",
          ]);
          expect(
            tools.tools
              .filter(
                ({ annotations }) => annotations?.destructiveHint === true
              )
              .map(({ name }) => name)
              .toSorted()
          ).toStrictEqual(["deleteSearch", "untrackJob"]);

          const called = yield* legacyRequest(
            "tools/call",
            { arguments: listQuery, name: "listJobs" },
            version
          );

          const result = yield* Schema.decodeUnknownEffect(ToolResult)(
            rpcResultOf(called.text).result
          );

          expect(called.status).toBe(200);
          expect(result.isError).toBe(false);
          expect(JSON.stringify(result.structuredContent)).toContain("g:1");
          expect(JSON.stringify(result.structuredContent)).not.toContain("r:1");
          expect(called.listedSources.at(-1)).not.toContain("Remotive");
          expect(called.headers.get("mcp-session-id")).toBeNull();

          const forbidden = yield* legacyRequest(
            "tools/call",
            { arguments: { id: "r:1" }, name: "getJob" },
            version
          );

          expect(
            textOf(
              yield* Schema.decodeUnknownEffect(ToolResult)(
                rpcResultOf(forbidden.text).result
              )
            )
          ).toBe("null");

          const malformed = yield* legacyRequest(
            "tools/call",
            { arguments: { ...listQuery, limit: "ten" }, name: "listJobs" },
            version
          );

          expect(
            (yield* Schema.decodeUnknownEffect(ToolResult)(
              rpcResultOf(malformed.text).result
            )).isError
          ).toBe(true);
          expect(malformed.listedSources).toStrictEqual([]);
        })
    );
  }

  it.effect(
    "rejects legacy protocol and routing contradictions before calling a capability",
    () =>
      Effect.gen(function* contradictoryRequests() {
        for (const [version, headers, params] of [
          ["2099-01-01", {}, {}],
          ["2025-03-26", {}, {}],
          ["2025-11-25", { "mcp-method": "tools/call" }, {}],
          ["2025-11-25", { "mcp-name": "listJobs" }, {}],
          ["2025-11-25", { "mcp-session-id": "invented-session" }, {}],
          ["2025-11-25", {}, { _meta: null }],
          [
            "2025-11-25",
            {},
            {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2025-06-18",
              },
            },
          ],
        ] satisfies readonly (readonly [
          string,
          Readonly<Record<string, string>>,
          Schema.JsonObject,
        ])[]) {
          const response = yield* legacyRequest(
            "tools/list",
            params,
            version,
            1,
            headers
          );

          expect(response.status).toBe(400);
          expect(rpcResultOf(response.text).error).toBeDefined();
          expect(response.listedSources).toStrictEqual([]);
        }

        const noVersion = yield* legacyRequest("tools/list", {}, null);

        expect(noVersion.status).toBe(400);
        expect(noVersion.listedSources).toStrictEqual([]);

        const mismatch = yield* legacyRequest(
          "tools/call",
          { arguments: listQuery, name: "listJobs" },
          "2025-11-25",
          1,
          { "mcp-name": "boardStats" }
        );

        expect(mismatch.status).toBe(400);
        expect(mismatch.listedSources).toStrictEqual([]);

        const invalidName = yield* legacyRequest("tools/call", {
          arguments: {},
          name: "\uD800",
        });

        expect(invalidName.status).toBe(400);
        expect(rpcResultOf(invalidName.text).error?.message).toBe(
          "Invalid tool name"
        );

        const initialize = yield* legacyRequest("initialize", {
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
          protocolVersion: "2025-06-18",
        });

        expect(initialize.status).toBe(400);
      })
  );

  it.effect(
    "rejects malformed legacy envelopes and unsupported transport content",
    () =>
      Effect.gen(function* invalidLegacy() {
        const { send } = yield* fixture;

        for (const body of [
          "{",
          "[]",
          "null",
          '{"jsonrpc":"2.0","id":null,"method":"tools/list"}',
          '{"jsonrpc":"2.0","id":1.5,"method":"ping"}',
          '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":[]}',
        ]) {
          const response = yield* send("/mcp", {
            body,
            headers: { ...MCP_HEADERS, "mcp-protocol-version": "2025-11-25" },
            method: "POST",
          });

          expect(response.status).toBe(400);
          expect(rpcResultOf(response.text).error).toBeDefined();
        }

        for (const [headers, expected] of [
          [{ "content-type": "text/plain" }, 415],
          [{ accept: "application/json" }, 406],
          [{ accept: "application/json, text/event-stream;q=0" }, 406],
          [{ origin: "https://evil.example" }, 403],
        ] satisfies readonly (readonly [
          Readonly<Record<string, string>>,
          number,
        ])[]) {
          const response = yield* legacyRequest(
            "tools/list",
            {},
            "2025-11-25",
            1,
            headers
          );

          expect(response.status).toBe(expected);
        }
      }).pipe(Effect.scoped)
  );

  it.effect(
    "accepts an ordinary Streamable HTTP initialization without a version header",
    () =>
      Effect.gen(function* initialize() {
        const { send } = yield* fixture;

        const response = yield* send("/mcp", {
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "initialize",
            params: {
              capabilities: {},
              clientInfo: { name: "codex", version: "0.163" },
              protocolVersion: "2025-11-25",
            },
          }),
          headers: MCP_HEADERS,
          method: "POST",
        });

        expect(response.status).toBe(200);
        expect(rpcResultOf(response.text).result).toMatchObject({
          capabilities: { tools: {} },
          protocolVersion: "2025-11-25",
        });
        expect(response.headers.get("mcp-session-id")).toBeNull();
      }).pipe(Effect.scoped)
  );

  it.effect(
    "lists the board's free contracts plus the Pro tools and nothing else",
    () =>
      Effect.gen(function* toolList() {
        const { send } = yield* fixture;
        const { message } = yield* client(send).call("tools/list", {});

        const { tools } = yield* Schema.decodeUnknownEffect(ToolList)(
          message.result
        );

        const names = tools.map(({ name }) => name);

        const contractNames: ReadonlySet<string> = new Set(
          jobBoardContracts.map(({ name }) => name)
        );

        expect(names.toSorted()).toStrictEqual(
          [
            "boardStats",
            "deleteSearch",
            "getJob",
            "listJobs",
            "noteTrackedJob",
            "saveSearch",
            "savedSearches",
            "trackJob",
            "trackedJobs",
            "untrackJob",
          ].toSorted()
        );
        expect(names.toSorted()).toStrictEqual(
          agentCapabilities.map(({ contract }) => contract.name).toSorted()
        );
        expect(proAgentCapabilities).toHaveLength(7);
        expect(names.every((name) => contractNames.has(name))).toBe(true);
        expect(
          freeAgentCapabilities.map(({ contract }) => contract.name)
        ).toStrictEqual(["listJobs", "boardStats", "getJob"]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "searches for free and leaves out sources whose terms forbid agent access",
    () =>
      Effect.gen(function* freeSearch() {
        const { listedSources, send } = yield* fixture;
        const { tool } = client(send);
        const result = yield* tool("listJobs", listQuery);

        expect(result.isError).toBe(false);
        expect(JSON.stringify(result.structuredContent)).toContain("g:1");
        expect(JSON.stringify(result.structuredContent)).not.toContain("r:1");
        expect(listedSources.at(-1)).not.toContain("Remotive");
        expect(listedSources.at(-1)).toContain("Greenhouse");

        const remotive = yield* tool("getJob", { id: "r:1" });

        expect(remotive.isError).toBe(false);
        expect(textOf(remotive)).toBe("null");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "never serves a role its feed has stopped listing through listJobs, getJob or boardStats",
    () =>
      Effect.gen(function* departedOverMcp() {
        const boardStore = storeOn(migratedDatabase());
        const director = job("Greenhouse", "g:2");

        yield* JobStore.use((store) =>
          Effect.andThen(
            store.replaceFeed(
              director.feed,
              [
                { ...job("Greenhouse", "g:1"), title: "VP of Engineering" },
                director,
              ],
              NOW
            ),
            store.replaceFeed(
              director.feed,
              [{ ...director, lastSeenAt: NOW + 10 }],
              NOW + 10
            )
          )
        ).pipe(Effect.provide(boardStore));

        const { send } = yield* fixtureWith(boardStore);
        const { tool } = client(send);

        const listing = yield* tool("listJobs", {
          ...listQuery,
          regions: [],
          roles: [],
        });

        const departed = yield* tool("getJob", { id: "g:1" });
        const stats = yield* tool("boardStats", {});

        expect(JSON.stringify(listing.structuredContent)).toContain("g:2");
        expect(JSON.stringify(listing.structuredContent)).not.toContain("g:1");
        expect(textOf(departed)).toBe("null");
        expect(stats.structuredContent).toMatchObject({ activeJobs: 1 });
      }).pipe(Effect.scoped)
  );

  it.effect(
    "counts only the sources agents may see, so boardStats agrees with listJobs",
    () =>
      Effect.gen(function* stats() {
        const { countedCatalogs, countedSources, send } = yield* fixture;
        const { tool } = client(send);
        const counted = yield* tool("boardStats", {});

        const listed = yield* tool("listJobs", {
          ...listQuery,
          regions: [],
          roles: [],
        });

        expect(countedSources.at(-1)).not.toContain("Remotive");
        expect(countedCatalogs.at(-1)).toStrictEqual([
          "Greenhouse:all",
          "Remotive:all",
          "Greenhouse:unattempted",
        ]);
        expect(JSON.stringify(counted.structuredContent)).toContain(
          '"feedsTotal":2'
        );
        expect(JSON.stringify(counted.structuredContent)).toContain(
          '"feedsFailing":1'
        );
        expect(JSON.stringify(counted.structuredContent)).toContain(
          '"activeJobs":1'
        );
        expect(JSON.stringify(listed.structuredContent)).toContain('"total":1');
      }).pipe(Effect.scoped)
  );

  describe("region selection", () => {
    const regionalBoard = [
      placed("Greenhouse", "us", "RemoteUnitedStates"),
      placed("Lever", "na", "RemoteNorthAmerica"),
      placed("Ashby", "global", "RemoteGlobal"),
      placed("Workable", "canada", "RemoteCanada"),
      placed("Greenhouse", "onsite", "UnitedStatesOnsite"),
      placed("Remotive", "forbidden", "RemoteGlobal"),
    ];

    const boardStore = () => {
      const store = storeOn(migratedDatabase());

      return JobStore.use((jobs) =>
        Effect.forEach(
          Object.entries(Array.groupBy(regionalBoard, ({ feed }) => feed)),
          ([feed, rows]) => jobs.replaceFeed(feed, rows, NOW)
        )
      ).pipe(Effect.provide(store), Effect.as(store));
    };

    const Listed = Schema.Struct({
      jobs: Schema.Array(Schema.Struct({ id: Schema.String })),
      total: Schema.Int,
    });

    const listedIds = (send: Send, regions: readonly string[]) =>
      client(send)
        .tool("listJobs", { ...listQuery, regions: [...regions] })
        .pipe(
          Effect.flatMap(({ structuredContent }) =>
            Schema.decodeUnknownEffect(Listed)(structuredContent)
          ),
          Effect.map(({ jobs, total }) => ({
            ids: jobs.map(({ id }) => id).toSorted(),
            total,
          }))
        );

    it.effect(
      "widens a remote country to the roles open across North America and worldwide, as the site does",
      () =>
        Effect.gen(function* remoteCountry() {
          const store = yield* boardStore();
          const { send } = yield* fixtureWith(store);

          expect(yield* listedIds(send, ["RemoteUnitedStates"])).toStrictEqual({
            ids: ["global", "na", "us"],
            total: 3,
          });
          expect(yield* listedIds(send, ["RemoteCanada"])).toStrictEqual({
            ids: ["canada", "global", "na"],
            total: 3,
          });
        }).pipe(Effect.scoped)
    );

    it.effect("matches every region with no wider group exactly", () =>
      Effect.gen(function* exactRegions() {
        const store = yield* boardStore();
        const { send } = yield* fixtureWith(store);

        expect(yield* listedIds(send, ["RemoteNorthAmerica"])).toStrictEqual({
          ids: ["na"],
          total: 1,
        });
        expect(yield* listedIds(send, ["RemoteGlobal"])).toStrictEqual({
          ids: ["global"],
          total: 1,
        });
        expect(yield* listedIds(send, ["UnitedStatesOnsite"])).toStrictEqual({
          ids: ["onsite"],
          total: 1,
        });
      }).pipe(Effect.scoped)
    );

    it.effect("saves a remote country with the regions listJobs searched", () =>
      Effect.gen(function* savedSelection() {
        const { send } = yield* fixture;

        const saved = yield* client(send, `Bearer ${PRO_SECRET}`).tool(
          "saveSearch",
          {
            filters: {
              regions: ["RemoteUnitedStates"],
              roles: ["Director"],
              search: "",
            },
          }
        );

        expect(saved.structuredContent).toMatchObject({
          filters: {
            regions: [
              "RemoteUnitedStates",
              "RemoteNorthAmerica",
              "RemoteGlobal",
            ],
          },
        });
      }).pipe(Effect.scoped)
    );
  });

  it.effect("answers malformed tool input with the schema error", () =>
    Effect.gen(function* badInput() {
      const { listedSources, send } = yield* fixture;

      const result = yield* client(send).tool("listJobs", {
        ...listQuery,
        limit: "ten",
      });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(
        "Invalid parameters for tool 'listJobs': Expected number\n  at [\"limit\"]"
      );
      expect(listedSources).toStrictEqual([]);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "holds agents to the board's page size of 100 and its 80-character search",
    () =>
      Effect.gen(function* bounds() {
        const { listedSources, send } = yield* fixture;
        const { tool } = client(send);

        const largest = yield* tool("listJobs", { ...listQuery, limit: 100 });

        const tooLarge = yield* tool("listJobs", {
          ...listQuery,
          limit: 101,
        });

        const longest = yield* tool("listJobs", {
          ...listQuery,
          search: "a".repeat(80),
        });

        const tooLong = yield* tool("listJobs", {
          ...listQuery,
          search: "a".repeat(81),
        });

        expect(largest.isError).toBe(false);
        expect(longest.isError).toBe(false);
        expect(tooLarge.isError).toBe(true);
        expect(textOf(tooLarge)).toContain('at ["limit"]');
        expect(tooLong.isError).toBe(true);
        expect(textOf(tooLong)).toContain('at ["search"]');
        expect(listedSources).toHaveLength(2);
      }).pipe(Effect.scoped)
  );

  it.effect("answers GET on the endpoint with 405, not a server error", () =>
    Effect.gen(function* get() {
      const { send } = yield* fixture;

      const response = yield* send("/mcp", {
        headers: { accept: "text/event-stream" },
      });

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps no sessions: it never hands out a session id, even to a legacy initialize",
    () =>
      Effect.gen(function* stateless() {
        const { send } = yield* fixture;

        const legacy = yield* send("/mcp", {
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "initialize",
            params: {
              capabilities: {},
              clientInfo: { name: "legacy", version: "0" },
              protocolVersion: "2025-11-25",
            },
          }),
          headers: MCP_HEADERS,
          method: "POST",
        });

        const modern = yield* client(send).call("tools/list", {});

        expect(legacy.headers.get("mcp-session-id")).toBeNull();
        expect(modern.headers.get("mcp-session-id")).toBeNull();
        expect(modern.status).toBe(200);
      }).pipe(Effect.scoped)
  );

  it.effect("refuses a browser page on another origin", () =>
    Effect.gen(function* crossOrigin() {
      const { send } = yield* fixture;

      const response = yield* send("/mcp", {
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
        headers: { ...MCP_HEADERS, origin: "https://evil.example" },
        method: "POST",
      });

      expect(response.status).toBe(403);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "answers a Pro tool without a token with a typed Unauthorized error",
    () =>
      Effect.gen(function* anonymousPro() {
        const { savedBy, send } = yield* fixture;

        const result = yield* client(send).tool("saveSearch", {
          filters: {
            regions: ["RemoteCanada"],
            roles: ["Director"],
            search: "",
          },
        });

        expect(result.isError).toBe(true);
        expect(textOf(result)).toBe(UNAUTHORIZED_MESSAGE);
        expect(savedBy).toStrictEqual([]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "authenticates every legacy request before lifecycle or Pro tools",
    () =>
      Effect.gen(function* legacyAuthentication() {
        const params = {
          arguments: {
            filters: {
              regions: ["RemoteCanada"],
              roles: ["Director"],
              search: "",
            },
          },
          name: "saveSearch",
        };

        for (const [secret, owner] of [
          [PRO_SECRET, "user_pro"],
          [OTHER_PRO_SECRET, "user_other_pro"],
        ]) {
          const response = yield* legacyRequest(
            "tools/call",
            params,
            "2025-11-25",
            1,
            {
              authorization: `Bearer ${secret}`,
            }
          );

          expect(response.status).toBe(200);
          expect(response.savedBy).toStrictEqual([owner]);
        }

        const anonymous = yield* legacyRequest("tools/call", params);

        const result = yield* Schema.decodeUnknownEffect(ToolResult)(
          rpcResultOf(anonymous.text).result
        );

        expect(result.isError).toBe(true);
        expect(textOf(result)).toBe(UNAUTHORIZED_MESSAGE);
        expect(anonymous.savedBy).toStrictEqual([]);

        const refused = yield* legacyRequest(
          "initialize",
          {
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
            protocolVersion: "2025-11-25",
          },
          null,
          1,
          { authorization: "Bearer jobs_pat_revoked" }
        );

        expect(refused.status).toBe(401);
        expect(refused.savedBy).toStrictEqual([]);
      })
  );

  it.effect("saves a search for the Pro member who holds the token", () =>
    Effect.gen(function* proSave() {
      const { savedBy, send } = yield* fixture;

      const result = yield* client(send, `Bearer ${PRO_SECRET}`).tool(
        "saveSearch",
        {
          filters: {
            regions: ["RemoteCanada"],
            roles: ["Director"],
            search: "",
          },
        }
      );

      expect(result.isError).toBe(false);
      expect(savedBy).toStrictEqual(["user_pro"]);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "takes the viewer from each request's token, never from an earlier request or a session id",
    () =>
      Effect.gen(function* perRequestViewer() {
        const { savedBy, send } = yield* fixture;
        const asPro = client(send, `Bearer ${PRO_SECRET}`);
        const asOther = client(send, `Bearer ${OTHER_PRO_SECRET}`);
        const anonymous = client(send);

        yield* asPro.tool("saveSearch", {
          filters: {
            regions: ["RemoteCanada"],
            roles: ["Director"],
            search: "",
          },
        });
        yield* asOther.tool("saveSearch", {
          filters: {
            regions: ["RemoteCanada"],
            roles: ["Director"],
            search: "",
          },
        });

        const afterPro = yield* anonymous.tool("saveSearch", {
          filters: {
            regions: ["RemoteCanada"],
            roles: ["Director"],
            search: "",
          },
        });

        const replayed = yield* send("/mcp", {
          body: JSON.stringify({
            id: 9,
            jsonrpc: "2.0",
            method: "initialize",
            params: {
              capabilities: {},
              clientInfo: { name: "x", version: "0" },
              protocolVersion: "2025-11-25",
            },
          }),
          headers: { ...MCP_HEADERS, authorization: `Bearer ${PRO_SECRET}` },
          method: "POST",
        });

        const withForeignSession = yield* send("/mcp", {
          body: JSON.stringify({
            id: 10,
            jsonrpc: "2.0",
            method: "tools/call",
            params: {
              _meta: requestMeta,
              arguments: {
                filters: {
                  regions: ["RemoteCanada"],
                  roles: ["Director"],
                  search: "",
                },
              },
              name: "saveSearch",
            },
          }),
          headers: {
            ...MCP_HEADERS,
            "mcp-method": "tools/call",
            "mcp-name": "saveSearch",
            "mcp-protocol-version": PROTOCOL,
            "mcp-session-id":
              replayed.headers.get("mcp-session-id") ??
              "a-session-from-user-pro",
          },
          method: "POST",
        });

        expect(savedBy).toStrictEqual(["user_pro", "user_other_pro"]);
        expect(afterPro.isError).toBe(true);
        expect(textOf(afterPro)).toBe(UNAUTHORIZED_MESSAGE);
        expect(replayed.headers.get("mcp-session-id")).toBeNull();
        expect(withForeignSession.text).toContain("Unauthorized:");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses an unknown or revoked token with 401 and a bearer challenge",
    () =>
      Effect.gen(function* revoked() {
        const { send } = yield* fixture;

        const refused = yield* client(send, "Bearer jobs_pat_revoked").call(
          "tools/list",
          {}
        );

        expect(refused.status).toBe(401);
        expect(refused.headers.get("www-authenticate")).toBe(
          RESOURCE_CHALLENGE
        );
        expect(refused.message.error?.message).toContain("unknown or revoked");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "serves the free tools to a token holder without Pro, over an agent token or OAuth",
    () =>
      Effect.gen(function* freeHolder() {
        const { send } = yield* fixture;

        for (const secret of [FREE_SECRET, OAUTH_FREE]) {
          const listed = yield* client(send, `Bearer ${secret}`).tool(
            "listJobs",
            listQuery
          );

          expect(listed.isError).toBe(false);
          expect(JSON.stringify(listed.structuredContent)).toContain("g:1");
        }
      }).pipe(Effect.scoped)
  );

  it.effect(
    "answers a Pro tool for a holder without Pro with a tool error naming Pro and the pricing page",
    () =>
      Effect.gen(function* freeHolderPro() {
        const { savedBy, send } = yield* fixture;

        for (const secret of [FREE_SECRET, OAUTH_FREE]) {
          const holder = client(send, `Bearer ${secret}`);

          for (const result of [
            yield* holder.tool("saveSearch", {
              filters: {
                regions: ["RemoteCanada"],
                roles: ["Director"],
                search: "",
              },
            }),
            yield* holder.tool("trackedJobs", {}),
          ]) {
            expect(result.isError).toBe(true);
            expect(textOf(result)).toContain("Gate Change Pro");
            expect(textOf(result)).toContain(`${ORIGIN}/pricing`);
            expect(textOf(result)).not.toBe(UNAUTHORIZED_MESSAGE);
          }
        }

        expect(savedBy).toStrictEqual([]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "takes a Pro member from an OAuth access token, the same as an agent token",
    () =>
      Effect.gen(function* oauthMember() {
        const { savedBy, send } = yield* fixture;

        const result = yield* client(send, `Bearer ${OAUTH_PRO}`).tool(
          "saveSearch",
          {
            filters: {
              regions: ["RemoteCanada"],
              roles: ["Director"],
              search: "",
            },
          }
        );

        expect(result.isError).toBe(false);
        expect(savedBy).toStrictEqual(["user_pro"]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses an unknown or expired OAuth token with 401 pointing at the resource metadata",
    () =>
      Effect.gen(function* oauthUnknown() {
        const { send } = yield* fixture;

        const refused = yield* client(send, "Bearer jobs_oat_expired").call(
          "tools/list",
          {}
        );

        expect(refused.status).toBe(401);
        expect(refused.headers.get("www-authenticate")).toBe(
          RESOURCE_CHALLENGE
        );
        expect(refused.message.error?.message).toContain(
          "unknown, expired or revoked"
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "publishes protected resource metadata naming the MCP endpoint and the authorization server",
    () =>
      Effect.gen(function* resourceMetadata() {
        const { send } = yield* fixture;

        for (const path of [
          "/.well-known/oauth-protected-resource",
          "/.well-known/oauth-protected-resource/mcp",
        ]) {
          const response = yield* send(path);

          expect(response.status).toBe(200);
          expect(JSON.parse(response.text)).toStrictEqual({
            authorization_servers: [`${ORIGIN}/api/auth`],
            bearer_methods_supported: ["header"],
            resource: `${ORIGIN}/mcp`,
            resource_name: "Gate Change",
            scopes_supported: ["mcp", "offline_access"],
          });
        }
      }).pipe(Effect.scoped)
  );

  it.effect(
    "describes the endpoint and every tool at /.well-known/mcp.json",
    () =>
      Effect.gen(function* discovery() {
        const { send } = yield* fixture;
        const response = yield* send("/.well-known/mcp.json");

        const document = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({
              authentication: Schema.Struct({
                oauth: Schema.Struct({
                  authorizationServer: Schema.String,
                  protectedResourceMetadata: Schema.String,
                }),
                scheme: Schema.String,
              }),
              endpoint: Schema.String,
              protocolVersions: Schema.Array(Schema.String),
              rateLimits: Schema.Struct({
                anonymousCallsPerMinute: Schema.Int,
                tokenCallsPerMinute: Schema.Int,
              }),
              tools: Schema.Array(
                Schema.Struct({ access: Schema.String, name: Schema.String })
              ),
              transport: Schema.String,
            })
          )
        )(response.text);

        expect(response.status).toBe(200);
        expect(document.endpoint).toBe(`${ORIGIN}/mcp`);
        expect(document.transport).toBe("streamable-http");
        expect(document.protocolVersions).toStrictEqual([
          PROTOCOL,
          "2025-11-25",
          "2025-06-18",
        ]);
        expect(document.rateLimits).toStrictEqual({
          anonymousCallsPerMinute: 30,
          tokenCallsPerMinute: 120,
        });
        expect(
          document.tools
            .filter(({ access }) => access === "free")
            .map(({ name }) => name)
        ).toStrictEqual(["listJobs", "boardStats", "getJob"]);
        expect(document.tools).toHaveLength(10);
        expect(document.authentication).toStrictEqual({
          oauth: {
            authorizationServer: `${ORIGIN}/api/auth`,
            protectedResourceMetadata: `${ORIGIN}/.well-known/oauth-protected-resource`,
          },
          scheme: "bearer",
        });
      }).pipe(Effect.scoped)
  );
});

const credentials = {
  agentFree: { authorization: `Bearer ${FREE_SECRET}`, holdsPro: false },
  agentPro: { authorization: `Bearer ${PRO_SECRET}`, holdsPro: true },
  none: { authorization: undefined, holdsPro: false },
  oauthFree: { authorization: `Bearer ${OAUTH_FREE}`, holdsPro: false },
  oauthPro: { authorization: `Bearer ${OAUTH_PRO}`, holdsPro: true },
} as const;

const toolArguments = {
  boardStats: {},
  deleteSearch: { id: "s1" },
  getJob: { id: "g:1" },
  listJobs: listQuery,
  noteTrackedJob: { jobId: "g:1", notes: "" },
  saveSearch: {
    filters: { regions: ["RemoteCanada"], roles: ["Director"], search: "" },
  },
  savedSearches: {},
  trackJob: {
    jobId: "g:1",
    snapshot: { company: "Acme", location: "Remote", title: "VP", url: "" },
    stage: "Saved",
  },
  trackedJobs: {},
  untrackJob: { jobId: "g:1" },
} satisfies Readonly<
  Record<
    (typeof agentCapabilities)[number]["contract"]["name"],
    Schema.JsonObject
  >
>;

const freeTools: ReadonlySet<string> = new Set([
  "boardStats",
  "getJob",
  "listJobs",
]);

describe("tool access over MCP", () => {
  it.effect.prop(
    "a caller may call a tool exactly when the tool is free or the account is Pro",
    {
      credential: Schema.Literals([
        "agentFree",
        "agentPro",
        "none",
        "oauthFree",
        "oauthPro",
      ]),
      tool: Schema.Literals(
        agentCapabilities.map(({ contract }) => contract.name)
      ),
    },
    ({ credential, tool }) =>
      Effect.gen(function* toolAccess() {
        const { send } = yield* fixture;
        const { authorization, holdsPro } = credentials[credential];

        const result = yield* client(send, authorization).tool(
          tool,
          toolArguments[tool]
        );

        const refused =
          result.isError === true &&
          [UNAUTHORIZED_MESSAGE, "Gate Change Pro"].some((refusal) =>
            textOf(result).includes(refusal)
          );

        expect(refused, textOf(result)).toBe(
          !(freeTools.has(tool) || holdsPro)
        );
      }).pipe(Effect.scoped)
  );
});
