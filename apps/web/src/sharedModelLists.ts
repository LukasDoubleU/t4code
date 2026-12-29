import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  hasSharedModelList,
  modelListInstanceIds,
  readSharedModelList,
  type SharedModelList,
  type SharedModelListChange,
} from "@t3tools/shared/sharedModelLists";
import { type M, msg } from "gt-react";

import { toastManager } from "./components/ui/toast";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { type EnvironmentPresentation, readEnvironment } from "./state/environments";
import { environmentPresentations } from "./state/presentation";
import { serverEnvironment } from "./state/server";
import { readEnvironmentScope } from "./state/session";

export type SharedModelListGap = "offline" | "outdated" | "read-only" | "different";

/** Why an environment does not have `list` for `driver`, or null when it has. */
export function sharedModelListGap(
  environment: Pick<EnvironmentPresentation, "connection" | "serverConfig">,
  driver: ProviderDriverKind,
  list: SharedModelList,
  canWrite: boolean,
): SharedModelListGap | null {
  const config = environment.serverConfig;
  if (environment.connection.phase !== "connected" || config === null) return "offline";
  if (config.environment.capabilities.sharedModelLists !== true) return "outdated";
  if (
    config.settings.sharedModelLists[driver] === "all" &&
    hasSharedModelList(config.settings, driver, list)
  ) {
    return null;
  }
  return canWrite ? "different" : "read-only";
}

/** Writes to each environment on its own, so one that fails neither blocks nor hides the others. */
export async function writeSharedModelList(
  environmentIds: ReadonlyArray<EnvironmentId>,
  change: SharedModelListChange,
  m: M,
): Promise<void> {
  const failures = await Promise.all(
    environmentIds.map(async (environmentId) => {
      const label = readEnvironment(environmentId)?.label ?? environmentId;
      if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
        return m(
          msg`This connection lacks permission to change settings on ${{ environments: label }}.`,
        );
      }
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { setSharedModelList: change } } },
        { reportFailure: false },
      );
      if (result._tag === "Success") return null;
      const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
      return m(
        msg`Could not save on ${{ label }}: ${{
          error:
            (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
            m(msg("The save failed. Try reconnecting and saving again.")),
        }}`,
      );
    }),
  );
  const messages = failures.filter((failure) => failure !== null);
  if (messages.length === 0) return;
  toastManager.add({
    type: "error",
    title: m(msg("Model list not updated everywhere")),
    description: messages.join("\n"),
  });
}

/** After a change to a list shared by all environments, sends the saved list to the others. */
export function mirrorSharedModelLists(
  sourceId: EnvironmentId,
  saved: ServerSettings,
  patch: ServerSettingsPatch,
  m: M,
): void {
  const changedIds = new Set([
    ...(patch.setModelFavorites ?? []).map((change) => change.provider),
    ...(patch.setModelsHidden ?? []).map((change) => change.provider),
    ...(patch.setProviderModelOrder ? [patch.setProviderModelOrder.provider] : []),
  ]);
  for (const [key, scope] of Object.entries(saved.sharedModelLists)) {
    const driver = key as ProviderDriverKind;
    const instanceId = modelListInstanceIds(saved, driver).find((id) => changedIds.has(id));
    if (scope !== "all" || instanceId === undefined) continue;
    // Only environments that joined follow, so one the user took out keeps its own list.
    const joined = [...appAtomRegistry.get(environmentPresentations.presentationsAtom)]
      .filter(
        ([environmentId, { connection, serverConfig }]) =>
          environmentId !== sourceId &&
          connection.phase === "connected" &&
          serverConfig?.settings.sharedModelLists[driver] === "all",
      )
      .map(([environmentId]) => environmentId);
    void writeSharedModelList(
      joined,
      { driver, scope, list: readSharedModelList(saved, instanceId) },
      m,
    );
  }
}
