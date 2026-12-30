import { useGT } from "gt-react";

import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function RetiredEnvironmentsSettings() {
  const gt = useGT();
  const setting = useSearchableSetting()("forget-retired-environments");
  const enabled = useClientSettings((settings) => settings.forgetRetiredEnvironments);
  const hydrated = useClientSettingsHydrated();
  return (
    <SettingsGroup>
      <SettingsRow
        {...setting}
        description={gt`When an environment you can't reach reports that it is retired, remove it from this device. This also deletes its pairing, cached threads, drafts and unsent messages here.`}
        control={
          <Switch
            aria-label={setting.title}
            checked={enabled}
            disabled={!hydrated}
            onCheckedChange={(forgetRetiredEnvironments) =>
              updateClientSettings({ forgetRetiredEnvironments })
            }
          />
        }
      />
    </SettingsGroup>
  );
}
