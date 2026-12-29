import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SharedModelListScope } from "@t3tools/contracts/settings";
import { modelListInstanceIds, readSharedModelList } from "@t3tools/shared/sharedModelLists";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import {
  useEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
} from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import {
  type SharedModelListGap,
  sharedModelListGap,
  writeSharedModelList,
} from "../../sharedModelLists";
import { type EnvironmentPresentation, useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";

const GAP_SETTLE_MS = 1_000;

function gapReason(gap: SharedModelListGap, resolve: MessageResolver): string {
  switch (gap) {
    case "offline":
      return resolve(msg("Not updated: not connected"));
    case "outdated":
      return resolve(msg("Not updated: its version doesn't support this yet"));
    case "read-only":
      return resolve(msg("Not updated: no permission to change its settings"));
    case "different":
      return resolve(msg("Not updated: uses a different list"));
  }
}

/** A list that was just sent looks different until its environment reports back; wait that out. */
function useSettledIds(ids: ReadonlyArray<string>): ReadonlySet<string> {
  const key = ids.join("\n");
  const [settledKey, setSettledKey] = useState(key);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer decides when a difference has lasted
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(key), GAP_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  const settled = new Set(settledKey.split("\n"));
  return new Set(ids.filter((id) => settled.has(id)));
}

/** One model list for all instances of a driver, here or on every environment. */
export function SharedModelListRows({
  environmentId,
  instanceId,
  driver,
  driverLabel,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly driverLabel: string;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const save = useUpdateEnvironmentModelPreferences(environmentId);
  const { environments } = useEnvironments();
  const writableIds = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const [saving, setSaving] = useState(false);

  const scope = settings.sharedModelLists[driver] ?? "off";
  const list = readSharedModelList(settings, instanceId);
  const siblings = modelListInstanceIds(settings, driver).filter((id) => id !== instanceId);
  const others = environments.filter((other) => other.environmentId !== environmentId);
  const gaps = others.flatMap((environment) => {
    const gap = sharedModelListGap(
      environment,
      driver,
      list,
      writableIds.has(environment.environmentId),
    );
    return gap === null ? [] : [{ environment, gap }];
  });
  const settledDifferent = useSettledIds(
    gaps.flatMap(({ environment, gap }) => (gap === "different" ? environment.environmentId : [])),
  );
  const shownGaps = gaps.filter(
    ({ environment, gap }) =>
      gap !== "different" || settledDifferent.has(environment.environmentId),
  );

  const instanceNames = (
    providerInstances: typeof settings.providerInstances,
    ids: ReadonlyArray<ProviderInstanceId>,
  ) => ids.map((id) => providerInstances[id]?.displayName?.trim() || driverLabel).join(", ");
  const environmentLine = ({ label, serverConfig }: EnvironmentPresentation) =>
    `${label}: ${
      serverConfig
        ? instanceNames(
            serverConfig.settings.providerInstances,
            modelListInstanceIds(serverConfig.settings, driver),
          )
        : driverLabel
    }`;
  const confirmReplace = (
    question: string,
    replaced: ReadonlyArray<string>,
    skipped: ReadonlyArray<string> = [],
  ) => {
    if (replaced.length === 0 && skipped.length === 0) return Promise.resolve(true);
    const replacement =
      replaced.length === 0
        ? []
        : [
            gt`This replaces which models are shown, their order and the favorites of:`,
            ...replaced,
            gt`Custom models stay as they are.`,
            "",
          ];
    return ensureLocalApi()
      .dialogs.confirm([question, ...replacement, ...skipped].join("\n"))
      .catch(() => false);
  };

  const run = (work: () => Promise<void>) => {
    setSaving(true);
    return work().finally(() => setSaving(false));
  };

  const shareHere = () =>
    run(async () => {
      const confirmed = await confirmReplace(
        gt`Use this model list for all ${{ provider: driverLabel }} providers?`,
        [instanceNames(settings.providerInstances, siblings)],
      );
      if (!confirmed) return;
      await save({ setSharedModelList: { driver, scope: "environment", list } });
    });

  const shareEverywhere = () =>
    run(async () => {
      const reachable = gaps.filter(({ gap }) => gap === "different");
      const skipped = gaps.filter(({ gap }) => gap !== "different");
      const confirmed = await confirmReplace(
        gt`Use this ${{ provider: driverLabel }} model list on all environments?`,
        reachable.map(({ environment }) => environmentLine(environment)),
        skipped.map(({ environment, gap }) => `${environment.label} · ${gapReason(gap, m)}`),
      );
      if (!confirmed) return;
      const change = { driver, scope: "all", list } as const;
      const result = await save({ setSharedModelList: change });
      if (result?._tag !== "Success") return;
      await writeSharedModelList(
        reachable.map(({ environment }) => environment.environmentId),
        change,
        m,
      );
    });

  const updateEnvironment = (environment: EnvironmentPresentation) =>
    run(async () => {
      const confirmed = await confirmReplace(
        gt`Use this ${{ provider: driverLabel }} model list on ${{ environment: environment.label }}?`,
        [environmentLine(environment)],
      );
      if (!confirmed) return;
      await writeSharedModelList([environment.environmentId], { driver, scope: "all", list }, m);
    });

  /** The lists stay; the environments that shared this one stop following it together. */
  const narrow = (next: Exclude<SharedModelListScope, "all"> | "off") =>
    run(async () => {
      const change = { driver, scope: next };
      const result = await save({ setSharedModelList: change });
      if (result?._tag !== "Success" || scope !== "all") return;
      const offline = gaps.filter(({ gap }) => gap === "offline");
      if (offline.length > 0) {
        toastManager.add({
          type: "warning",
          title: gt`Model list still shared elsewhere`,
          description: gt`Not connected, so not changed: ${{
            environments: offline.map(({ environment }) => environment.label).join(", "),
          }}.`,
        });
      }
      await writeSharedModelList(
        others.flatMap(({ environmentId: id, connection, serverConfig }) =>
          connection.phase === "connected" &&
          serverConfig?.settings.sharedModelLists[driver] === "all"
            ? id
            : [],
        ),
        change,
        m,
      );
    });

  // With one instance there is nothing to share, but a switch that is on needs a way off.
  const supported =
    environments.find((own) => own.environmentId === environmentId)?.serverConfig?.environment
      .capabilities.sharedModelLists === true;
  if (!supported || (scope === "off" && siblings.length === 0)) return null;
  return (
    <>
      <SettingsRow
        title={gt`Same models for all ${{ provider: driverLabel }} providers`}
        description={gt`Showing, ordering or starring a model in one applies to all of them, and to providers you add later.`}
        control={
          <Switch
            checked={scope !== "off"}
            disabled={!canWrite || saving}
            onCheckedChange={(checked) => void (checked ? shareHere() : narrow("off"))}
            aria-label={gt`Same models for all ${{ provider: driverLabel }} providers`}
          />
        }
      />
      {scope === "all" || (scope !== "off" && others.length > 0) ? (
        <SettingsRow
          title={gt`On all environments`}
          description={gt`Changes you make in this app also apply to ${{ provider: driverLabel }} on your other connected environments.`}
          control={
            <Switch
              checked={scope === "all"}
              disabled={!canWrite || saving}
              onCheckedChange={(checked) =>
                void (checked ? shareEverywhere() : narrow("environment"))
              }
              aria-label={gt`Share the ${{ provider: driverLabel }} model list with all environments`}
            />
          }
        >
          {scope === "all" && shownGaps.length > 0 ? (
            <ul className="mt-1 pb-2">
              {shownGaps.map(({ environment, gap }) => (
                <li
                  key={environment.environmentId}
                  className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted-foreground"
                >
                  <span className="min-w-0">
                    <span dir="auto" className="text-foreground">
                      {environment.label}
                    </span>
                    {" · "}
                    {gapReason(gap, m)}
                  </span>
                  {gap === "different" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canWrite || saving}
                      onClick={() => void updateEnvironment(environment)}
                    >
                      <T context="button, sends the model list to this environment">Update</T>
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </SettingsRow>
      ) : null}
    </>
  );
}
