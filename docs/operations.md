# Operations

Maintainer notes for the production deployment of Gate Change, its persistent preview (UAT), and pull request previews. To run your own copy, follow [Run your own](../README.md#run-your-own) instead.

## CI and production deploys

Deploys run from GitHub Actions. Every pull request and push runs the full check, test and build. A push to `main` that passes deploys the `prod` stage and checks that the production site answers. The production host is `SITE_HOSTNAME` in `packages/core/src/site.ts`.

## One-time setup

1. Make sure the zones of `SITE_HOSTNAME` and every `SITE_REDIRECT_HOSTNAMES` entry (`packages/core/src/site.ts`) are on your Cloudflare account.
2. Create an `admin` Alchemy profile with your Cloudflare **Global API Key** (it must be allowed to create API tokens), and sign in to GitHub with `gh auth login`:

   ```sh
   pnpm alchemy profile create admin
   pnpm alchemy profile edit --profile admin --add Cloudflare
   ```

3. Limit `production` and `preview` to the `main` branch first, as described below. Then mint the CI tokens and write them into this repo's secrets:

   ```sh
   pnpm infra:ci-credentials --profile admin
   ```

   This creates three Cloudflare tokens and stores each on its own GitHub environment: `CLOUDFLARE_API_TOKEN` on `production`, `PREVIEW_CLOUDFLARE_API_TOKEN` on `preview`, and `PR_PREVIEW_CLOUDFLARE_API_TOKEN` on `pr-preview`, which it creates. `CLOUDFLARE_ACCOUNT_ID` stays a repository secret. Re-run it to rotate the tokens. It looks up the `gatechange.dev` zone id by name, so no id is stored in the repo, and it stops before minting anything if the zone is not on the account. Run it from a checkout that has this three-token stack. An older checkout writes only the repository-level token. It does not touch any other secret, so the preview OAuth secrets stay where they are. If the workflows on `main` still read a repository-level `CLOUDFLARE_API_TOKEN`, this command blanks it for their preview jobs, so keep that window short and land nothing during it.

   Limit both `production` and `preview` to the `main` branch in Settings > Environments. This is required for both, because a same-repository workflow on any branch can otherwise name either environment and read its secrets. The `preview` token holds account-wide D1, Queues, KV and R2 write, plus `Workers Routes Write` and `Zone Read` on the `gatechange.dev` zone, which it needs because the stage attaches `uat.gatechange.dev`. It has no DNS write and no other zone. `PR_PREVIEW_CLOUDFLARE_API_TOKEN` has no zone access. Do not limit `pr-preview`, because PR jobs run from pull request refs. Limiting `preview` ends manual CI runs from other branches.

   Do not add required reviewers. The branch rule is the control, and these steps do not depend on reviewers. Reviewers would make every deploy wait for approval, which contradicts the rule in `AGENTS.md` that a passing push to `main` deploys. GitHub's docs also limit them on private repositories to GitHub Enterprise, and branch rules to Pro, Team or Enterprise.

   Set `PREVIEW_BETTER_AUTH_SECRET` on `pr-preview`, because PR previews no longer read `preview`. GitHub cannot show a stored secret, so reuse the value from wherever you keep it, or set a new one of at least 32 characters. `POSTHOG_PROJECT_KEY` and `POSTHOG_REGION` are variables, not secrets, so set them on `pr-preview` only if PR previews should report analytics.

4. Push to `main`, or run the CI workflow by hand from the Actions tab.

## Deploy production from your machine

```sh
export ALCHEMY_PROFILE=<profile name>
pnpm infra:plan --stage prod
pnpm infra:deploy --stage prod
```

Alchemy creates the D1 database and applies `packages/job-store/migrations/`, deploys `JobsBackend` with its cron trigger, builds the Foldkit site, and attaches `SITE_HOSTNAME` as a Worker custom domain.

The board fills over the first few hours. Each cron run fetches up to 90 due feeds (`DEFAULT_FEEDS_PER_RUN` in `packages/core/src/feed.ts`), so the 1,116 feeds take about 13 runs.

## Production billing

Prod sells Pro by default, so the deploy also needs `PRO_PLANS`, a live Stripe key on the profile or in `STRIPE_API_KEY`, and an `rk_live_` key in `STRIPE_RESTRICTED_KEY`. Without `PRO_PLANS` it refuses to deploy rather than archive the live prices. Set `BILLING_ENABLED=false` to deploy prod without billing. In CI these come from the `production` environment's `PRO_PLANS` variable and `STRIPE_LIVE_API_KEY` and `STRIPE_LIVE_RESTRICTED_KEY` secrets.

Pro is sold through Stripe. Production billing needs these settings:

- `BILLING_ENABLED=true`.
- `PRO_PLANS`, a JSON array with one entry per Stripe Price. Production sells Monthly at $7.99 with a $4.99 first month, and keeps the archived Weekly plan for its subscribers: `[{"plan":"Weekly","amountCents":500,"interval":"week","onSale":false},{"plan":"Monthly","amountCents":799,"interval":"month","firstPeriodCents":499}]`.
- `STRIPE_RESTRICTED_KEY`, an `rk_live_` restricted key with write access to Checkout Sessions, Customers and the Customer portal only. The `prod` deploy refuses `BILLING_ENABLED` without it. Other stages accept only test keys.

Never drop or reprice a plan that has subscribers. To change a price, add a plan with a new name and set `onSale` to `false` on the old one. Existing subscribers renew on the archived price and keep Pro.

An optional `firstPeriodCents` sets the price of a plan's first billing period. It must be above 0 and below `amountCents`. The deploy makes a Stripe Coupon named `Pro<plan>FirstPeriodCoupon` for `amountCents - firstPeriodCents` off, once, and Checkout for that plan applies it. Stripe then bills the full price from the second period. The pricing page shows both prices. Changing `firstPeriodCents` replaces the coupon and does not change what current subscribers pay. Remove the field to end the offer. `.env.example` describes each variable in full.

## Persistent preview

`preview` deploys the same application code as production with separate Website and JobsBackend Workers, D1, queue, authentication sessions, and Stripe test resources. Its stable URL is <https://uat.gatechange.dev>, attached as a Worker custom domain to the existing `jobs-preview` Worker (`UAT_HOSTNAME` in `packages/core/src/site.ts`, `siteRouting` in `apps/infra/src/site-routing.ts`). Production keeps its own custom domains and defaults. Native Worker version preview URLs do not isolate this application's service bindings, queue consumers, and scheduled tasks.

The persistent `preview` stage uses these defaults; explicit environment configuration can override them. PR stages use the stricter rules below:

| Setting | `preview` | Other stages |
| --- | --- | --- |
| `BILLING_ENABLED` | `true`, test mode required | `true` on `prod`, live mode required, otherwise `false` |
| `PRO_PLANS` | The `preview` environment's `PRO_PLANS` variable in CI | The `production` environment's `PRO_PLANS` variable on `prod`, required; otherwise empty, so no Pro plans |
| `WORKERS_SUBDOMAIN` | `rowland-ekemezie` | Unset |
| `DIGEST_SITE_ORIGIN` | `https://uat.gatechange.dev` | Production origin |
| `ENRICHMENT_DAILY_NEURONS` | `0` | `29000` |
| `ENRICHMENT_SWEEP_LIMIT` | `0` | `8` on `prod`, otherwise `0` |
| `MAGIC_LINK_DAILY_SEND_LIMIT` | `10` | `900` |
| `DIGEST_DAILY_SEND_LIMIT` | `5` | `50` |
| `DIGEST_SENDS_PER_RUN` | `1` | `25` |

Preview retains ingestion and scheduled mail delivery. Its zero AI budgets prevent automatic model calls, including queued deliveries. Preview mail remains real email, so use test accounts you control. Production's default 950 sends plus preview's 15 leave 35 of the observed 1000-per-day account allowance. These separate D1 budgets are not an atomic cross-database account quota; other stages, callers, overrides, or a changed provider allowance can consume that room. Recheck the account allowance before increasing them. Preview sends use the existing verified sender domain, while login, job, billing, and unsubscribe links use the preview origin.

The `preview` GitHub environment must contain a unique `PREVIEW_BETTER_AUTH_SECRET` (at least 32 characters) and `PREVIEW_STRIPE_TEST_API_KEY` (`sk_test_` or `rk_test_`). Use a different auth secret from production. The preview job uses `PREVIEW_CLOUDFLARE_API_TOKEN`; it never substitutes production auth or Stripe secrets. OAuth stays off until the `preview` environment has `PREVIEW_GH_OAUTH_CLIENT_ID` and `PREVIEW_GH_OAUTH_CLIENT_SECRET`, or `PREVIEW_GOOGLE_CLIENT_ID` and `PREVIEW_GOOGLE_CLIENT_SECRET`, and the provider lists the UAT callback (`https://uat.gatechange.dev/api/auth/callback/github` or `/google`). Keep these four on the `preview` environment only, never at repository scope or on `pr-preview`, so the `main` branch rule covers them. GitHub cannot show a stored secret, so a value can only be set again from the provider or wherever you keep it. The preview job never reads the production OAuth secrets. With no `STRIPE_RESTRICTED_KEY` override, the Worker uses this test profile key for billing; choose a suitably scoped test key.

CI deploys both stages after a successful check on a push to `main`. A manual CI run deploys to persistent preview only, and with `preview` limited to `main` it runs from `main` only; select `preview_plan_only` to inspect the plan without deploying. Select `preview_parent_only` to bootstrap only the shared PR backend parent. Preview gets its own deployment concurrency group. It validates both preview secrets before profile creation, stores the Stripe test key through `alchemy profile edit --add Stripe --method stored --set apiKey=- --no-input` using stdin, plans, deploys, and checks the homepage, auth health, the old URL's redirect, and crawler exclusions. The checks retry for 5 minutes, because the first attach waits for a certificate. The profile lives in a private ephemeral `ALCHEMY_HOME` removed on success or failure. Only Alchemy profile/plan/deploy subprocesses use `CI=false`, because the pinned CLI otherwise ignores profiles; checks, tests, and builds retain CI behavior. No `STRIPE_API_KEY` environment fallback is used.

For a local deployment, configure a separate profile with the existing Cloudflare account and a Stripe **test** key. Set a unique `BETTER_AUTH_SECRET` through the declared local configuration before planning:

```sh
pnpm alchemy profile create preview
pnpm alchemy profile edit --profile preview --add Cloudflare
pnpm alchemy profile edit --profile preview --add Stripe
ALCHEMY_PROFILE=preview pnpm infra:plan --stage preview --no-input
ALCHEMY_PROFILE=preview pnpm infra:deploy --stage preview --yes --no-input
```

Review the plan before deploying: preview should create or update only its stage-owned resources, with its own D1 and queue, Stripe test objects and webhook, and no production-domain or production-database change. The `Website` must show an update, not a replacement, because PR previews use it as their parent. Keep credentials out of command arguments and logs. If running these Alchemy commands inside a CI environment, scope `CI=false` to those subprocesses so the stored Stripe profile can resolve.

Every non-production stage routes pages and static assets through the Worker so they receive `X-Robots-Tag: noindex`; production retains its selected Worker paths and direct asset serving. Preview disallows crawling in `robots.txt`, and has no sitemap entries. These crawler signals do not restrict access: the preview is public, and private account data still requires its own preview session. Indexing follows the stage (`SITE_INDEXING`), never the hostname, so `uat.gatechange.dev` stays closed.

The old URL, `https://jobs-preview.rowland-ekemezie.workers.dev`, answers with a redirect to the same path and query on `https://uat.gatechange.dev`: 301 for GET and HEAD, 308 for other methods. `/unsubscribe` and `/webhooks/stripe` are not redirected, so unsubscribe links in sent mail keep working. The `jobs-preview` Worker must keep its `workers.dev` subdomain, because PR previews are served from it. The rule matches that one hostname, so `pr-<number>-jobs-preview` hosts are untouched.

`uat.gatechange.dev` is same-site with `gatechange.dev`, unlike the old URL, so browsers send a `gatechange.dev` session cookie on requests that a UAT page makes to production. `isCrossSite` refuses those on `/rpc`, and better-auth refuses the UAT origin. Session cookies stay host-only: never set a cookie `Domain` or better-auth's `crossSubDomainCookies`, which would share them across both hosts. UAT runs real auth, so the auth secret must differ from production's.

## Pull request previews

Same-repository PRs labelled `preview` deploy after the full CI gate passes. Adding the label deploys a PR that is already open. Keep the label until the PR closes, because the clean-up workflow only removes previews from labelled PRs. Each labelled PR gets stable [Cloudflare native Worker Previews](https://developers.cloudflare.com/workers/previews/) for Website and JobsBackend. Website uses the persistent preview Website as its parent. Backend Previews use one shared `jobs-pr-backend` parent. The frontend URL is `https://pr-<number>-jobs-preview.rowland-ekemezie.workers.dev`. GitHub shows it in deployments and in one bot comment updated after each successful deployment, with the deployed commit. Fork PRs run CI without deployment credentials.

PR code uses the persistent preview D1 and queue bindings, never production data. That holds for the bindings the stack chooses, not for the credential. `PR_PREVIEW_CLOUDFLARE_API_TOKEN` has no direct D1, Queues, KV, R2, DNS, routes or log access, but it shares the account with production, and Alchemy's state store requires Workers Scripts and Secrets Store write. A workflow running unreviewed branch code with that token can still change production Workers and read stage state. Only a separate Cloudflare account for previews closes that. Cloudflare does not automatically isolate D1 data per Preview; shared preview accounts and edits are visible across PRs. Only the persistent preview owns migrations, ingestion, queue consumption and scheduled delivery. Schema changes that cannot coexist with the shared preview schema need a separate data migration plan. PRs cannot enable Checkout, scheduled mail or AI spend; test Stripe Checkout on the persistent preview.

[Service bindings reach the parent's normal deployment](https://developers.cloudflare.com/workers/previews/resources/), so Website forwards to its matching backend Preview over HTTPS. A per-PR credential protects that endpoint before application routing. The backend restores the exact configured PR website origin for auth and reports its PR stage in the smoke test. Preview credentials remain server-side. The shared backend parent serves only a denial response and enables preview routing while its stable public URL stays disabled. Its historical versions contain no application endpoints. This leaves the existing preview backend and its historical versions private. `PREVIEW_BETTER_AUTH_SECRET` on the `pr-preview` environment supplies both auth and a separately derived transport credential; no extra GitHub secrets are needed.

Closing or merging a PR removes only its two native Previews through Alchemy, retires the deployment link and updates the comment. Cleanup runs trusted base code, shares the PR deployment lock and validates the `pr-N` stage and refuses cleanup unless its state contains only Website, JobsBackend and stack outputs. The persistent preview Workers, shared backend parent, D1, queue and production resources remain owned by their existing stages. Deployment checks the current PR state before writing, so a completed CI run cannot recreate a closed PR's preview.

## Search visibility and public information

The homepage, pricing, job, company, role and information pages render HTML at the edge using the same Foldkit program as the browser. The homepage preloads one bounded page of public listings. It does not forward a visitor's credentials to the backend. Account pages remain private and are never server-rendered or shared in the page cache.

Filtered homepage URLs preserve the selected filters for sharing and browser history, but carry `noindex` and `private, no-store`. The unfiltered homepage and curated job/company/role pages remain the discovery paths. The sitemap lists the homepage, static pages, company pages and role hubs, but not single jobs. Job pages last 30 days or less and hold only a title, company, location and outbound link, so the sitemap's 2,422 job URLs led Google to leave 3,496 of 3,514 discovered URLs uncrawled (Search Console, 2026-11-20). Crawlers still reach job pages through company and role links. A sitemap fetch does not imply that Google or Bing has indexed its entries. Each dated entry carries the first sighting of its newest listing, never a feed's last successful observation, because a re-sighting is not a content change.

To measure indexing, use an owner-verified [Google Search Console](https://search.google.com/search-console) and [Bing Webmaster Tools](https://www.bing.com/webmasters/) property for the production origin. Submit `/sitemap.xml` and inspect the homepage, one current job, one company and one role URL. Check the rendered content, selected canonical and indexing status. Verify an arbitrary filtered homepage is excluded and preview remains excluded. Property verification requires access to the owner's search accounts; it is separate from deployment smoke tests.

Public `/about`, `/privacy`, `/terms` and `/contact` pages describe coverage, data handling and support. Account deletion is currently a manual support request, with a link from the account page. It is not an automated deletion flow or subscription cancellation. Google for Jobs markup remains subject to source permission and complete, accurate job data; public-page rendering does not relax those requirements.

## Product analytics

The board sends product events to PostHog through the `/ingest` proxy. Analytics stay off when the stage has no `POSTHOG_PROJECT_KEY`, and a browser that sends Do Not Track or Global Privacy Control sends nothing. Browser analytics run only where the web Worker adds the `posthog-key` meta tag, and it adds it only when Cloudflare's `request.cf` places the visitor in the US, or in Canada with a known region other than Quebec (`analyticsAllowedFor` in `apps/web/src/server/analytics.ts`). A request that sends `DNT: 1` or `Sec-GPC: 1` gets no tag either, which is how the deploy smoke test still sees the shared, edge-cached page. The EU, EEA, UK, Switzerland, Quebec, every other country and any unknown location get no tag, so the client never starts: no device reads, no storage, no events. The check uses the IP location, so a visitor on a VPN is placed where the VPN exits. A page that carries the tag is sent with `cache-control: private, max-age=0`, or keeps `private, no-store` when it already had it, so no shared proxy hands one visitor's tagged page to another; the Workers edge cache stores the page before the tag is added. Server-side events are sent whatever the location: `signup_completed`, `signin_completed` and `email_unsubscribed` skip requests that send DNT or GPC, `subscription_activated` comes from the Stripe webhook and is always sent, and `mcp_tool_called` and `digest_sent` use the fixed id `jobs-api`. Analytics set no cookie. The client keeps a random anonymous id and a `$session_id` in the tab's `sessionStorage` under `gatechange:analytics-visit`, so reloads and navigation in one tab stay one visit. A new `$session_id` starts after 30 idle minutes, checked on every event, and sign-out writes a new anonymous id and session id at once. Closing the tab ends it, and a new tab gets a new id, so anonymous ids count visits, not people, and dashboard labels say visits. Each event carries `$device_type`, `$browser` and `$os` parsed from the user agent, and hiding the tab after a page view sends one `$pageleave`, with the request started synchronously so it survives the page unloading, so PostHog Web analytics can measure session length and bounce. Events from before December 2026 have one session per page load.

The client also stays off on any page that is not https, except on `localhost`, where local stages run over http, and for an automated renderer that seeds its random numbers, so every id it makes ends in `-772e-84d9-91a3b005d5fc`. Dashboards apply the same two exclusions in `SITE_SCOPE`, because events from before the client change stay in PostHog. To rename a managed insight, set `formerName` so `pnpm posthog:dashboards` renames it in place instead of adding a second tile.

Browser events wait in memory until the session check answers, so a signed-in visitor's first page view carries the account id and an anonymous visitor's carries the random id. If the tab hides first, the events leave as anonymous, and `$identify` merges them if the session answer arrives while the page is still alive. A visitor who closes the tab before the session answer stays anonymous for that page load.

Properties never carry an email, a token, a search string, or a job title. Use counts, lengths, booleans, and enums. Every browser event also has `$pathname`, `$current_url` without the query string, `$session_id`, `$process_person_profile`, the campaign parameters, and the referrer origin.

| Event | Side | Fires when | Properties | Source |
| --- | --- | --- | --- | --- |
| `$pageview` | browser | A route changes, or a visit lands | `route` | `routeEvents`, `events.ts` |
| `$identify` | browser | A visitor signs in after their events already left as anonymous. A reload of a signed-in page sends none | `$anon_distinct_id` | `handle`, `client.ts` |
| `agents_section_viewed` | browser | The `#agents` section scrolls into view | none | `IntersectionObserver`, `client.ts` |
| `apply_clicked` | browser | A click on an apply link | `source`: `board_row`, `job_page` | `applySourceOf`, `client.ts` |
| `checkout_started` | browser | `ClickedChoosePlan` | `plan` | `billingEvents`, `events.ts` |
| `filter_changed` | browser | A filter control changes | `filter`: enum | `FILTERS`, `events.ts` |
| `job_applied` | browser | A job is marked or moved to Applied | none | `messageEvents`, `events.ts` |
| `job_opened` | browser | A job page is entered | none | `routeEvents`, `events.ts` |
| `job_saved` | browser | A job is marked Saved | none | `messageEvents`, `events.ts` |
| `pricing_viewed` | browser | The pricing page is entered | none | `routeEvents`, `events.ts` |
| `search_submitted` | browser | A search is submitted | `query_length` | `messageEvents`, `events.ts` |
| `show_more` | browser | `ClickedLoadMore` | none | `messageEvents`, `events.ts` |
| `signup_started` | browser | A sign-in is submitted or a social provider is chosen | `method` | `accountEvents`, `events.ts` |
| `saved_search_created` | browser | `CompletedSaveSearch` with outcome `Saved` | none | `savedSearchEvents`, `events.ts` |
| `instant_alerts_changed` | browser | `CompletedSetInstantAlerts`, the server-confirmed value | `enabled`: boolean | `billingEvents`, `events.ts` |
| `agent_token_created` | browser | `CompletedIssueToken` | none | `agentTokenEvents`, `events.ts` |
| `agent_token_revoked` | browser | `CompletedRevokeToken` with `ok` true | none | `agentTokenEvents`, `events.ts` |
| `search_no_results` | browser | The board settles on zero results, from a fetch, an empty selection, or a served landing page | `query_length`, `filter_count`, `empty_selection`: true when no role or no region is selected, with no fetch | `emptyBoardEvents`, `events.ts` |
| `job_not_found` | browser | A job page settles as missing, from a served landing page or an in-app fetch | none | `missingJobEvents`, `events.ts` |
| `listing_not_found` | browser | A company or role page settles with zero jobs, from a served landing page or an in-app fetch | `kind`: `company`, `role` | `emptyListingEvents`, `events.ts` |
| `read_rate_limited` | browser | A `/rpc` request answers 429 in a real browser. One event per request | none | `checkedHttp`, `board/queries.ts` |
| `mcp_tool_called` | server | An MCP `tools/call` completes | `tool` | `trackedMcpHttp`, `apps/api/src/worker.ts` |
| `subscription_activated` | server | Stripe links a customer. Sent as the account, with a person profile | none | `stripeWebhook`, `apps/api/src/worker.ts` |
| `signup_completed` | server | better-auth creates an account, from a magic link or a social callback. Sent as the account, with no person profile, unless the request carries `DNT: 1` or `Sec-GPC: 1` | `method`: `email`, `github`, `google` | `milestoneEvent`, `apps/api/src/analytics.ts` |
| `signin_completed` | server | better-auth creates a session, for a new or a returning account. Same identity and privacy rules as `signup_completed` | `method` | `milestoneEvent`, `apps/api/src/analytics.ts` |
| `digest_sent` | server | The digest cron sent at least one email. Sent as `jobs-api` | `count` | digest cron, `apps/api/src/worker.ts` |
| `email_unsubscribed` | server | A `POST /unsubscribe` succeeds, unless the request carries `DNT: 1` or `Sec-GPC: 1`. Sent as the account, with no person profile. A repeat POST sends it again | none | `unsubscribe`, `apps/api/src/worker.ts` |

Add a browser event to `AnalyticsEvent` and `eventNames` in `apps/web/src/client/analytics/events.ts`. Add a server event to `ServerEvent` in `apps/api/src/analytics.ts`, and honor `privacySignalled` when a browser made the request. To check events on a stage, use the `analytics-*` scenarios in the verify skill. They add a stub key in the browser and answer `/ingest` themselves, so no event reaches PostHog.

## Sign-in email budget

Sign-in links and digests share one Email Sending quota for the Cloudflare account. Cloudflare publishes no number for it. Its limits page says new accounts start on a conservative daily quota that changes with sending reputation, and it does not say when the quota resets. The 1,000 a day in this repo is an observed figure, so recheck it in the Cloudflare dashboard before you raise a budget.

Production admits 900 sign-in links and 50 digests, and preview admits 10 and 5. These counters are separate and reset on different schedules: sign-in at midnight UTC, digests over a rolling 24 hours.

To see when the budget runs out, search Workers Logs for these two messages:

| Message | Meaning | Action |
| --- | --- | --- |
| `magic link site budget reached` | The app refused a send. The logged key names the budget: `magic-link-new:<date>` or `magic-link-global:<date>`. | Check for abuse in the `magic-link-global` row of `rateLimit`. Sign-in by email returns at midnight UTC. |
| `magic link send failed` with `causeCode` `E_DAILY_LIMIT_EXCEEDED` | Cloudflare refused the send, so the real quota is below the budget. | Lower `MAGIC_LINK_DAILY_SEND_LIMIT`, or request a higher limit from Cloudflare. |

Neither message pages anyone until you add a Workers Logs alert for it.

## Workers plan

Workers Paid ($5 a month) is recommended. Workers Free limits each cron run to 50 subrequests and 10 ms of CPU, which is not enough to parse the default 90 job boards a run. On Free, deploy with `INGEST_FEEDS_PER_RUN=8` in `.env.local` (or the shell) so each run stays inside those limits.
