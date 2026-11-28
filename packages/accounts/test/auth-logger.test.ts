import { format } from "node:util";

import { afterEach, describe, expect, it } from "@effect/vitest";
import { createLogger } from "better-auth";
import { Schema } from "effect";
import { vi } from "vitest";

import { authLogger } from "../src/auth-logger.js";
import { SendEmailError } from "./fixtures/send-email-error.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("better-auth log privacy", () => {
  it.each([
    "recipient+signin@example.com",
    '"quoted local"@example.com',
    "δοκιμή@παράδειγμα.δοκιμή",
  ])(
    "drops %s from messages, string arguments and diagnostic fields",
    (email) => {
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

      createLogger(authLogger).error(
        `invalid recipient ${email}`,
        email,
        new SendEmailError({
          cause: {
            code: "E_VALIDATION_ERROR",
            email,
            message: `email to ${email} not allowed`,
          },
          code: email,
          message: email,
        })
      );

      const logged = errorLog.mock.calls
        .map((args) => format(...args))
        .join("\n");

      expect(logged).not.toContain(email);
      expect(logged).not.toContain("email to");
      expect(logged).toContain("SendEmailError");
      expect(logged).toContain("E_VALIDATION_ERROR");
      expect(logged).toContain("[redacted email]");
    }
  );

  it("retains diagnostic tags and codes from nested Errors without messages, stacks, private fields or cycles", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const cause = Object.assign(new Error("private cause message"), {
      code: "E_RECIPIENT_SUPPRESSED",
    });

    const error = new SendEmailError({
      cause,
      message: "private outer message",
      recipient: "recipient@example.com",
    });

    cause.cause = error;

    createLogger(authLogger).error("magic link send failed", error);

    const logged = errorLog.mock.calls
      .map((args) => format(...args))
      .join("\n");

    expect(logged).toContain("magic link send failed");
    expect(logged).toContain("SendEmailError");
    expect(logged).toContain("E_RECIPIENT_SUPPRESSED");
    expect(logged).not.toContain("private");
    expect(logged).not.toContain("recipient@example.com");
    expect(logged).not.toContain("auth-logger.test.ts");
    expect(error.cause).toBe(cause);
    expect(cause.cause).toBe(error);
  });

  it("handles the non-string first argument used by upstream error paths", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const error = Object.assign(new Error("recipient@example.com"), {
      code: "E_DELIVERY_FAILED",
    });

    // @ts-expect-error -- Upstream's session routes pass an Error as the first argument despite the logger's string declaration.
    createLogger(authLogger).error(error);

    const logged = errorLog.mock.calls
      .map((args) => format(...args))
      .join("\n");

    expect(logged).toContain("E_DELIVERY_FAILED");
    expect(logged).not.toContain("recipient@example.com");
  });

  it("preserves warning severity and the default log threshold", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const warningLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    const infoLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const logger = createLogger(authLogger);

    logger.info("hidden at the default threshold");
    logger.warn("authentication warning", { code: "WARNING_CODE" });

    expect(errorLog).not.toHaveBeenCalled();
    expect(infoLog).not.toHaveBeenCalled();
    expect(warningLog).toHaveBeenCalledOnce();
    expect(format(...(warningLog.mock.calls[0] ?? []))).toContain(
      "WARNING_CODE"
    );
  });
});

const Recipient = Schema.Struct({
  domain: Schema.String.check(
    Schema.isPattern(/^[a-z0-9-]{1,12}\.[a-z]{2,6}$/u)
  ),
  local: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._%+-]{1,24}$/u)),
});

const FailureLayer = Schema.Struct({
  kind: Schema.Literals(["Error", "SendEmailError", "plain"]),
  slot: Schema.Literals(["message", "code", "name", "_tag", "recipient"]),
});

interface ProviderFailure {
  readonly cause?: FailureChain;
  readonly code: string;
}

type FailureChain = Error | ProviderFailure;

const wrapped = (
  cause: FailureChain,
  email: string,
  { kind, slot }: typeof FailureLayer.Type
): FailureChain => {
  const fields = { code: "E_DELIVERY_FAILED", [slot]: `to ${email}` };

  if (kind === "SendEmailError") {
    return new SendEmailError({ message: "send failed", ...fields, cause });
  }

  if (kind === "Error") {
    return Object.assign(new Error("send failed"), fields, { cause });
  }

  return { ...fields, cause };
};

const failureOf = (
  email: string,
  layers: readonly (typeof FailureLayer.Type)[]
) => {
  let failure: FailureChain = { code: "E_DELIVERY_FAILED" };

  for (const layer of layers.toReversed()) {
    failure = wrapped(failure, email, layer);
  }

  return failure;
};

describe("a failed send", () => {
  it.prop(
    "never writes the recipient's address to the auth log, whatever shape the failure takes",
    {
      inMessage: Schema.Boolean,
      layers: Schema.NonEmptyArray(FailureLayer).check(Schema.isMaxLength(4)),
      level: Schema.Literals(["error", "warn"]),
      recipient: Recipient,
    },
    ({ inMessage, layers, level, recipient }) => {
      const email = `${recipient.local}@${recipient.domain}`;

      const printed = [
        vi.spyOn(console, "error").mockImplementation(() => {}),
        vi.spyOn(console, "warn").mockImplementation(() => {}),
      ];

      createLogger(authLogger)[level](
        inMessage ? `magic link to ${email} failed` : "magic link send failed",
        failureOf(email, layers),
        email
      );

      const logged = printed
        .flatMap((spy) => spy.mock.calls.map((args) => format(...args)))
        .join("\n");

      vi.restoreAllMocks();

      expect(logged).toContain("[redacted email]");
      expect(logged).not.toContain(email);
    }
  );
});
