import { useEffect } from "react";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../../state/atom-registry";

/** How many toasts are at the top of the screen. */
export const topToastCountAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:top-toast-count"),
);

/** Counts a toast at the top of the screen, so a notice nobody asked for waits instead of covering it. */
export function useTopToast(visible: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts the toast for as long as it is mounted
  useEffect(() => {
    if (!visible) return;
    appAtomRegistry.update(topToastCountAtom, (count) => count + 1);
    return () => appAtomRegistry.update(topToastCountAtom, (count) => count - 1);
  }, [visible]);
}
