import { useAtomValue } from "@effect/atom-react";
import { forgottenEnvironmentText } from "@t3tools/client-runtime/connection";
import { useMessages } from "gt-react-native";
import { useEffect } from "react";
import { ToastAndroid } from "react-native";

import {
  retiredEnvironmentNoticesAtom,
  useRetiredEnvironmentNoticeExpiry,
} from "../../connection/retiredEnvironments";

/**
 * Says which environment "Forget retired environments" just removed. Android gives each sheet a
 * window above the app's own, and only a system toast shows over those.
 */
export function RetiredEnvironmentNotice() {
  const resolve = useMessages();
  const [notice] = useAtomValue(retiredEnvironmentNoticesAtom);
  const message = notice && forgottenEnvironmentText(notice, resolve);
  useRetiredEnvironmentNoticeExpiry(notice);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the system toast, once for each notice
  useEffect(() => {
    if (notice && message) ToastAndroid.show(message, ToastAndroid.LONG);
  }, [notice, message]);
  return null;
}
