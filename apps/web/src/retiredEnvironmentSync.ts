import { forgottenEnvironmentText } from "@t3tools/client-runtime/connection";
import { getMessages } from "gt-react";

import { toastManager } from "./components/ui/toast";
import {
  forgetRetiredEnvironmentsAtom,
  lastForgottenEnvironmentAtom,
} from "./connection/retiredEnvironments";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "./hooks/useSettings";
import { appAtomRegistry } from "./rpc/atomRegistry";

/** Gives the connection runtime the setting, and says which environments it forgot. */
export function startRetiredEnvironmentSync(): void {
  const publish = () =>
    appAtomRegistry.set(
      forgetRetiredEnvironmentsAtom,
      isClientSettingsHydrated() && getClientSettings().forgetRetiredEnvironments,
    );
  subscribeClientSettings(publish);
  subscribeClientSettingsHydration(publish);
  publish();

  appAtomRegistry.subscribe(lastForgottenEnvironmentAtom, async (forgotten) => {
    if (forgotten === null) return;
    const title = forgottenEnvironmentText(forgotten, await getMessages());
    toastManager.add({ type: "info", title });
  });
}
