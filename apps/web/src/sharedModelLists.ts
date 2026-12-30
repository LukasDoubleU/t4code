import {
  mirrorSharedModelLists as mirrorSharedModelListsFrom,
  SHARED_MODEL_LIST_FAILURE_TITLE,
  writeSharedModelList as writeSharedModelListOn,
} from "@t3tools/client-runtime/shared-model-lists";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  hasSharedModelList,
  type SharedModelList,
  type SharedModelListChange,
} from "@t3tools/shared/sharedModelLists";
import type { M } from "gt-react";

import { toastManager } from "./components/ui/toast";
import { appAtomRegistry } from "./rpc/atomRegistry";
import type { EnvironmentPresentation } from "./state/environments";
import { environmentPresentations } from "./state/presentation";
import { serverEnvironment } from "./state/server";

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

const client = {
  registry: appAtomRegistry,
  presentationsAtom: environmentPresentations.presentationsAtom,
  updateSettings: serverEnvironment.updateSettings,
};

function reportFailures(failures: ReadonlyArray<string>, m: M) {
  if (failures.length === 0) return;
  toastManager.add({
    type: "error",
    title: m(SHARED_MODEL_LIST_FAILURE_TITLE),
    description: failures.join("\n"),
  });
}

export async function writeSharedModelList(
  environmentIds: ReadonlyArray<EnvironmentId>,
  change: SharedModelListChange,
  m: M,
): Promise<void> {
  reportFailures(await writeSharedModelListOn(client, environmentIds, change, m), m);
}

export async function mirrorSharedModelLists(
  sourceId: EnvironmentId,
  saved: ServerSettings,
  patch: ServerSettingsPatch,
  m: M,
): Promise<void> {
  reportFailures(await mirrorSharedModelListsFrom(client, sourceId, saved, patch, m), m);
}
