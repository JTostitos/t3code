import { useAtomValue } from "@effect/atom-react";
import { forgottenEnvironmentText } from "@t3tools/client-runtime/connection";
import { useMessages } from "gt-react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";

import { Toast } from "../../components/ui/Toast";
import { topToastCountAtom } from "../../components/ui/topToast";
import { useBarInset } from "../../components/ui/useBarInset";
import {
  dismissRetiredEnvironmentNotice,
  retiredEnvironmentNoticesAtom,
  useRetiredEnvironmentNoticeExpiry,
} from "../../connection/retiredEnvironments";
import { MOBILE_MOTION } from "../../lib/designTokens";

/** Says which environment "Forget retired environments" just removed. */
export function RetiredEnvironmentNotice() {
  const resolve = useMessages();
  const top = useBarInset() + 8;
  const [next] = useAtomValue(retiredEnvironmentNoticesAtom);
  const covers = useAtomValue(topToastCountAtom) > 0;
  const notice = covers ? undefined : next;
  useRetiredEnvironmentNoticeExpiry(notice);
  if (notice === undefined) return null;
  // iOS presents sheets and modals above the whole React root, where they would hide the notice.
  return (
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
      <Animated.View
        entering={FadeIn.duration(MOBILE_MOTION.enter).reduceMotion(ReduceMotion.System)}
        exiting={FadeOut.duration(MOBILE_MOTION.exit).reduceMotion(ReduceMotion.System)}
        className="absolute inset-x-3"
        style={{ top }}
        pointerEvents="box-none"
        onAccessibilityEscape={dismissRetiredEnvironmentNotice}
      >
        <Toast singleLine tone="success" message={forgottenEnvironmentText(notice, resolve)} />
      </Animated.View>
    </FullWindowOverlay>
  );
}
