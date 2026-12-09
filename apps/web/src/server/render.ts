import { Effect } from "effect";
import { renderToString } from "foldkit/experimental/server";

import { application } from "../client/application.js";
import type { PreloadValue } from "../client/board/model.js";
import type { RouteValue } from "../client/route.js";
import { filledShell } from "./document.js";
import { markupPolicy } from "./markup.js";
import type { MarkupPolicy } from "./markup.js";

export { pageMeta } from "./document.js";

export type { PageMeta, RenderedPage } from "./document.js";

export const renderPage = (
  shell: string,
  url: URL,
  route: RouteValue,
  preload: PreloadValue,
  policy: MarkupPolicy = markupPolicy
) =>
  Effect.flatMap(
    renderToString(application, {
      flags: { origin: url.origin, preload },
      url: url.href,
    }),
    (rendered) => filledShell(shell, url, route, preload, rendered, policy)
  );
