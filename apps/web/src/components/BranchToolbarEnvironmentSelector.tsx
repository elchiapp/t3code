import { ComposerControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { foldSearchText } from "@t3tools/shared/path";
import { PlusIcon, ScaleIcon } from "lucide-react";
import { Fragment, memo, useRef, useState } from "react";
import { T, useGT } from "gt-react";

import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { ADD_TO_MACHINE_LABEL_CLASS, type EnvironmentOption } from "./BranchToolbar.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { isProjectPinShortcut, ProjectPinButton } from "./ProjectPinButton";
import { useComposerMenuProps } from "./chat/composerEventScope";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "./ui/combobox";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";

interface BranchToolbarEnvironmentSelectorProps {
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onAddToMachine?: (() => void) | undefined;
}

// Action values cannot collide with server-minted environment IDs.
const AUTO_VALUE = "action:auto";
const ADD_MACHINE_VALUE = "action:add-machine";
const environmentValue = (id: EnvironmentId) => `env:${id}`;

export const BranchToolbarEnvironmentSelector = memo(function BranchToolbarEnvironmentSelector({
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  environmentId,
  availableEnvironments,
  onEnvironmentChange,
  onAddToMachine,
}: BranchToolbarEnvironmentSelectorProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const highlightedValueRef = useRef<string | null>(null);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const composerFloatingLayerProps = useComposerMenuProps();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "composer.host");
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const orderedEnvironments = useOrderWhileOpen(
    availableEnvironments,
    (env) => env.environmentId,
    open,
  );
  const activeEnvironment =
    availableEnvironments.find((env) => env.environmentId === environmentId) ?? null;

  const autoLabel = autoEnvironmentLabel ?? gt`Auto balance`;
  const addMachineLabel = gt`Add to another machine`;
  const triggerLabel = autoEnvironmentLabel ?? activeEnvironment?.label ?? gt`Run on`;
  const selectedValue = autoEnvironmentLabel ? AUTO_VALUE : environmentValue(environmentId);

  const normalizedQuery = foldSearchText(searchQuery.trim());
  const isSearching = normalizedQuery.length > 0;
  const showAutoOption =
    Boolean(onAutoEnvironment) &&
    (!isSearching || foldSearchText(autoLabel).includes(normalizedQuery));
  const filteredEnvironments = isSearching
    ? orderedEnvironments.filter((env) => foldSearchText(env.label).includes(normalizedQuery))
    : orderedEnvironments;
  const showAddMachineOption =
    Boolean(onAddToMachine) &&
    (!isSearching || foldSearchText(addMachineLabel).includes(normalizedQuery));

  const allItemValues = [
    ...(onAutoEnvironment ? [AUTO_VALUE] : []),
    ...orderedEnvironments.map((env) => environmentValue(env.environmentId)),
    ...(onAddToMachine ? [ADD_MACHINE_VALUE] : []),
  ];
  const filteredItemValues = [
    ...(showAutoOption ? [AUTO_VALUE] : []),
    ...filteredEnvironments.map((env) => environmentValue(env.environmentId)),
    ...(showAddMachineOption ? [ADD_MACHINE_VALUE] : []),
  ];
  const labelByValue = new Map<string, string>([
    ...(onAutoEnvironment ? [[AUTO_VALUE, autoLabel] as const] : []),
    ...orderedEnvironments.map((env) => [environmentValue(env.environmentId), env.label] as const),
    ...(onAddToMachine ? [[ADD_MACHINE_VALUE, addMachineLabel] as const] : []),
  ]);

  // Match the xs control's height and padding: the composer strip has no min-height,
  // and its glass seam assumes that height even when this label is the only control.
  if (envLocked || (onEnvironmentChange === undefined && onAddToMachine === undefined)) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        <EnvironmentMachineIcon
          kind={activeEnvironment?.machine ?? "server"}
          className="size-3 shrink-0"
        />
        <ComposerContextLabel>
          <span dir={activeEnvironment ? textDirection(activeEnvironment.label) : undefined}>
            {activeEnvironment?.label ?? gt`Run on`}
          </span>
        </ComposerContextLabel>
      </span>
    );
    return (
      <SharedTooltipTrigger render={lockedRow} label={activeEnvironment?.label ?? gt`Run on`} />
    );
  }

  return (
    <Combobox
      items={allItemValues}
      filteredItems={filteredItemValues}
      filter={null}
      autoHighlight
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setSearchQuery("");
          highlightedValueRef.current = null;
        }
      }}
      itemToStringLabel={(value) => labelByValue.get(value) ?? value}
      value={selectedValue}
      onItemHighlighted={(value) => {
        highlightedValueRef.current = typeof value === "string" ? value : null;
      }}
      onValueChange={(value) => {
        if (!value) return;
        setOpen(false);
        setSearchQuery("");
        highlightedValueRef.current = null;
        if (value === ADD_MACHINE_VALUE) {
          onAddToMachine?.();
        } else if (value === AUTO_VALUE) {
          onAutoEnvironment?.();
        } else if (value.startsWith("env:")) {
          onEnvironmentChange?.(value.slice(4) as EnvironmentId);
        }
      }}
    >
      <SharedTooltipTrigger
        render={
          <ComboboxTrigger
            render={
              <ComposerControl
                size="xs"
                className="min-w-0 max-w-full"
                aria-label={gt`Run on`}
                data-composer-shortcut="composer.host"
                data-composer-context-control
              />
            }
          />
        }
        label={
          <>
            {triggerLabel}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {autoEnvironmentLabel ? (
          <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <EnvironmentMachineIcon
            kind={activeEnvironment?.machine ?? "server"}
            className="size-3 shrink-0"
          />
        )}
        <ComposerContextLabel>
          <span dir={triggerLabel ? textDirection(triggerLabel) : undefined}>{triggerLabel}</span>
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <ComboboxPopup
        align="start"
        side="top"
        className="w-64 overflow-hidden"
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (env) => env.environmentId,
            (env) => setEnvironmentPinned(env.environmentId, !env.pinned),
          )
        }
        {...composerFloatingLayerProps}
      >
        <ComboboxSearchInput
          aria-label={gt`Search hosts`}
          placeholder={gt`Search hosts...`}
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const highlighted = highlightedValueRef.current;
            if (highlighted?.startsWith("env:") && isProjectPinShortcut(event, keybindings)) {
              const targetId = highlighted.slice(4) as EnvironmentId;
              const env = orderedEnvironments.find(
                (candidate) => candidate.environmentId === targetId,
              );
              if (env) {
                event.preventDefault();
                event.stopPropagation();
                setEnvironmentPinned(env.environmentId, !env.pinned);
              }
            }
          }}
        />
        <ComboboxEmpty>
          <T>No hosts found.</T>
        </ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-56">
          {!isSearching ? (
            <div className="px-2 py-1 font-medium text-muted-foreground text-xs">
              <T>Run on</T>
            </div>
          ) : null}
          {showAutoOption ? (
            <ComboboxItem
              value={AUTO_VALUE}
              onClick={() => {
                if (autoEnvironmentLabel) onAutoEnvironment?.();
              }}
            >
              <span className="flex w-full min-w-0 items-center gap-1.5">
                <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{autoLabel}</span>
              </span>
            </ComboboxItem>
          ) : null}
          {filteredEnvironments.map((env, index) => {
            const showPinnedBreak =
              !isSearching &&
              isPinnedSectionBoundary(
                filteredEnvironments,
                index,
                (candidate) => candidate.pinned === true,
              );
            const itemValue = environmentValue(env.environmentId);
            return (
              <Fragment key={env.environmentId}>
                {showPinnedBreak ? (
                  <div
                    aria-hidden="true"
                    data-slot="combobox-separator"
                    className="mx-2 my-1 h-px bg-border"
                  />
                ) : null}
                <ComboboxItem
                  value={itemValue}
                  data-pin-item-id={env.environmentId}
                  disabled={
                    onEnvironmentChange === undefined && env.environmentId !== environmentId
                  }
                >
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <EnvironmentMachineIcon kind={env.machine} className="size-3 shrink-0" />
                    <span className="min-w-0 flex-1 truncate" dir={textDirection(env.label)}>
                      {env.label}
                    </span>
                    <ProjectPinButton
                      name={env.label}
                      pinned={env.pinned === true}
                      shortcutLabel={pinShortcutLabel}
                      onToggle={() => setEnvironmentPinned(env.environmentId, !env.pinned)}
                    />
                  </span>
                </ComboboxItem>
              </Fragment>
            );
          })}
          {showAddMachineOption ? (
            <ComboboxItem value={ADD_MACHINE_VALUE}>
              <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                <PlusIcon aria-hidden="true" className="size-3" />
                {addMachineLabel}
              </span>
            </ComboboxItem>
          ) : null}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
});
