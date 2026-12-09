import {
  ACCOUNT_PATH,
  currencies,
  returnPathOf,
  RoleLevel,
  roleLevels,
  seniorities,
  RegionGroup,
  regionGroups,
} from "@rat-stack/core/contracts";
import {
  Effect,
  Option,
  pipe,
  Result,
  Schema,
  SchemaIssue,
  SchemaTransformation,
} from "effect";
import { Base64Url } from "effect/encoding";
import {
  defineRouteUnion,
  literal,
  mapTo,
  oneOf,
  parseUrlWithFallback,
  query,
  root,
  schemaSegment,
  slash,
} from "foldkit/route";
import type { Url } from "foldkit/url";

import {
  BoardQuery,
  filtersOfQuery,
  fromSlug,
  queryOfFilters,
  SALARY_LISTED,
  slugOf,
} from "./board/board-query.js";
import type { BoardQueryValue } from "./board/board-query.js";
import {
  ageWindows,
  defaultFilters,
  Filters,
  salarySteps,
  SEARCH_LENGTH,
  Sort,
} from "./board/filters.js";
import type { FiltersValue } from "./board/filters.js";

export const AccountNotice = Schema.Literals([
  "None",
  "LinkRefused",
  "SignInFailed",
  "CheckoutDone",
]);

export type AccountNoticeValue = typeof AccountNotice.Type;

export const InformationPage = Schema.Literals([
  "About",
  "Privacy",
  "Terms",
  "Contact",
]);

export type InformationPageValue = typeof InformationPage.Type;

export const CompanySlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
);

export const Route = defineRouteUnion({
  Account: { notice: AccountNotice },
  Board: { filters: Filters },
  Company: { slug: CompanySlug },
  ConfirmSignIn: { next: Schema.String, token: Schema.String },
  Connect: {},
  Information: { page: InformationPage },
  Job: { id: Schema.NonEmptyString },
  NotFound: {},
  Pricing: {},
  Role: { place: RegionGroup, role: RoleLevel },
  Shortlist: {},
});

export type RouteValue = typeof Route.Type;

const slugSegment = <A extends string>(
  values: readonly A[],
  expected: string
) =>
  Schema.String.pipe(
    Schema.decodeTo(
      Schema.Literals(values),
      SchemaTransformation.transformEffect({
        decode: (segment, options) =>
          Effect.fromOption(fromSlug(values)(segment)).pipe(
            Effect.mapError(
              () => new SchemaIssue.InvalidValue({ expected }, segment, options)
            )
          ),
        encode: (value) => Effect.succeed(slugOf(value)),
      })
    )
  );

const CHECKOUT_DONE = "done";

const BoardParams = BoardQuery.pipe(
  Schema.decodeTo(
    Schema.Struct({ filters: Filters }),
    SchemaTransformation.transform({
      decode: (params) => ({ filters: filtersOfQuery(params) }),
      encode: ({ filters }) => queryOfFilters(filters),
    })
  )
);

const idOfSegment = (segment: string) =>
  pipe(
    Result.getSuccess(Base64Url.decodeString(segment)),
    Option.filter((id) => Base64Url.encode(id) === segment)
  );

const JobIdSegment = Schema.String.pipe(
  Schema.decodeTo(
    Schema.NonEmptyString,
    SchemaTransformation.transformEffect({
      decode: (segment, options) =>
        Effect.fromOption(idOfSegment(segment)).pipe(
          Effect.mapError(
            () =>
              new SchemaIssue.InvalidValue(
                { expected: "a canonical unpadded base64url job id" },
                segment,
                options
              )
          )
        ),
      encode: (id) => Effect.succeed(Base64Url.encode(id)),
    })
  )
);

export const boardRouter = pipe(root, query(BoardParams), mapTo(Route.Board));

const refusedLinkErrors = new Set([
  "INVALID_TOKEN",
  "EXPIRED_TOKEN",
  "ATTEMPTS_EXCEEDED",
]);

const noticeOfParams = ({
  checkout,
  error,
}: {
  readonly checkout?: string;
  readonly error?: string;
}): AccountNoticeValue => {
  if (error !== undefined) {
    return refusedLinkErrors.has(error) ? "LinkRefused" : "SignInFailed";
  }

  return checkout === CHECKOUT_DONE ? "CheckoutDone" : "None";
};

const paramsOfNotice = {
  CheckoutDone: { checkout: CHECKOUT_DONE },
  LinkRefused: { error: "INVALID_TOKEN" },
  None: {},
  SignInFailed: { error: "SIGN_IN_FAILED" },
} as const;

const AccountParams = Schema.Struct({
  checkout: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
}).pipe(
  Schema.decodeTo(
    Schema.Struct({ notice: AccountNotice }),
    SchemaTransformation.transform({
      decode: (params) => ({ notice: noticeOfParams(params) }),
      encode: ({ notice }) => paramsOfNotice[notice],
    })
  )
);

export const accountRouter = pipe(
  literal("account"),
  query(AccountParams),
  mapTo(Route.Account)
);

const ConfirmParams = Schema.Struct({
  next: Schema.optionalKey(Schema.String),
  token: Schema.String,
}).pipe(
  Schema.decodeTo(
    Schema.Struct({ next: Schema.String, token: Schema.String }),
    SchemaTransformation.transform({
      decode: ({ next, token }) => ({ next: returnPathOf(next), token }),
      encode: ({ next, token }) =>
        next === ACCOUNT_PATH ? { token } : { next, token },
    })
  )
);

export const confirmSignInRouter = pipe(
  literal("account"),
  slash(literal("confirm")),
  query(ConfirmParams),
  mapTo(Route.ConfirmSignIn)
);

export const connectRouter = pipe(
  literal("account"),
  slash(literal("connect")),
  mapTo(Route.Connect)
);

export const pricingRouter = pipe(literal("pricing"), mapTo(Route.Pricing));

const informationRoutes = {
  About: pipe(
    literal("about"),
    mapTo({ make: () => Route.Information({ page: "About" }) })
  ),
  Contact: pipe(
    literal("contact"),
    mapTo({ make: () => Route.Information({ page: "Contact" }) })
  ),
  Privacy: pipe(
    literal("privacy"),
    mapTo({ make: () => Route.Information({ page: "Privacy" }) })
  ),
  Terms: pipe(
    literal("terms"),
    mapTo({ make: () => Route.Information({ page: "Terms" }) })
  ),
};

export const informationRouter = (page: InformationPageValue) =>
  informationRoutes[page]({ page });

export const shortlistRouter = pipe(
  literal("shortlist"),
  mapTo(Route.Shortlist)
);

export const jobRouter = pipe(
  literal("jobs"),
  slash(schemaSegment("id", JobIdSegment)),
  mapTo(Route.Job)
);

export const companyRouter = pipe(
  literal("companies"),
  slash(schemaSegment("slug", CompanySlug)),
  mapTo(Route.Company)
);

export const roleRouter = pipe(
  literal("roles"),
  slash(schemaSegment("role", slugSegment(roleLevels, "a role level slug"))),
  slash(schemaSegment("place", slugSegment(regionGroups, "a place slug"))),
  mapTo(Route.Role)
);

export const routeOfUrl = parseUrlWithFallback(
  oneOf(
    jobRouter,
    companyRouter,
    roleRouter,
    informationRoutes.About,
    informationRoutes.Contact,
    informationRoutes.Privacy,
    informationRoutes.Terms,
    pricingRouter,
    shortlistRouter,
    confirmSignInRouter,
    connectRouter,
    accountRouter,
    boardRouter
  ),
  { make: () => Route.NotFound() }
);

export const boardUrl = (filters: FiltersValue) => boardRouter({ filters });

const isOneOf = (values: readonly (string | number)[]) => (raw: string) =>
  Option.isSome(fromSlug(values)(raw));

const isListOf = (values: readonly (string | number)[]) => (raw: string) =>
  raw === "" || raw.split(",").every(isOneOf(values));

const boardParamChecks: Readonly<
  Record<keyof BoardQueryValue, (raw: string) => boolean>
> = {
  age: isOneOf(ageWindows),
  currency: isOneOf(currencies),
  level: isListOf(seniorities),
  pay: isOneOf(salarySteps),
  place: isListOf(regionGroups),
  q: (raw) => raw.length <= SEARCH_LENGTH,
  role: isListOf(roleLevels),
  salary: (raw) => raw === SALARY_LISTED,
  sort: isOneOf(Sort.literals),
};

const isBoardParam = (name: string): name is keyof BoardQueryValue =>
  Object.hasOwn(boardParamChecks, name);

export const cacheableBoardPathOf = (
  search: URLSearchParams,
  filters: FiltersValue
): Option.Option<string> => {
  const names = [...search.keys()];

  const recognized =
    names.length === new Set(names).size &&
    [...search].every(
      ([name, raw]) => isBoardParam(name) && boardParamChecks[name](raw)
    );

  const path = boardUrl(filters);

  return recognized && path !== boardUrl(defaultFilters)
    ? Option.some(path)
    : Option.none();
};

export const canonicalPathOf = (route: RouteValue) =>
  Route.match<Option.Option<string>>(route, {
    Account: () => Option.none(),
    Board: ({ filters }) => Option.some(boardUrl(filters)),
    Company: ({ slug }) => Option.some(companyRouter({ slug })),
    ConfirmSignIn: () => Option.none(),
    Connect: () => Option.none(),
    Information: ({ page }) => Option.some(informationRouter(page)),
    Job: ({ id }) => Option.some(jobRouter({ id })),
    NotFound: () => Option.none(),
    Pricing: () => Option.some(pricingRouter()),
    Role: ({ place, role }) => Option.some(roleRouter({ place, role })),
    Shortlist: () => Option.none(),
  });

export const addressOf = (url: Url) =>
  Option.match(url.search, {
    onNone: () => url.pathname,
    onSome: (search) => `${url.pathname}?${search}`,
  });
