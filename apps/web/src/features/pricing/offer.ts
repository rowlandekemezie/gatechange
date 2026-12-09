import type { PlanOfferValue } from "@rat-stack/core/contracts";
import { Option } from "effect";

export const dollars = (cents: number) =>
  `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;

export const cadenceOf = ({ interval, intervalCount }: PlanOfferValue) =>
  intervalCount === 1 ? interval : `${intervalCount} ${interval}s`;

const everyPeriod = (offer: PlanOfferValue) =>
  offer.intervalCount === 1
    ? `a ${offer.interval}`
    : `every ${cadenceOf(offer)}`;

export const firstPeriodOffer = (offer: PlanOfferValue) =>
  Option.map(
    Option.fromNullishOr(offer.firstPeriodCents),
    (cents) =>
      `${dollars(cents)} for your first ${cadenceOf(offer)}, then ${dollars(offer.amountCents)} ${everyPeriod(offer)}`
  );
