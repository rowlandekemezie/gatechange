import { describe, expect, it } from "@effect/vitest";

import {
  bandLabel,
  dayHeading,
  statedPayLabel,
  thousands,
} from "../src/client/board/copy.js";

const DAY_MILLIS = 86_400_000;

describe("day headings", () => {
  it("a role posted over a month ago does not read as this month", () => {
    const now = 200 * DAY_MILLIS;

    expect(dayHeading(now, now - 30 * DAY_MILLIS)).toBe("Earlier this month");
    expect(dayHeading(now, now - 31 * DAY_MILLIS)).toBe("Over a month ago");
    expect(dayHeading(now, now - 106 * DAY_MILLIS)).toBe("Over a month ago");
  });
});

describe("pay copy", () => {
  it("a band reads as currency, low end and high end", () => {
    expect(bandLabel({ currency: "USD", max: 320_000, min: 250_000 })).toBe(
      "USD 250k to 320k"
    );
  });

  it("a band with one stated amount shows that amount once", () => {
    expect(bandLabel({ currency: "CAD", max: 180_000, min: 180_000 })).toBe(
      "CAD 180k"
    );
  });

  it("an amount off the thousand keeps its first decimal", () => {
    expect(thousands(187_500)).toBe("187.5k");
    expect(thousands(150_000)).toBe("150k");
  });

  it.each([
    ["200k–250k USD / yearly", "200k–250k USD"],
    ["180k–240k USD / annual", "180k–240k USD"],
    ["150k USD / year", "150k USD"],
    ["$150,000 per year", "$150,000"],
    ["£90,000 per annum", "£90,000"],
    ["$200k a year.", "$200k"],
    ["$200k/yr", "$200k"],
    ["CAD 160k, annually", "CAD 160k"],
  ])("an annual figure %s reads as %s", (stated, label) => {
    expect(statedPayLabel(stated)).toBe(label);
  });

  it.each(["70–95 USD / hour", "8k–10k EUR / month", "Competitive", "Annual"])(
    "%s keeps its wording",
    (stated) => {
      expect(statedPayLabel(stated)).toBe(stated);
    }
  );
});
