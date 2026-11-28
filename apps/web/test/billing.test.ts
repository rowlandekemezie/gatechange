import { describe, expect, it } from "@effect/vitest";
import {
  Account,
  FREE,
  ProEntitlement,
  SOURCE_REPOSITORY_URL,
} from "@rat-stack/core/contracts";
import type {
  MembershipValue,
  PlanOfferValue,
} from "@rat-stack/core/contracts";
import { Effect, Fiber, Option, Schema } from "effect";
import { renderToString } from "foldkit/experimental/server";
import { fromString } from "foldkit/url";

import { Message as AccountMessage } from "../src/client/account/message.js";
import { SessionState } from "../src/client/account/model.js";
import { application } from "../src/client/application.js";
import { restoredFromCache } from "../src/client/billing/command.js";
import { Message } from "../src/client/billing/message.js";
import {
  BillingAction,
  MembershipState,
  PlansState,
} from "../src/client/billing/model.js";
import type { ModelValue as BillingModelValue } from "../src/client/billing/model.js";
import { CHECKOUT_POLLS, init, update } from "../src/client/billing/update.js";
import { defaultFilters } from "../src/client/board/filters.js";
import { Message as BoardMessage } from "../src/client/board/message.js";
import { Preload } from "../src/client/board/model.js";
import {
  init as boardInit,
  update as boardUpdate,
} from "../src/client/board/update.js";
import { boardUrl, Route, routeOfUrl } from "../src/client/route.js";
import { edgeRouteOf } from "../src/edge-routes.js";
import { firstPeriodOffer, savingOf } from "../src/features/pricing/view.js";

const ORIGIN = "https://jobs.example";

const urlAt = (path: string) =>
  Option.getOrThrow(fromString(`${ORIGIN}${path}`));

const flags = { origin: ORIGIN, preload: Preload.Nothing() };

const ada = Schema.decodeSync(Account)({
  email: "ada@example.com",
  id: "user_ada",
  name: "Ada",
});

const free: MembershipValue = { entitlement: FREE, instantAlerts: false };

const pro: MembershipValue = {
  entitlement: ProEntitlement.make({
    periodEnd: Date.UTC(2026, 10, 18),
    plan: "Monthly",
    renews: true,
  }),
  instantAlerts: true,
};

const offers: readonly PlanOfferValue[] = [
  { amountCents: 500, interval: "week", intervalCount: 1, plan: "Weekly" },
  { amountCents: 1900, interval: "month", intervalCount: 1, plan: "Monthly" },
  { amountCents: 14_900, interval: "year", intervalCount: 1, plan: "Yearly" },
];

const commandNames = (step: {
  readonly commands?: readonly { readonly name: string }[];
}) => (step.commands ?? []).map((command) => command.name);

const loaded = (membership: MembershipValue): BillingModelValue => ({
  ...init().model,
  membership: MembershipState.Loaded({ membership }),
  plans: PlansState.Loaded({ plans: offers }),
});

const renderAs = (
  path: string,
  session: typeof SessionState.Type,
  membership: Option.Option<MembershipValue>,
  plans: readonly PlanOfferValue[] = offers
) =>
  renderToString(
    {
      ...application,
      init: (...args: Parameters<typeof application.init>) => {
        const started = application.init(...args);

        return {
          ...started,
          model: {
            ...started.model,
            account: { ...started.model.account, session },
            billing: {
              ...Option.match(membership, {
                onNone: () => started.model.billing,
                onSome: loaded,
              }),
              plans: PlansState.Loaded({ plans }),
            },
          },
        };
      },
    },
    { flags, url: `${ORIGIN}${path}` }
  ).pipe(Effect.map(({ html }) => html));

const textOf = (html: string) =>
  html.replaceAll(/<[^>]+>/gu, " ").replaceAll(/\s+/gu, " ");

describe("billing routes", () => {
  it("opens the pricing page, the post-checkout account page, and the salary filter from links", () => {
    const board = routeOfUrl(urlAt("/?salary=listed"));

    expect(Schema.is(Route.Pricing)(routeOfUrl(urlAt("/pricing")))).toBe(true);
    expect(routeOfUrl(urlAt("/account?checkout=done"))).toEqual(
      Route.Account({ notice: "CheckoutDone" })
    );
    expect(Schema.is(Route.Board)(board) && board.filters.salaryListed).toBe(
      true
    );
    expect(boardUrl({ ...defaultFilters, salaryListed: true })).toBe(
      "/?salary=listed"
    );
  });

  it("sends Stripe webhooks to the backend, never the page cache", () => {
    expect(edgeRouteOf("/webhooks/stripe")).toBe("backend");
    expect(edgeRouteOf("/pricing")).toBe("public");
  });
});

describe("billing updates", () => {
  it("fetches the plans on sale at start and keeps them once loaded", () => {
    const started = init();

    const fetched = update(
      started.model,
      Message.CompletedFetchPlans({ plans: offers })
    );

    expect(commandNames(started)).toEqual(["FetchPlans"]);
    expect(Schema.is(PlansState.Loading)(started.model.plans)).toBe(true);
    expect(fetched.model.plans).toEqual(PlansState.Loaded({ plans: offers }));
  });

  it("starts one checkout even when a plan is clicked twice", () => {
    const first = update(
      loaded(free),
      Message.ClickedChoosePlan({ plan: "Yearly" })
    );

    const second = update(
      first.model,
      Message.ClickedChoosePlan({ plan: "Yearly" })
    );

    expect(commandNames(first)).toEqual(["StartCheckout"]);
    expect(Schema.is(BillingAction.Redirecting)(first.model.action)).toBe(true);
    expect(commandNames(second)).toEqual([]);
  });

  it("opens one billing portal and never while another billing action runs", () => {
    const saving = update(
      loaded(pro),
      Message.ToggledInstantAlerts({ enabled: false })
    );

    const whileSaving = update(saving.model, Message.ClickedManageBilling());

    const first = update(loaded(pro), Message.ClickedManageBilling());
    const second = update(first.model, Message.ClickedManageBilling());

    expect(commandNames(whileSaving)).toEqual([]);
    expect(commandNames(first)).toEqual(["OpenBillingPortal"]);
    expect(commandNames(second)).toEqual([]);
  });

  it("lets a member choose a plan again after coming back from checkout with Back", () => {
    const leaving = update(
      loaded(free),
      Message.ClickedChoosePlan({ plan: "Monthly" })
    );

    const back = update(leaving.model, Message.ReturnedFromRedirect());

    const again = update(
      back.model,
      Message.ClickedChoosePlan({ plan: "Monthly" })
    );

    expect(back.model.action).toEqual(BillingAction.Idle());
    expect(commandNames(again)).toEqual(["StartCheckout"]);
  });

  it.effect(
    "notices only a page the browser restores from its back-forward cache",
    () =>
      Effect.gen(function* restore() {
        const page = new EventTarget();

        const show = (persisted: boolean) =>
          page.dispatchEvent(
            Object.assign(new Event("pageshow"), { persisted })
          );

        const waiting = yield* Effect.forkChild(restoredFromCache(page));
        yield* Effect.yieldNow;

        show(false);
        yield* Effect.yieldNow;
        const afterFreshLoad = waiting.pollUnsafe();

        show(true);
        yield* Fiber.join(waiting);

        expect(afterFreshLoad).toBeUndefined();
      })
  );

  it("keeps asking for the plan after checkout until Pro shows up, then stops", () => {
    const waiting = { ...loaded(free), pollsLeft: 2 };

    const stillFree = update(
      waiting,
      Message.CompletedFetchMembership({
        generation: 0,
        membership: Option.some(free),
      })
    );

    const nowPro = update(
      stillFree.model,
      Message.CompletedFetchMembership({
        generation: 0,
        membership: Option.some(pro),
      })
    );

    expect([commandNames(stillFree), stillFree.model.pollsLeft]).toEqual([
      ["PollMembership"],
      1,
    ]);
    expect([commandNames(nowPro), nowPro.model.pollsLeft]).toEqual([[], 0]);
  });

  it("gives up polling after the last try and keeps the plan it already showed", () => {
    const last = update(
      { ...loaded(free), pollsLeft: 1 },
      Message.CompletedFetchMembership({
        generation: 0,
        membership: Option.some(free),
      })
    );

    const failed = update(
      last.model,
      Message.CompletedFetchMembership({
        generation: 0,
        membership: Option.none(),
      })
    );

    expect(commandNames(last)).toEqual(["PollMembership"]);
    expect(failed.model.membership).toEqual(
      MembershipState.Loaded({ membership: free })
    );
    expect(failed.model.pollsLeft).toBe(0);
  });

  it("shows a refused action instead of failing silently", () => {
    const refused = update(
      loaded(free),
      Message.FailedBillingAction({
        generation: 0,
        message: "Instant alerts come with Pro.",
      })
    );

    expect(refused.model.action).toEqual(
      BillingAction.Problem({ message: "Instant alerts come with Pro." })
    );
  });

  it("asks for the plan once the session is known and polls after a checkout return", () => {
    const started = boardInit(flags, urlAt("/account?checkout=done"));

    const signedIn = boardUpdate(
      started.model,
      BoardMessage.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.some(ada),
        }),
      })
    );

    expect(started.model.billing.pollsLeft).toBe(CHECKOUT_POLLS);
    expect(commandNames(signedIn)).toContain("FetchMembership");
    expect(
      Schema.is(MembershipState.Loading)(signedIn.model.billing.membership)
    ).toBe(true);
  });

  it.each(["membership", "signout"] as const)(
    "clears every paid filter after confirmed %s loss without leaving the account page",
    (reason) => {
      const board = boardInit(flags, urlAt("/account")).model;

      const filters = {
        ...defaultFilters,
        salaryFloor: { amount: 200_000, currency: "USD" },
        salaryListed: true,
        seniorities: ["Director"],
      } as const;

      const before = {
        ...board,
        account: {
          ...board.account,
          session: SessionState.SignedIn({ account: ada }),
        },
        billing: loaded(pro),
        filters,
      };

      const lost = boardUpdate(
        before,
        reason === "membership"
          ? BoardMessage.GotBillingMessage({
              message: Message.CompletedFetchMembership({
                generation: 0,
                membership: Option.some(free),
              }),
            })
          : BoardMessage.GotAccountMessage({
              message: AccountMessage.CompletedFetchSession({
                account: Option.none(),
              }),
            })
      );

      expect(lost.model.filters).toEqual(defaultFilters);
      expect(lost.model.route).toEqual(before.route);
      expect(commandNames(lost)).toContain("FetchJobs");
      expect(commandNames(lost)).not.toContain("PushUrl");
      expect(commandNames(lost)).not.toContain("ReplaceUrl");
    }
  );

  it.each([
    { salaryListed: true },
    { salaryFloor: { amount: 200_000, currency: "CAD" } },
    { seniorities: ["Director"] },
  ] as const)(
    "refetches anonymous preloads when Pro is confirmed for %o",
    (refinement) => {
      const filters = { ...defaultFilters, ...refinement };

      const started = boardInit(
        {
          ...flags,
          preload: Preload.Board({
            filters,
            generatedAt: 1,
            jobs: [],
            stats: null,
            total: 0,
          }),
        },
        urlAt(boardUrl(filters))
      );

      const signedIn = boardUpdate(
        started.model,
        BoardMessage.GotAccountMessage({
          message: AccountMessage.CompletedFetchSession({
            account: Option.some(ada),
          }),
        })
      );

      const confirmed = boardUpdate(
        signedIn.model,
        BoardMessage.GotBillingMessage({
          message: Message.CompletedFetchMembership({
            generation: 0,
            membership: Option.some(pro),
          }),
        })
      );

      const repeated = boardUpdate(
        confirmed.model,
        BoardMessage.GotBillingMessage({
          message: Message.CompletedFetchMembership({
            generation: 0,
            membership: Option.some(pro),
          }),
        })
      );

      expect(commandNames(started)).not.toContain("FetchJobs");
      expect(commandNames(confirmed)).toContain("FetchJobs");
      expect(confirmed.model.generation).toBe(signedIn.model.generation + 1);
      expect(confirmed.model.filters).toEqual(filters);
      expect(commandNames(confirmed)).not.toContain("PushUrl");
      expect(commandNames(confirmed)).not.toContain("ReplaceUrl");
      expect(commandNames(repeated)).not.toContain("FetchJobs");
    }
  );

  it("preserves requested paid filters while membership is loading", () => {
    const board = boardInit(
      flags,
      urlAt("/?pay=200000&level=director&salary=listed")
    ).model;

    const before = {
      ...board,
      billing: {
        ...board.billing,
        membership: MembershipState.Loading(),
      },
    };

    const waiting = boardUpdate(
      before,
      BoardMessage.GotBillingMessage({
        message: Message.FailedBillingAction({
          generation: 0,
          message: "Try again.",
        }),
      })
    );

    expect(waiting.model.filters).toEqual(before.filters);
    expect(waiting.model.filters.salaryFloor).toEqual({
      amount: 200_000,
      currency: "USD",
    });
    expect(waiting.model.filters.salaryListed).toBe(true);
    expect(waiting.model.filters.seniorities).toEqual(["Director"]);
    expect(commandNames(waiting)).toEqual([]);
  });

  it("drops an instant alerts reply that lands after the member signs out", () => {
    const board = boardInit(flags, urlAt("/account")).model;

    const member = {
      ...board,
      account: {
        ...board.account,
        session: SessionState.SignedIn({ account: ada }),
      },
      billing: loaded(free),
    };

    const saving = boardUpdate(
      member,
      BoardMessage.GotBillingMessage({
        message: Message.ToggledInstantAlerts({ enabled: true }),
      })
    );

    const signedOut = boardUpdate(
      saving.model,
      BoardMessage.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.none(),
        }),
      })
    );

    const savedLate = boardUpdate(
      signedOut.model,
      BoardMessage.GotBillingMessage({
        message: Message.CompletedSetInstantAlerts({
          generation: 0,
          membership: pro,
        }),
      })
    ).model;

    const late = boardUpdate(
      savedLate,
      BoardMessage.GotBillingMessage({
        message: Message.FailedBillingAction({
          generation: 0,
          message: "Try again.",
        }),
      })
    ).model;

    expect(commandNames(saving)).toEqual(["SetInstantAlerts"]);
    expect(late.billing).toEqual(signedOut.model.billing);
    expect(Schema.is(MembershipState.Unknown)(late.billing.membership)).toBe(
      true
    );
    expect(late.billing.action).toEqual(BillingAction.Idle());
  });

  it("forgets the plan when a different member takes over the session", () => {
    const board = boardInit(flags, urlAt("/account")).model;

    const grace = Schema.decodeSync(Account)({
      email: "grace@example.com",
      id: "user_grace",
      name: "Grace",
    });

    const switched = boardUpdate(
      {
        ...board,
        account: {
          ...board.account,
          session: SessionState.SignedIn({ account: ada }),
        },
        billing: loaded(pro),
      },
      BoardMessage.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.some(grace),
        }),
      })
    );

    const adasReply = boardUpdate(
      switched.model,
      BoardMessage.GotBillingMessage({
        message: Message.CompletedFetchMembership({
          generation: 0,
          membership: Option.some(pro),
        }),
      })
    );

    expect(switched.model.billing.generation).toBe(1);
    expect(
      Schema.is(MembershipState.Loading)(switched.model.billing.membership)
    ).toBe(true);
    expect(commandNames(switched)).toContain("FetchMembership");
    expect(
      Schema.is(MembershipState.Loading)(adasReply.model.billing.membership)
    ).toBe(true);
  });

  it("forgets the plan when the member signs out", () => {
    const board = {
      ...boardInit(flags, urlAt("/")).model,
      billing: loaded(pro),
    };

    const signedOut = boardUpdate(
      {
        ...board,
        account: {
          ...board.account,
          session: SessionState.SignedIn({ account: ada }),
        },
      },
      BoardMessage.GotAccountMessage({
        message: AccountMessage.CompletedFetchSession({
          account: Option.none(),
        }),
      })
    );

    expect(signedOut.model.billing).toEqual({
      ...init().model,
      generation: 1,
      plans: PlansState.Loaded({ plans: offers }),
    });
  });
});

describe("billing pages", () => {
  it("saves against the dearest plan per day", () => {
    expect(offers.map((offer) => savingOf(offer, offers))).toEqual([
      { against: "Weekly", percent: 0 },
      { against: "Weekly", percent: 13 },
      { against: "Weekly", percent: 43 },
    ]);
  });

  it.effect(
    "shows each configured Pro plan with its interval to a signed-out visitor",
    () =>
      Effect.map(
        renderAs("/pricing", SessionState.SignedOut(), Option.none()),
        (html) => {
          const text = textOf(html);

          expect(text).toContain("$5 / week");
          expect(text).toContain("$19 / month");
          expect(text).toContain("$149 / year");
          expect(text).toContain("Save 13% against Weekly");
          expect(text).toContain("Salary floor and seniority filters");
          expect(text).not.toContain(
            "Salary floor and seniority filters coming soon"
          );
          expect(text).toContain("Company intel");
          expect(text).not.toContain("Company intel coming soon");
          expect(text.match(/Sign in to upgrade/gu)?.length).toBe(3);
        }
      )
  );

  it.effect(
    "renders a single weekly plan as five dollars a week with no plan picker",
    () =>
      Effect.gen(function* singlePlan() {
        const weeklyOnly: readonly PlanOfferValue[] = [
          {
            amountCents: 500,
            interval: "week",
            intervalCount: 1,
            plan: "Weekly",
          },
        ];

        const pages = [
          yield* renderAs(
            "/pricing",
            SessionState.SignedOut(),
            Option.none(),
            weeklyOnly
          ),
          yield* renderAs(
            "/pricing",
            SessionState.SignedIn({ account: ada }),
            Option.some(free),
            weeklyOnly
          ),
        ];

        const [visitor = "", member = ""] = pages.map(textOf);

        expect(visitor).toContain("Free");
        expect(visitor).toContain("Pro $5 / week");
        expect(visitor.match(/Cancel any time/gu)?.length).toBe(1);
        expect(visitor).toContain(
          "Instant alerts cover the job sources whose terms allow email alerts."
        );
        expect(visitor.match(/Sign in to upgrade/gu)?.length).toBe(1);
        expect(member).toContain("Pro $5 / week");
        expect(member).toContain("Upgrade to Pro");
        expect(member.match(/Cancel any time/gu)?.length).toBe(1);
        expect(pages.join(" ")).not.toMatch(/Save \d|Choose|plan-name/u);
      })
  );

  it.effect.each([
    ["sells a weekly plan", offers.slice(0, 1), "Pro $5 / week", true],
    ["sells no plans", [], "Pro Coming soon", false],
  ] as const)(
    "prices Free, Pro and Self-host on the home page when the site %s",
    ([, plans, proPrice, checkout]) =>
      Effect.map(
        renderAs("/", SessionState.SignedOut(), Option.none(), plans),
        (html) => {
          const text = textOf(html);

          expect(text).toContain("Free $0");
          expect(text).toContain(proPrice);
          expect(text).toContain("Self-host MIT");
          expect(html).toContain(
            `href="${SOURCE_REPOSITORY_URL}/blob/main/docs/self-host.md"`
          );
          expect(html.includes('href="/pricing">Get Pro</a>')).toBe(checkout);
          expect(html).toMatch(/<section [^>]*id="pricing"/u);
        }
      )
  );

  it.effect("keeps the configured case of a custom plan name", () =>
    Effect.map(
      renderAs(
        "/pricing",
        SessionState.SignedIn({ account: ada }),
        Option.some(free),
        [
          {
            amountCents: 500,
            interval: "week",
            intervalCount: 1,
            plan: "Founder",
          },
          {
            amountCents: 1500,
            interval: "month",
            intervalCount: 1,
            plan: "Monthly",
          },
        ]
      ),
      (html) => {
        const text = textOf(html);

        expect(text).toContain("Choose Founder");
        expect(text).toContain("against Founder");
      }
    )
  );

  it.effect(
    "tells pricing and home visitors the first month's price before the monthly price",
    () =>
      Effect.gen(function* firstMonth() {
        const introMonthly: readonly PlanOfferValue[] = [
          {
            amountCents: 799,
            firstPeriodCents: 499,
            interval: "month",
            intervalCount: 1,
            plan: "Monthly",
          },
        ];

        const pages = [
          yield* renderAs(
            "/pricing",
            SessionState.SignedIn({ account: ada }),
            Option.some(free),
            introMonthly
          ),
          yield* renderAs("/", SessionState.SignedOut(), Option.none(), [
            ...introMonthly,
          ]),
          yield* renderAs("/pricing", SessionState.SignedOut(), Option.none()),
        ];

        const [pricing = "", home = "", noIntro = ""] = pages.map(textOf);

        expect(pricing).toContain(
          "Pro $7.99 / month $4.99 for your first month, then $7.99 a month"
        );
        expect(pricing).toContain("Upgrade to Pro");
        expect(pricing).toContain(
          "A billing period that has started is not refunded"
        );
        expect(pricing).not.toMatch(/A week that has started/u);
        expect(home).toContain(
          "$4.99 for your first month, then $7.99 a month"
        );
        expect(noIntro).not.toContain("for your first");
      })
  );

  it("words a first period that spans several intervals", () => {
    expect(
      firstPeriodOffer({
        amountCents: 2000,
        firstPeriodCents: 1000,
        interval: "month",
        intervalCount: 3,
        plan: "Quarterly",
      })
    ).toEqual(
      Option.some("$10 for your first 3 months, then $20 every 3 months")
    );
  });

  it.effect(
    "says Pro is coming soon with no checkout when the site sells no plans",
    () =>
      Effect.map(
        renderAs(
          "/pricing",
          SessionState.SignedIn({ account: ada }),
          Option.some(free),
          []
        ),
        (html) => {
          const text = textOf(html);

          expect(text).toContain("Pro Coming soon");
          expect(text).not.toContain("not on sale");
          expect(text).not.toContain("Choose");
          expect(text).not.toContain("Stripe handles payment");
          expect(text).not.toContain("Upgrade");
          expect(html).not.toContain("plan-button");
        }
      )
  );

  it.effect(
    "drops the Pro upsell from a Free account when no plans are on sale",
    () =>
      Effect.map(
        renderAs(
          "/account",
          SessionState.SignedIn({ account: ada }),
          Option.some(free),
          []
        ),
        (html) => {
          const text = textOf(html);

          expect(text).toContain("You are on Free.");
          expect(text).not.toContain("Pro adds instant alerts");
        }
      )
  );

  it.effect(
    "keeps every role on the board and offers Pro when a Free member turns on the salary filter",
    () =>
      Effect.map(
        renderAs(
          "/?salary=listed",
          SessionState.SignedIn({ account: ada }),
          Option.some(free)
        ),
        (html) => {
          const text = textOf(html);

          expect(text).toContain("These selections are not applied on Free.");
          expect(text).toContain("See Pro plans");
        }
      )
  );

  it.effect(
    "offers Pro for salary-floor and seniority selections from a shared link",
    () =>
      Effect.map(
        renderAs(
          "/?pay=200000&level=director",
          SessionState.SignedIn({ account: ada }),
          Option.some(free)
        ),
        (html) => {
          expect(textOf(html)).toContain(
            "These selections are not applied on Free."
          );
          expect(textOf(html)).toContain("See Pro plans");
        }
      )
  );

  it.effect("badges a Pro member and drops the upgrade prompt", () =>
    Effect.map(
      renderAs(
        "/?salary=listed",
        SessionState.SignedIn({ account: ada }),
        Option.some(pro)
      ),
      (html) => {
        const text = textOf(html);

        expect(html).toContain('aria-label="Your plan: Pro"');
        expect(text).not.toContain("Salary filters come with Pro");
        expect(text).not.toContain("Upgrade");
      }
    )
  );

  it.effect(
    "shows a Pro member's renewal date, instant alerts and billing link",
    () =>
      Effect.map(
        renderAs(
          "/account",
          SessionState.SignedIn({ account: ada }),
          Option.some(pro)
        ),
        (html) => {
          const text = textOf(html);

          expect(text).toContain(
            "You have Pro Monthly. It renews on November 18, 2026."
          );
          expect(text).toContain("Instant alerts on");
          expect(text).toContain("Manage billing");
        }
      )
  );
});
