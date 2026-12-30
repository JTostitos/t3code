import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as Atom from "effect/reactivity/Atom";
import { fetch as expoFetch } from "expo/fetch";
import { useEffect } from "react";

import { appAtomRegistry } from "../state/atom-registry";
import { forgetRetiredEnvironmentsAtom } from "../state/preferences";

const NOTICE_DISMISS_MS = 5_000;

/** Only the first is shown. The others wait, so environments forgotten together each get their turn. */
export const retiredEnvironmentNoticesAtom = Atom.make<
  ReadonlyArray<ClientCapabilities.ForgottenEnvironment>
>([]).pipe(Atom.keepAlive, Atom.withLabel("mobile:retired-environment-notices"));

export function dismissRetiredEnvironmentNotice(): void {
  appAtomRegistry.update(retiredEnvironmentNoticesAtom, (notices) => notices.slice(1));
}

/** Dismisses the notice on screen after its time, which starts over if it had to make way. */
export function useRetiredEnvironmentNoticeExpiry(
  shown: ClientCapabilities.ForgottenEnvironment | undefined,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- times the notice while it is on screen
  useEffect(() => {
    if (shown === undefined) return;
    const expiry = setTimeout(dismissRetiredEnvironmentNotice, NOTICE_DISMISS_MS);
    return () => clearTimeout(expiry);
  }, [shown]);
}

export const retiredEnvironments: ClientCapabilities.RetiredEnvironmentsShape = {
  enabled: () => appAtomRegistry.get(forgetRetiredEnvironmentsAtom),
  onEnabledChange: (listener) => appAtomRegistry.subscribe(forgetRetiredEnvironmentsAtom, listener),
  onForgotten: (environment) =>
    appAtomRegistry.update(retiredEnvironmentNoticesAtom, (notices) => [...notices, environment]),
  // React Native's own fetch follows redirects without saying so. Native fetches ignore
  // `cache: "no-store"` and reuse stored answers.
  fetch: (input, init) =>
    (expoFetch as unknown as typeof globalThis.fetch)(input, {
      ...init,
      headers: { "Cache-Control": "no-cache" },
    }),
};
