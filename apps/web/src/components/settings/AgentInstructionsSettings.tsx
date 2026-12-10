import { useGT } from "gt-react";
import { useRef } from "react";

import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function AgentInstructionsSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const { targets } = useSettingsScope();
  const scopeKey = targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",");
  const edited = useRef(false);
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["agentInstructions"]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["agentInstructions"]}
      {...searchableSetting("agent-instructions")}
      description={gt`Injected into every thread turn across all harnesses and inference providers on this environment.`}
      resetAction={
        mixed || settings.agentInstructions !== "" ? (
          <SettingResetButton
            ariaLabel={gt`Reset global agent instructions to default`}
            onClick={() => updateSettings({ agentInstructions: "" })}
          />
        ) : null
      }
    >
      <div className="mt-3 max-w-2xl pb-3.5">
        <Textarea
          key={`${scopeKey}:${mixed}:${settings.agentInstructions}`}
          aria-label={gt`Global agent instructions`}
          onChange={() => {
            edited.current = true;
          }}
          rows={6}
          defaultValue={mixed ? "" : settings.agentInstructions}
          placeholder={
            mixed
              ? gt`Mixed. Enter instructions to apply to all selected environments.`
              : gt`Shared rules injected for every agent, harness, and model on this environment.`
          }
          onBlur={(event) => {
            const value = event.target.value.trim();
            if (edited.current && (mixed || value !== settings.agentInstructions))
              updateSettings({ agentInstructions: value });
            edited.current = false;
          }}
        />
      </div>
    </SettingsRow>
  );
}
