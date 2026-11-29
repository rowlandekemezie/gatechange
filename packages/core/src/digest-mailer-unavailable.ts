import { Schema } from "effect";

export const MailDelivery = Schema.Literals([
  "QuotaExhausted",
  "Refused",
  "Unknown",
]);

export type MailDeliveryValue = typeof MailDelivery.Type;

export const provedNotSent = (delivery: MailDeliveryValue) =>
  delivery !== "Unknown";

export class DigestMailerUnavailable extends Schema.TaggedError<DigestMailerUnavailable>()(
  "DigestMailerUnavailable",
  { delivery: MailDelivery, message: Schema.String }
) {}
