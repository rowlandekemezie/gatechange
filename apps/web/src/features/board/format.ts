import { SITE_NAME, SourceName, SourceTerms } from "@rat-stack/core/contracts";
import type {
  CurrencyValue,
  JobDetailValue,
  ListedJobValue,
  SourceTermsValue,
} from "@rat-stack/core/contracts";
import { Option, pipe } from "effect";

import {
  ageChip,
  bandLabel,
  regionLabel,
  statedPayLabel,
} from "../../client/board/copy.js";
import { hasProSelection } from "../../client/board/filters.js";
import type { FiltersValue } from "../../client/board/filters.js";

export const whereOf = (job: JobDetailValue) =>
  job.location.length > 0 ? job.location : regionLabel(job.region);

export const payTagOf = (job: JobDetailValue): Option.Option<string> =>
  pipe(
    Option.fromNullishOr(job.enrichment?.salary),
    Option.map(bandLabel),
    Option.orElse(() =>
      Option.map(Option.fromNullishOr(job.salary), statedPayLabel)
    )
  );

const payFloor = (currency: CurrencyValue, amount: number) =>
  `${new Intl.NumberFormat("en-US", {
    currency,
    maximumFractionDigits: 0,
    notation: "compact",
    style: "currency",
  }).format(amount)}+`;

const CURRENCY_MARKS = new Map<string, CurrencyValue>([
  ["$", "USD"],
  ["CA$", "CAD"],
  ["C$", "CAD"],
  ["CAD", "CAD"],
  ["EUR", "EUR"],
  ["GBP", "GBP"],
  ["US$", "USD"],
  ["USD", "USD"],
  ["£", "GBP"],
  ["€", "EUR"],
]);

const UNITS = new Map([
  ["k", 1000],
  ["m", 1_000_000],
]);

const statedFloor = (salary: string) =>
  pipe(
    Option.fromNullishOr(
      /^(?<mark>CA\$|C\$|US\$|\$|USD|CAD|EUR|GBP|£|€)\s*(?<amount>\d[\d,]*(?:\.\d+)?)\s*(?<unit>[kKmM])?/u.exec(
        salary
      )?.groups
    ),
    Option.flatMap(({ amount = "", mark = "", unit = "" }) => {
      const floor =
        Number(amount.replaceAll(",", "")) *
        (UNITS.get(unit.toLowerCase()) ?? 1);

      return pipe(
        Option.fromNullishOr(CURRENCY_MARKS.get(mark)),
        Option.filter(() => floor >= 10_000),
        Option.map((currency) => payFloor(currency, floor))
      );
    }),
    Option.getOrElse(() => salary)
  );

export const rolePayOf = (job: ListedJobValue): Option.Option<string> =>
  pipe(
    Option.fromNullishOr(job.enrichment?.salary),
    Option.map((band) => payFloor(band.currency, band.min)),
    Option.orElse(() =>
      Option.map(Option.fromNullishOr(job.salary), (salary) =>
        statedFloor(statedPayLabel(salary))
      )
    )
  );

export const filterSummary = (filters: FiltersValue) =>
  [
    filters.roles.length === 1 ? "1 role" : `${filters.roles.length} roles`,
    filters.regionGroups.length === 1
      ? "1 place"
      : `${filters.regionGroups.length} places`,
    `last ${ageChip(filters.maxAgeDays)}`,
    ...(hasProSelection(filters) ? ["Pro filters"] : []),
  ].join(", ");

export const sourcesOf = (kind: SourceTermsValue["kind"]) =>
  SourceName.literals
    .map((source) => SourceTerms[source])
    .filter((terms) => terms.kind === kind);

const BRAND_SUFFIX = ` · ${SITE_NAME}`;

export const brandedTitle = (title: string) =>
  title === SITE_NAME || title.endsWith(BRAND_SUFFIX)
    ? title
    : `${title}${BRAND_SUFFIX}`;

export const UNTITLED_BOARD = "Engineering leadership roles";

export const boardTitleOf = (total: Option.Option<number>) =>
  Option.match(total, {
    onNone: () => UNTITLED_BOARD,
    onSome: (count) => `${count} engineering leadership roles`,
  });
