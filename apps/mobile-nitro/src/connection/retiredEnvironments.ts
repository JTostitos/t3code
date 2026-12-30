import { forgottenEnvironmentText } from "@t3tools/client-runtime/connection";
import type { ClientCapabilities } from "@t3tools/client-runtime/platform";

import { m } from "../i18n/messages.ts";
import { platformFetch } from "../platform/globals.ts";
import { preferencesAtom, readPreferences } from "../state/preferences.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { showNoticeInTurn } from "../ui/uikit.ts";

export const retiredEnvironments: ClientCapabilities.RetiredEnvironmentsShape = {
  enabled: () => readPreferences().forgetRetiredEnvironments,
  onEnabledChange: (listener) => appAtomRegistry.subscribe(preferencesAtom, listener),
  onForgotten: (environment) => showNoticeInTurn(forgottenEnvironmentText(environment, m)),
  // Native fetches ignore `cache: "no-store"` and reuse stored answers.
  fetch: (input, init) =>
    platformFetch(input, { ...init, headers: { "Cache-Control": "no-cache" } }),
};
