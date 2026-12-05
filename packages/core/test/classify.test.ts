import { describe, expect, it } from "@effect/vitest";
import { Option, Schema } from "effect";

import {
  classifyPlacement,
  classifyRole,
  seniorityOfTitle,
} from "../src/index.js";
import type {
  ArrangementValue,
  RegionValue,
  RoleLevelValue,
  SeniorityValue,
} from "../src/index.js";

const leadershipTitles: readonly (readonly [string, RoleLevelValue])[] = [
  ["VP of Engineering", "VicePresident"],
  ["SVP, Software Development", "VicePresident"],
  ["Head of Platform Engineering", "HeadOfEngineering"],
  ["Senior Director, Software Engineering", "Director"],
  ["Engineering Director", "Director"],
  ["Senior Engineering Manager, Payments", "EngineeringManager"],
  ["Manager II, Engineering", "EngineeringManager"],
  ["Software Development Manager", "EngineeringManager"],
  ["Manager, Site Reliability Engineering", "EngineeringManager"],
  ["Application Development Manager", "EngineeringManager"],
  ["Systems Development Manager", "EngineeringManager"],
  ["Director of Product Engineering, AI Growth", "Director"],
  ["Director, Product Security, AI", "Director"],
  ["VP, Product Security", "VicePresident"],
  ["Engineering Manager, Product Infrastructure", "EngineeringManager"],
  ["Senior Manager, Security Engineering", "EngineeringManager"],
  ["Director, Physical Security Engineering", "Director"],
  ["Engineering Manager, Physical Security Systems", "EngineeringManager"],
  ["Head of AI Engineering", "HeadOfEngineering"],
  ["Director, Platform Engineering", "Director"],
  ["Head of Product Engineering", "HeadOfEngineering"],
  ["Product Engineering Director", "Director"],
  ["Director of Engineering, Product AI Growth", "Director"],
  ["Engineering Manager, Growth", "EngineeringManager"],
  ["Director of Growth Engineering", "Director"],
  ["Director, Product Growth Engineering", "Director"],
  ["Director, Product AI Growth Engineering", "Director"],
  ["Product Security Manager", "EngineeringManager"],
  ["Engineering Manager, Product Management Platform", "EngineeringManager"],
  ["EM", "EngineeringManager"],
  ["Senior EM, Infrastructure", "EngineeringManager"],
];

const titleSeniorities: readonly (readonly [string, SeniorityValue])[] = [
  ["Global Financial Operations Platform Director", "Director"],
  ["Senior Director, Security Architecture", "SeniorDirector"],
  ["Sr. Engineering Director", "SeniorDirector"],
  ["Director, Senior Software Engineering", "Director"],
  ["SVP, Software Development", "VicePresident"],
  ["Vice President of Engineering", "VicePresident"],
  ["Chief Technology Officer", "Executive"],
  ["Senior Engineering Manager, Payments", "SeniorManager"],
  ["Manager, Starlink Engineering (Starlink PCBA SMT)", "Manager"],
  ["Engineering Manager, Office of the CTO", "Manager"],
  ["Senior Director of Engineering, reporting to the CEO", "SeniorDirector"],
  ["Director, Office of the VP of Engineering", "Director"],
  ["CTO", "Executive"],
  ["Manager II, Engineering", "Manager"],
];

const otherTitles = [
  "Director of Product, AI Growth",
  "Product Management Director",
  "Director of Product Management, Platform & Infrastructure",
  "Director, Product Management - Campaign Platform",
  "Director, Technology Product Management",
  "Product Management Director, AI",
  "Director of Product Management, AI",
  "Senior Director of Product Management, Cloud",
  "VP Product Management, Platform",
  "Head of Product Management, AI",
  "Director of Product Management AI",
  "Director of Product Management Engineering Tools",
  "Director of Product AI Growth",
  "Director of Product (AI Growth)",
  "Director of Products Growth",
  "Senior Manager, Physical Security & Safety",
  "VP Product, Cloud & Inference",
  "Director, Physical Security",
  "Product Manager, Platform",
  "Technical Program Manager",
  "Sales Engineering Manager",
  "Solutions Engineering Manager",
  "Director, Product Design",
  "Director of Data Science",
  "Staff Software Engineer",
  "Engineering Lead",
  "Sr. Business Development Manager",
  "Real Estate Development Manager",
  "Corporate Development Manager",
  "Analista de Dados em Finanças Sênior",
  "Especialista em Desenvolvimento de Negócios",
  "ESPECIALISTA EM DESENVOLVIMENTO DE NEGÓCIOS",
];

const placements: readonly (readonly [
  string,
  ArrangementValue,
  ArrangementValue,
  RegionValue,
])[] = [
  ["Remote - Canada", "Unspecified", "Remote", "RemoteCanada"],
  ["Remote - US or Canada", "Unspecified", "Remote", "RemoteNorthAmerica"],
  ["United States", "Remote", "Remote", "RemoteUnitedStates"],
  [
    "Vancouver, British Columbia, Canada",
    "Hybrid",
    "Hybrid",
    "BritishColumbia",
  ],
  ["Toronto, ON", "Unspecified", "Unspecified", "CanadaOnsite"],
  ["Hybrid - Seattle, WA", "Unspecified", "Hybrid", "UnitedStatesOnsite"],
  ["Remote (EMEA)", "Unspecified", "Remote", "Elsewhere"],
  ["Hyderabad", "Remote", "Remote", "Elsewhere"],
  ["Hyderabad - worldwide", "Remote", "Remote", "RemoteGlobal"],
  ["Remote", "Unspecified", "Remote", "RemoteGlobal"],
  ["Malta", "Remote", "Remote", "Elsewhere"],
  ["Iceland", "Remote", "Remote", "Elsewhere"],
  ["Budapest, HU", "Remote", "Remote", "Elsewhere"],
  ["Vilnius Office", "Remote", "Remote", "Elsewhere"],
  ["Kaunas Office", "Remote", "Remote", "Elsewhere"],
  [
    "NZ: Auckland: Xero 4 (96 St Georges Bay Rd, Level 2 & 3); NZ: Wellington: Xero One (19-23 Taranaki St)",
    "Remote",
    "Remote",
    "Elsewhere",
  ],
  [
    "REMOTE (CET ±2) | Full-time | https://jupus.de",
    "Unspecified",
    "Remote",
    "Elsewhere",
  ],
  ["Remote (International)", "Remote", "Remote", "RemoteGlobal"],
  ["Europe or US", "Remote", "Remote", "RemoteUnitedStates"],
  ["LATAM (Remote), US (Remote)", "Remote", "Remote", "RemoteUnitedStates"],
  [
    "London, United Kingdom; Sunnyvale, California USA",
    "Remote",
    "Remote",
    "RemoteUnitedStates",
  ],
  [
    "Remote, Canada; Remote, United Kingdom; Remote, United States",
    "Remote",
    "Remote",
    "RemoteNorthAmerica",
  ],
  [
    "Atlanta, Georgia; Toronto, Ontario; Athens, Georgia",
    "Remote",
    "Remote",
    "RemoteNorthAmerica",
  ],
  ["U.S. Remote", "Remote", "Remote", "RemoteUnitedStates"],
  ["Remote - U.S.", "Unspecified", "Remote", "RemoteUnitedStates"],
  ["US-Remote", "Unspecified", "Remote", "RemoteUnitedStates"],
  ["Remote (U.S.)", "Remote", "Remote", "RemoteUnitedStates"],
  ["United States (Remote)", "Unspecified", "Remote", "RemoteUnitedStates"],
  ["Tbilisi, Georgia", "Unspecified", "Unspecified", "Elsewhere"],
  ["Tbilisi, Georgia", "Remote", "Remote", "Elsewhere"],
  ["Atlanta, Georgia", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Atlanta, GA", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Athens, GA", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["London, ON", "Unspecified", "Unspecified", "CanadaOnsite"],
  ["Paris, TX", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Dublin, OH", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Bellevue, Washington", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  [
    "Woodinville, Washington",
    "Unspecified",
    "Unspecified",
    "UnitedStatesOnsite",
  ],
  ["NY office", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Bellevue Office", "Remote", "Remote", "RemoteUnitedStates"],
  ["Santa Clara", "Remote", "Remote", "RemoteUnitedStates"],
  ["KOHO (CAN)", "Remote", "Remote", "RemoteCanada"],
  ["Remote - Singapore", "Remote", "Remote", "Elsewhere"],
  ["Hyderabad, IN", "Remote", "Remote", "Elsewhere"],
  ["Chennai, TN", "Unspecified", "Unspecified", "Elsewhere"],
  ["Berlin, DE", "Remote", "Remote", "Elsewhere"],
  ["Bogota, CO", "Unspecified", "Unspecified", "Elsewhere"],
  ["Buenos Aires, AR", "Remote", "Remote", "Elsewhere"],
  ["Tel Aviv, IL", "Unspecified", "Unspecified", "Elsewhere"],
  ["Jakarta, ID", "Remote", "Remote", "Elsewhere"],
  ["Rome, GA", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Dublin, CA", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Lebanon, PA", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  ["Denver, CO", "Unspecified", "Unspecified", "UnitedStatesOnsite"],
  [
    "Austin, TX; Berlin, DE",
    "Unspecified",
    "Unspecified",
    "UnitedStatesOnsite",
  ],
];

describe("seniority from a title", () => {
  it.each(titleSeniorities)("%s is %s", (title, seniority) => {
    expect(seniorityOfTitle(title)).toStrictEqual(Option.some(seniority));
  });

  it.each([
    "Head of Platform Engineering",
    "Head of Engineering",
    "Head of Engineering, Office of the CTO",
    "Chief of Staff",
    "Chief of Staff to the CTO",
    "Staff Engineer",
  ])("%s states no level in its own words", (title) => {
    expect(seniorityOfTitle(title)).toStrictEqual(Option.none());
  });
});

describe("role classification", () => {
  it.each(leadershipTitles)("%s is %s", (title, role) => {
    expect(classifyRole(title)).toStrictEqual(Option.some(role));
  });

  it.each(otherTitles)("%s is not an engineering leadership role", (title) => {
    expect(classifyRole(title)).toStrictEqual(Option.none());
  });

  it.prop(
    "a sales, solutions, or program title is never classified as leadership",
    {
      prefix: Schema.Literals([
        "Sales",
        "Solutions",
        "Customer Success",
        "Technical Program",
      ]),
      role: Schema.Literals([
        "Engineering Manager",
        "Director of Engineering",
        "VP Engineering",
      ]),
    },
    ({ prefix, role }) => {
      expect(classifyRole(`${prefix} ${role}`)).toStrictEqual(Option.none());
    }
  );
});

describe("placement classification", () => {
  it.each(placements)(
    "%s (%s) is %s in %s",
    (text, workplace, arrangement, region) => {
      expect(classifyPlacement({ text, workplace })).toStrictEqual({
        arrangement,
        region,
      });
    }
  );

  it.prop(
    "a source's own workplace flag wins over words in the location text",
    { workplace: Schema.Literals(["Remote", "Hybrid", "Onsite"]) },
    ({ workplace }) => {
      expect(
        classifyPlacement({ text: "Remote, hybrid or on-site", workplace })
          .arrangement
      ).toBe(workplace);
    }
  );
});

const abroad = [
  { cities: ["Buenos Aires"], code: "AR", country: "Argentina" },
  { cities: ["São Paulo", "Rio de Janeiro"], code: "BR", country: "Brazil" },
  { cities: ["Bogota", "Bogotá", "Medellín"], code: "CO", country: "Colombia" },
  { cities: ["Berlin", "Munich", "Hamburg"], code: "DE", country: "Germany" },
  { cities: ["Budapest"], code: "HU", country: "Hungary" },
  { cities: ["Jakarta"], code: "ID", country: "Indonesia" },
  { cities: ["Tel Aviv"], code: "IL", country: "Israel" },
  {
    cities: ["Hyderabad", "Bangalore", "Bengaluru", "Chennai", "Pune"],
    code: "IN",
    country: "India",
  },
  { cities: ["Reykjavik"], code: "IS", country: "Iceland" },
  { cities: ["Tokyo", "Osaka"], code: "JP", country: "Japan" },
  { cities: ["Vilnius", "Kaunas"], code: "LT", country: "Lithuania" },
  { cities: ["Valletta"], code: "MT", country: "Malta" },
  { cities: ["Lagos"], code: "NG", country: "Nigeria" },
  { cities: ["Auckland", "Wellington"], code: "NZ", country: "New Zealand" },
  { cities: ["Warsaw", "Kraków"], code: "PL", country: "Poland" },
] as const;

const northAmericanRegions: readonly RegionValue[] = [
  "RemoteUnitedStates",
  "RemoteCanada",
  "RemoteNorthAmerica",
  "UnitedStatesOnsite",
  "CanadaOnsite",
  "BritishColumbia",
];

const placeForms = {
  city: ({ city }: Place) => city,
  cityAndCode: ({ city, code }: Place) => `${city}, ${code}`,
  cityAndCountry: ({ city, country }: Place) => `${city}, ${country}`,
  cityOffice: ({ city, code }: Place) => `${city}, ${code} Office`,
  country: ({ country }: Place) => country,
  office: () => "Main Office",
};

interface Place {
  readonly city: string;
  readonly code: string;
  readonly country: string;
}

const noises = {
  none: (place: string) => place,
  parens: (place: string) => `Remote (${place})`,
  prefix: (place: string) => `Remote - ${place}`,
  spaced: (place: string) => `  ${place.replace(", ", ",   ")}.`,
};

const casings = {
  asIs: (text: string) => text,
  lower: (text: string) => text.toLowerCase(),
  upper: (text: string) => text.toUpperCase(),
};

const placeAbroad = {
  casing: Schema.Literals(["asIs", "lower", "upper"]),
  form: Schema.Literals([
    "city",
    "cityAndCode",
    "cityAndCountry",
    "cityOffice",
    "country",
    "office",
  ]),
  lever: Schema.Boolean,
  noise: Schema.Literals(["none", "parens", "prefix", "spaced"]),
  workplace: Schema.Literals(["Remote", "Unspecified", "Hybrid", "Onsite"]),
};

const placesAbroad: readonly Place[] = abroad.flatMap(
  ({ cities, code, country }) => cities.map((city) => ({ city, code, country }))
);

const cityWithStateCodeTwin = {
  casing: placeAbroad.casing,
  noise: placeAbroad.noise,
  place: Schema.Literals([
    "Tirana, AL",
    "Baku, AZ",
    "Libreville, GA",
    "Vientiane, LA",
    "Casablanca, MA",
    "Chisinau, MD",
    "Podgorica, ME",
    "Ulaanbaatar, MN",
    "Niamey, NE",
    "Khartoum, SD",
    "Tunis, TN",
  ]),
  workplace: placeAbroad.workplace,
};

const placesFiledInNorthAmericaBefore = [
  "Hyderabad",
  "Hyderabad, IN",
  "Chennai, TN",
  "Berlin, DE",
  "Bogota, CO",
  "Buenos Aires, AR",
  "Tel Aviv, IL",
  "Jakarta, ID",
  "Malta",
  "Iceland",
  "Budapest, HU",
  "Vilnius Office",
  "Kaunas Office",
  "REMOTE (CET ±2)",
];

describe("a place outside North America", () => {
  it.each(placesFiledInNorthAmericaBefore)(
    "%s stays off every North American filter",
    (text) => {
      expect(classifyPlacement({ text, workplace: "Remote" }).region).toBe(
        "Elsewhere"
      );
    }
  );

  it.prop(
    "is never placed in North America, and a remote one is never read as open worldwide",
    placeAbroad,
    ({ casing, form, lever, noise, workplace }) => {
      for (const place of placesAbroad) {
        const text = casings[casing](noises[noise](placeForms[form](place)));

        const { region } = classifyPlacement({
          country: lever || form === "office" ? place.code : undefined,
          text,
          workplace,
        });

        expect(northAmericanRegions, text).not.toContain(region);
        expect(region, text).toBe("Elsewhere");
      }
    }
  );

  it.prop(
    "a city abroad whose country code is also a US state code is never placed in North America",
    cityWithStateCodeTwin,
    ({ casing, noise, place, workplace }) => {
      const text = casings[casing](noises[noise](place));

      expect(northAmericanRegions, text).not.toContain(
        classifyPlacement({ text, workplace }).region
      );
    },
    { fails: true }
  );
});
