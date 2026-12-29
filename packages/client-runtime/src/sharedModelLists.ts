import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  modelListInstanceIds,
  readSharedModelList,
  type SharedModelListChange,
} from "@t3tools/shared/sharedModelLists";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { errorDisplayMessage } from "./errors/index.ts";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./state/runtime.ts";

type Presentations = ReadonlyMap<
  EnvironmentId,
  Pick<EnvironmentPresentation, "connection" | "entry" | "serverConfig">
>;

export interface SharedModelListClient {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly presentationsAtom: Atom.Atom<Presentations>;
  readonly updateSettings: AtomCommand<
    {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly patch: ServerSettingsPatch };
    },
    unknown,
    unknown
  > & { readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean> };
}

/**
 * Writes to each environment on its own, so one that fails neither blocks nor hides the others.
 * Returns what to tell the user about each one that failed.
 */
export async function writeSharedModelList(
  client: SharedModelListClient,
  environmentIds: ReadonlyArray<EnvironmentId>,
  change: SharedModelListChange,
  m: M,
): Promise<ReadonlyArray<string>> {
  const presentations = client.registry.get(client.presentationsAtom);
  const failures = await Promise.all(
    environmentIds.map(async (environmentId) => {
      const label = presentations.get(environmentId)?.entry.target.label ?? environmentId;
      if (!client.registry.get(client.updateSettings.permissionAtom(environmentId))) {
        return m(
          msg`This connection lacks permission to change settings on ${{ environments: label }}.`,
        );
      }
      const result = await runAtomCommand(
        client.registry,
        client.updateSettings,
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
  return failures.filter((failure) => failure !== null);
}

/** The lists `patch` changed that all environments share, and the environments that follow them. */
export function sharedModelListMirrors(
  presentations: Presentations,
  sourceId: EnvironmentId,
  saved: ServerSettings,
  patch: ServerSettingsPatch,
): ReadonlyArray<{
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly change: SharedModelListChange;
}> {
  const changedIds = new Set([
    ...(patch.setModelFavorites ?? []).map((change) => change.provider),
    ...(patch.setModelsHidden ?? []).map((change) => change.provider),
    ...(patch.setProviderModelOrder ? [patch.setProviderModelOrder.provider] : []),
  ]);
  return Object.entries(saved.sharedModelLists).flatMap(([key, scope]) => {
    const driver = key as ProviderDriverKind;
    const instanceId = modelListInstanceIds(saved, driver).find((id) => changedIds.has(id));
    if (scope !== "all" || instanceId === undefined) return [];
    // Only environments that joined follow, so one the user took out keeps its own list.
    const environmentIds = [...presentations]
      .filter(
        ([environmentId, { connection, serverConfig }]) =>
          environmentId !== sourceId &&
          connection.phase === "connected" &&
          serverConfig?.settings.sharedModelLists[driver] === "all",
      )
      .map(([environmentId]) => environmentId);
    return environmentIds.length === 0
      ? []
      : [
          {
            environmentIds,
            change: { driver, scope, list: readSharedModelList(saved, instanceId) },
          },
        ];
  });
}

/**
 * After a change to a list shared by all environments, sends the saved list to the others. Every
 * client calls it after a model list write: a server only fans a list out to its own providers.
 */
export async function mirrorSharedModelLists(
  client: SharedModelListClient,
  sourceId: EnvironmentId,
  saved: ServerSettings,
  patch: ServerSettingsPatch,
  m: M,
): Promise<ReadonlyArray<string>> {
  const mirrors = sharedModelListMirrors(
    client.registry.get(client.presentationsAtom),
    sourceId,
    saved,
    patch,
  );
  const failures = await Promise.all(
    mirrors.map(({ environmentIds, change }) =>
      writeSharedModelList(client, environmentIds, change, m),
    ),
  );
  return failures.flat();
}

export const SHARED_MODEL_LIST_FAILURE_TITLE = msg("Model list not updated everywhere");
