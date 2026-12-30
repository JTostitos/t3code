import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";

// Atoms rather than imports: the settings store and toasts are built on the connection runtime.

/** The "Forget retired environments" setting, `false` until settings load. */
export const forgetRetiredEnvironmentsAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("forget-retired-environments"),
);

export const lastForgottenEnvironmentAtom =
  Atom.make<ClientCapabilities.ForgottenEnvironment | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel("last-forgotten-environment"),
  );

export const retiredEnvironments: ClientCapabilities.RetiredEnvironmentsShape = {
  enabled: () => appAtomRegistry.get(forgetRetiredEnvironmentsAtom),
  onEnabledChange: (listener) => appAtomRegistry.subscribe(forgetRetiredEnvironmentsAtom, listener),
  onForgotten: (environment) => appAtomRegistry.set(lastForgottenEnvironmentAtom, environment),
};
