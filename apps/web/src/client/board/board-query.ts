import {
  currencies,
  roleLevels,
  seniorities,
  regionGroups,
} from "@rat-stack/core/contracts";
import { Array, Equivalence, Option, pipe, Schema } from "effect";
import type { Types } from "effect";

import {
  ageWindows,
  DEFAULT_PAY_CURRENCY,
  defaultFilters,
  inOrderOf,
  salarySteps,
  Sort,
} from "./filters.js";
import type { FiltersValue, PayFloorValue } from "./filters.js";

export const slugOf = (value: string | number) =>
  String(value)
    .replaceAll(/(?<=[a-z])(?=[A-Z])/gu, "-")
    .toLowerCase();

export const fromSlug =
  <A extends string | number>(values: readonly A[]) =>
  (slug: string): Option.Option<A> =>
    Array.findFirst(values, (value) => slugOf(value) === slug);

export const listParam = <A extends string | number>(
  values: readonly A[],
  fallback: readonly A[],
  raw: string | undefined
): readonly A[] => {
  if (raw === undefined) {
    return fallback;
  }

  if (raw === "") {
    return [];
  }

  const parsed = inOrderOf(
    values,
    Array.getSomes(pipe(raw.split(","), Array.map(fromSlug(values))))
  );

  return Array.isReadonlyArrayEmpty(parsed) ? fallback : parsed;
};

export const oneParam = <A extends string | number>(
  values: readonly A[],
  fallback: A,
  raw: string | undefined
): A =>
  raw === undefined
    ? fallback
    : Option.getOrElse(fromSlug(values)(raw), () => fallback);

export const SALARY_LISTED = "listed";

export const BoardQuery = Schema.Struct({
  age: Schema.optionalKey(Schema.String),
  currency: Schema.optionalKey(Schema.String),
  level: Schema.optionalKey(Schema.String),
  pay: Schema.optionalKey(Schema.String),
  place: Schema.optionalKey(Schema.String),
  q: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.String),
  salary: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(Schema.String),
});

export type BoardQueryValue = typeof BoardQuery.Type;

export const sameList = <A>(left: readonly A[], right: readonly A[]) =>
  Array.makeEquivalence(Equivalence.strictEqual<A>())(left, right);

export const payFloorOf = (params: BoardQueryValue): PayFloorValue | null =>
  pipe(
    Option.fromUndefinedOr(params.pay),
    Option.flatMap(fromSlug(salarySteps)),
    Option.map((amount) => ({
      amount,
      currency: oneParam(currencies, DEFAULT_PAY_CURRENCY, params.currency),
    })),
    Option.getOrNull
  );

export const filtersOfQuery = (params: BoardQueryValue): FiltersValue => ({
  maxAgeDays: oneParam(ageWindows, defaultFilters.maxAgeDays, params.age),
  regionGroups: listParam(
    regionGroups,
    defaultFilters.regionGroups,
    params.place
  ),
  roles: listParam(roleLevels, defaultFilters.roles, params.role),
  salaryFloor: payFloorOf(params),
  salaryListed: params.salary === SALARY_LISTED,
  search: params.q ?? defaultFilters.search,
  seniorities: listParam(seniorities, defaultFilters.seniorities, params.level),
  sort: oneParam(Sort.literals, defaultFilters.sort, params.sort),
});

export const queryOfFilters = (filters: FiltersValue): BoardQueryValue => {
  const params: Types.Mutable<BoardQueryValue> = {};

  if (filters.maxAgeDays !== defaultFilters.maxAgeDays) {
    params.age = slugOf(filters.maxAgeDays);
  }

  if (!sameList(filters.regionGroups, defaultFilters.regionGroups)) {
    params.place = filters.regionGroups.map(slugOf).join(",");
  }

  if (filters.salaryFloor !== null) {
    params.pay = slugOf(filters.salaryFloor.amount);

    if (filters.salaryFloor.currency !== DEFAULT_PAY_CURRENCY) {
      params.currency = slugOf(filters.salaryFloor.currency);
    }
  }

  if (!sameList(filters.seniorities, defaultFilters.seniorities)) {
    params.level = filters.seniorities.map(slugOf).join(",");
  }

  if (filters.search !== defaultFilters.search) {
    params.q = filters.search;
  }

  if (!sameList(filters.roles, defaultFilters.roles)) {
    params.role = filters.roles.map(slugOf).join(",");
  }

  if (filters.salaryListed) {
    params.salary = SALARY_LISTED;
  }

  if (filters.sort !== defaultFilters.sort) {
    params.sort = slugOf(filters.sort);
  }

  return params;
};
