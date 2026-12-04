import { PostHogKey } from "@rat-stack/core/contracts";
import {
  Clock,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Random,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import {
  ANALYTICS_KEY_META,
  ANALYTICS_VISIT_META,
  INGEST_PREFIX,
  TAB_VISIT,
} from "../../edge-routes.js";
import {
  AnalyticsCall,
  AnalyticsEvent,
  eventNames,
  propertiesOf,
} from "./events.js";
import type { AnalyticsCallValue, Properties } from "./events.js";

export const INGEST_BATCH_PATH = `${INGEST_PREFIX}/batch/`;

export const CAMPAIGN_PARAMS = [
  "ref",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term",
];

export const campaignOf = (search: string): Properties => {
  const params = new URLSearchParams(search);

  return Object.fromEntries(
    CAMPAIGN_PARAMS.flatMap((name) => {
      const value = params.get(name)?.trim().slice(0, 100) ?? "";

      return value === "" ? [] : [[name, value]];
    })
  );
};

const VERSION_7 = 0x70;

const RFC_VARIANT = 0x80;

export const uuidV7Of = (now: number, random: readonly number[]) => {
  const bytes = Array.from({ length: 16 }, (_, index) => {
    const byte = random[index] ?? 0;

    if (index < 6) {
      return Math.floor(now / 2 ** (8 * (5 - index))) % 256;
    }

    if (index === 6) {
      return VERSION_7 + (byte % 16);
    }

    return index === 8 ? RFC_VARIANT + (byte % 64) : byte;
  });

  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
};

const uuidV7 = Effect.zipWith(
  Clock.currentTimeMillis,
  Effect.forEach(Array.from({ length: 16 }), () =>
    Random.nextIntBetween(0, 255)
  ),
  uuidV7Of
);

const VISIT_STORAGE_KEY = "gatechange:analytics-visit";

export const SESSION_IDLE_MS = 30 * 60 * 1000;

const StoredVisit = Schema.fromJsonString(
  Schema.Struct({
    anonymousId: Schema.String,
    identified: Schema.optionalKey(Schema.Boolean),
    seenAt: Schema.Finite,
    sessionId: Schema.String,
  })
);

export type StoredVisitValue = typeof StoredVisit.Type;

export const visitOf = (
  stored: string | null,
  now: number,
  fresh: { readonly anonymousId: string; readonly sessionId: string }
) =>
  Schema.decodeUnknownOption(StoredVisit)(stored).pipe(
    Option.match({
      onNone: () => ({ ...fresh, identified: false }),
      onSome: (visit) => ({
        anonymousId: visit.anonymousId,
        identified: visit.identified === true,
        sessionId:
          now - visit.seenAt < SESSION_IDLE_MS
            ? visit.sessionId
            : fresh.sessionId,
      }),
    })
  );

const encodeVisit = Schema.encodeSync(StoredVisit);

const noStorage = {
  read: () => null,
  write: (_visit: StoredVisitValue) => false,
};

const sessionStorageVisit = {
  read: () => {
    try {
      return window.sessionStorage.getItem(VISIT_STORAGE_KEY);
    } catch {
      return null;
    }
  },
  write: (visit: StoredVisitValue) => {
    try {
      window.sessionStorage.setItem(VISIT_STORAGE_KEY, encodeVisit(visit));

      return true;
    } catch {
      return false;
    }
  },
};

const MOBILE_OS = /Android|iPhone|iPod|Windows Phone/u;

const TABLET = /iPad|Tablet|Android(?!.*Mobile)/u;

const BROWSERS = [
  [/Edg\/|EdgA\/|EdgiOS\//u, "Microsoft Edge"],
  [/OPR\/|Opera/u, "Opera"],
  [/Firefox\/|FxiOS/u, "Firefox"],
  [/Chrome\/|CriOS/u, "Chrome"],
  [/Safari\//u, "Safari"],
] as const;

const SYSTEMS = [
  [/iPhone|iPad|iPod/u, "iOS"],
  [/Android/u, "Android"],
  [/Windows/u, "Windows"],
  [/Mac OS X|Macintosh/u, "Mac OS X"],
  [/CrOS/u, "Chrome OS"],
  [/Linux/u, "Linux"],
] as const;

const nameOf = (
  userAgent: string,
  table: readonly (readonly [RegExp, string])[]
) => table.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "Other";

const DESKTOP_MAC = /Macintosh/u;

const deviceTypeOf = (userAgent: string, touchPoints: number) => {
  if (
    TABLET.test(userAgent) ||
    (DESKTOP_MAC.test(userAgent) && touchPoints > 1)
  ) {
    return "Tablet";
  }

  return MOBILE_OS.test(userAgent) ? "Mobile" : "Desktop";
};

export const deviceOf = (userAgent: string, touchPoints = 0): Properties => {
  const type = deviceTypeOf(userAgent, touchPoints);

  return {
    $browser: nameOf(userAgent, BROWSERS),
    $device_type: type,
    $os:
      type === "Tablet" && DESKTOP_MAC.test(userAgent)
        ? "iOS"
        : nameOf(userAgent, SYSTEMS),
  };
};

const SEEDED_RENDERER_ID_TAIL = "-772e-84d9-91a3b005d5fc";

const LOCAL_STAGE_HOSTNAME = "localhost";

export const analyticsKeyOf = (
  content: string | null | undefined,
  signals: {
    readonly anonymousId: string;
    readonly doNotTrack: string | null;
    readonly gpc: boolean;
    readonly hostname: string;
    readonly protocol: string;
  }
) =>
  signals.doNotTrack === "1" ||
  signals.gpc ||
  (signals.protocol !== "https:" &&
    signals.hostname !== LOCAL_STAGE_HOSTNAME) ||
  signals.anonymousId.endsWith(SEEDED_RENDERER_ID_TAIL)
    ? Option.none()
    : Schema.decodeUnknownOption(PostHogKey)(content);

const referrerOf = (referrer: string): Properties => {
  const parsed = URL.parse(referrer);

  return parsed === null
    ? { $referrer: "$direct", $referring_domain: "$direct" }
    : { $referrer: parsed.origin, $referring_domain: parsed.host };
};

const APPLY_LINKS = [
  ["a.apply", "job_page"],
  ["a.job-source", "board_row"],
] as const;

export const applySourceOf = (target: Element) =>
  APPLY_LINKS.find(([selector]) => target.closest(selector) !== null)?.[1];

interface QueuedEvent {
  readonly distinct_id: string;
  readonly event: string;
  readonly properties: Properties;
  readonly timestamp: string;
  readonly uuid: string;
}

interface PrivacySignals {
  readonly globalPrivacyControl?: boolean;
}

const isPageView = (call: AnalyticsCallValue) =>
  AnalyticsCall.match(call, {
    Anonymous: () => false,
    Identify: () => false,
    Reset: () => false,
    Track: ({ event }) => Schema.is(AnalyticsEvent.PageViewed)(event),
  });

const disabled = {
  send: (_calls: readonly AnalyticsCallValue[]) => Effect.void,
};

const browserAnalytics = (campaign: Properties) =>
  Effect.gen(function* makeAnalytics() {
    // SAFETY: Global Privacy Control is a Navigator field TypeScript's DOM types do not declare yet.
    const signals = navigator as Navigator & PrivacySignals;

    const tabStorage =
      document
        .querySelector(`meta[name="${ANALYTICS_VISIT_META}"]`)
        ?.getAttribute("content") === TAB_VISIT
        ? sessionStorageVisit
        : noStorage;

    const freshSessionId = yield* uuidV7;
    const freshAnonymousId = yield* uuidV7;
    const fresh = { anonymousId: freshAnonymousId, sessionId: freshSessionId };

    const { anonymousId, identified, sessionId } = visitOf(
      tabStorage.read(),
      yield* Clock.currentTimeMillis,
      fresh
    );

    const key = analyticsKeyOf(
      document
        .querySelector(`meta[name="${ANALYTICS_KEY_META}"]`)
        ?.getAttribute("content"),
      {
        anonymousId,
        doNotTrack: signals.doNotTrack,
        gpc: signals.globalPrivacyControl === true,
        hostname: location.hostname,
        protocol: location.protocol,
      }
    );

    if (Option.isNone(key)) {
      return disabled;
    }

    const client = yield* HttpClient.HttpClient;
    const run = Effect.runForkWith(yield* Effect.context());
    const referrer = referrerOf(document.referrer);
    const device = deviceOf(signals.userAgent, signals.maxTouchPoints);
    const loadedAt = yield* Clock.currentTimeMillis;

    const state = {
      anonymousId,
      checkingSession: true,
      identified,
      onPage: false,
      ready: false,
      seenAt: loadedAt,
      sessionId,
      userId: Option.none<string>(),
    };

    const queue: QueuedEvent[] = [];

    const flush = Effect.suspend(() =>
      state.ready && !state.checkingSession && queue.length > 0
        ? client
            .execute(
              HttpClientRequest.post(INGEST_BATCH_PATH).pipe(
                HttpClientRequest.bodyJsonUnsafe({
                  api_key: key.value,
                  batch: queue.splice(0),
                })
              )
            )
            .pipe(
              Effect.ignore,
              Effect.forkDetach({ startImmediately: true }),
              Effect.asVoid
            )
        : Effect.void
    );

    const remember = (now: number) => {
      state.seenAt = now;
      tabStorage.write({
        anonymousId: state.anonymousId,
        identified: state.identified,
        seenAt: now,
        sessionId: state.sessionId,
      });
    };

    const startNewVisit = Effect.gen(function* drawNewIds() {
      state.userId = Option.none();
      state.identified = false;
      state.anonymousId = yield* uuidV7;
      state.sessionId = yield* uuidV7;
      remember(yield* Clock.currentTimeMillis);
    });

    const moveHeldTo = (before: string) => {
      queue.splice(
        0,
        queue.length,
        ...queue.map((queued) =>
          queued.distinct_id === before
            ? {
                ...queued,
                distinct_id: state.anonymousId,
                properties: {
                  ...queued.properties,
                  $session_id: state.sessionId,
                },
              }
            : queued
        )
      );
    };

    const forgetIdentified = Effect.suspend(() => {
      const before = state.anonymousId;

      return Effect.andThen(
        startNewVisit,
        Effect.sync(() => {
          moveHeldTo(before);
        })
      );
    });

    const record = (event: string, properties: Properties) =>
      Effect.gen(function* recordEvent() {
        const now = yield* Clock.currentTimeMillis;

        if (now - state.seenAt >= SESSION_IDLE_MS) {
          state.sessionId = yield* uuidV7;
        }

        remember(now);

        queue.push({
          distinct_id: Option.getOrElse(state.userId, () => state.anonymousId),
          event,
          properties: {
            ...campaign,
            ...referrer,
            ...device,
            $current_url: `${location.origin}${location.pathname}`,
            $geoip_disable: true,
            $host: location.host,
            $lib: "jobs-web",
            $pathname: location.pathname,
            $process_person_profile: Option.isSome(state.userId),
            $session_id: state.sessionId,
            ...properties,
          },
          timestamp: DateTime.formatIso(DateTime.makeUnsafe(now)),
          uuid: yield* uuidV7,
        });
      });

    const claimHeld = (userId: string) => {
      state.checkingSession = false;
      state.userId = Option.some(userId);
      queue.splice(
        0,
        queue.length,
        ...queue.map((queued) => ({
          ...queued,
          distinct_id: userId,
          properties: { ...queued.properties, $process_person_profile: true },
        }))
      );
    };

    const leave = Effect.suspend(() => {
      if (!state.onPage) {
        return Effect.void;
      }

      state.onPage = false;

      return record("$pageleave", {});
    });

    const handle = (call: AnalyticsCallValue) =>
      AnalyticsCall.match(call, {
        Anonymous: () =>
          Effect.andThen(
            Effect.sync(() => {
              state.checkingSession = false;
            }),
            state.identified ? forgetIdentified : Effect.void
          ),
        Identify: ({ userId }) => {
          if (state.checkingSession) {
            return Effect.sync(() => {
              claimHeld(userId);
            });
          }

          return Option.contains(state.userId, userId)
            ? Effect.void
            : Effect.sync(() => {
                state.userId = Option.some(userId);
                state.identified = true;
              }).pipe(
                Effect.andThen(
                  record("$identify", { $anon_distinct_id: state.anonymousId })
                )
              );
        },
        Reset: () => Effect.andThen(leave, startNewVisit),
        Track: ({ event }) =>
          Effect.andThen(
            Effect.sync(() => {
              state.onPage ||= Schema.is(AnalyticsEvent.PageViewed)(event);
            }),
            record(eventNames[event._tag], propertiesOf(event))
          ),
      });

    const track = (calls: readonly AnalyticsCallValue[]) =>
      Effect.forEach(calls, handle, { discard: true }).pipe(
        Effect.andThen(flush)
      );

    const start = () => {
      state.ready = true;
      run(flush);
    };

    const agents = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        agents.disconnect();
        run(
          track([
            AnalyticsCall.Track({
              event: AnalyticsEvent.AgentsSectionViewed(),
            }),
          ])
        );
      }
    });

    const watchAgents = Effect.sync(() =>
      requestAnimationFrame(() => {
        const section = document.querySelector("#agents");

        if (section !== null) {
          agents.observe(section);
        }
      })
    );

    if (Reflect.has(window, "requestIdleCallback")) {
      window.requestIdleCallback(start, { timeout: 4000 });
    } else {
      window.setTimeout(start, 2000);
    }

    window.addEventListener("pointerdown", start, {
      once: true,
      passive: true,
    });
    window.addEventListener("keydown", start, { once: true, passive: true });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        const mayBeSignedOut = state.checkingSession && state.identified;

        state.checkingSession = false;
        run(
          Effect.andThen(
            mayBeSignedOut ? forgetIdentified : Effect.void,
            Effect.andThen(leave, Effect.sync(start))
          )
        );
      }
    });

    document.addEventListener(
      "click",
      (event) => {
        const source =
          event.target instanceof Element
            ? applySourceOf(event.target)
            : undefined;

        if (source !== undefined) {
          run(
            track([
              AnalyticsCall.Track({
                event: AnalyticsEvent.ApplyClicked({ source }),
              }),
            ])
          );
        }
      },
      { capture: true }
    );

    return {
      send: (calls: readonly AnalyticsCallValue[]) =>
        calls.some(isPageView)
          ? Effect.andThen(track(calls), watchAgents)
          : track(calls),
    };
  });

export class Analytics extends Context.Service<Analytics, typeof disabled>()(
  "@rat-stack/web/Analytics"
) {
  static readonly layer = (campaign: Properties) =>
    Layer.effect(
      this,
      browserAnalytics(campaign).pipe(
        Effect.catchDefect(() => Effect.succeed(disabled))
      )
    ).pipe(
      Layer.provide(Layer.fresh(FetchHttpClient.layer)),
      Layer.provide(
        Layer.succeed(FetchHttpClient.RequestInit, {
          credentials: "omit",
          keepalive: true,
        })
      )
    );
}
