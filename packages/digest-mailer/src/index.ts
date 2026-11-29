import { DigestMailer, DigestMailerUnavailable } from "@rat-stack/core";
import type { MailDeliveryValue } from "@rat-stack/core";
import { Effect, Predicate } from "effect";
import type { Redacted } from "effect";

import { digestEmail } from "./digest-email.js";
import type { DigestEmail } from "./digest-email.js";
import { unsubscribeToken } from "./unsubscribe-token.js";

export {
  digestEmail,
  jobLink,
  UNSUBSCRIBE_PATH,
  unsubscribeLink,
} from "./digest-email.js";

export type { DigestEmail, DigestLinks } from "./digest-email.js";

export { unsubscribePage } from "./unsubscribe-page.js";

export type { UnsubscribePage, UnsubscribeState } from "./unsubscribe-page.js";

export {
  unsubscribeToken,
  verifyUnsubscribeToken,
} from "./unsubscribe-token.js";

export interface SendFailure {
  readonly cause?: unknown;
  readonly message: string;
}

export interface DigestMailerSettings {
  readonly secret: Redacted.Redacted;
  readonly send: (email: DigestEmail) => Effect.Effect<unknown, SendFailure>;
  readonly sender: string;
  readonly siteOrigin: string;
  readonly unsubscribeTokenVersion?: string;
}

export const QUOTA_ERROR_CODES: ReadonlySet<string> = new Set([
  "E_DAILY_LIMIT_EXCEEDED",
  "E_RATE_LIMIT_EXCEEDED",
]);

export const REFUSED_ERROR_CODES: ReadonlySet<string> = new Set([
  "E_ACCOUNT_SUSPENDED",
  "E_EMAIL_SENDING_NOT_READY",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_DOMAIN_NOT_CONFIGURED",
  "E_SENDER_NOT_VERIFIED",
]);

const DIAGNOSTIC_CODES: ReadonlySet<string> = new Set([
  ...QUOTA_ERROR_CODES,
  ...REFUSED_ERROR_CODES,
  "E_RECIPIENT_SUPPRESSED",
]);

const codeOf = (failure: SendFailure) =>
  Predicate.hasProperty(failure.cause, "code") &&
  Predicate.isString(failure.cause.code)
    ? failure.cause.code
    : "";

export const deliveryOf = (failure: SendFailure): MailDeliveryValue => {
  const code = codeOf(failure);

  if (QUOTA_ERROR_CODES.has(code)) {
    return "QuotaExhausted";
  }

  return REFUSED_ERROR_CODES.has(code) ? "Refused" : "Unknown";
};

const tokenFailed = () =>
  Effect.fail(
    new DigestMailerUnavailable({
      delivery: "Refused",
      message: "Unsubscribe token could not be signed",
    })
  );

export const makeDigestMailer = (settings: DigestMailerSettings) =>
  DigestMailer.of({
    send: (digest) =>
      unsubscribeToken(
        settings.secret,
        digest.account,
        settings.unsubscribeTokenVersion
      ).pipe(
        Effect.catchDefect(tokenFailed),
        Effect.flatMap((token) =>
          settings
            .send(
              digestEmail(settings.sender, digest, {
                siteOrigin: settings.siteOrigin,
                unsubscribeToken: token,
              })
            )
            .pipe(
              Effect.mapError(
                (failure) =>
                  new DigestMailerUnavailable({
                    delivery: deliveryOf(failure),
                    message: DIAGNOSTIC_CODES.has(codeOf(failure))
                      ? `Email sending failed (${codeOf(failure)})`
                      : "Email sending failed",
                  })
              )
            )
        ),
        Effect.asVoid
      ),
  });
