import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";

import { readCustomModelEntries } from "./model.ts";

type ModelListSettings = Pick<
  ServerSettings,
  "favorites" | "providerInstances" | "providerModelPreferences"
>;
export type SharedModelListChange = NonNullable<ServerSettingsPatch["setSharedModelList"]>;
export type SharedModelList = NonNullable<SharedModelListChange["list"]>;

/** Every instance of a driver: disabled ones too, and its default slot even before it is set up. */
export function modelListInstanceIds(
  settings: Pick<ServerSettings, "providerInstances">,
  driver: ProviderDriverKind,
): ProviderInstanceId[] {
  const defaultId = defaultInstanceIdForDriver(driver);
  const ids = Object.entries(settings.providerInstances)
    .filter(([, instance]) => instance.driver === driver)
    .map(([id]) => ProviderInstanceId.make(id));
  return Object.hasOwn(settings.providerInstances, defaultId) ? ids : [defaultId, ...ids];
}

function customModelSlugs(settings: ModelListSettings, instanceId: ProviderInstanceId) {
  const config = settings.providerInstances[instanceId]?.config;
  return new Set(
    readCustomModelEntries(
      (config as { readonly customModels?: unknown } | null | undefined)?.customModels,
    ).map((entry) => entry.slug),
  );
}

/** An instance's list without the stars on its own custom models, which stay with the instance. */
export function readSharedModelList(
  settings: ModelListSettings,
  instanceId: ProviderInstanceId,
  custom: ReadonlySet<string> = customModelSlugs(settings, instanceId),
): SharedModelList {
  const preferences = settings.providerModelPreferences?.[instanceId];
  return {
    favorites: (settings.favorites ?? [])
      .filter((favorite) => favorite.provider === instanceId && !custom.has(favorite.model))
      .map((favorite) => favorite.model),
    hiddenModels: preferences?.hiddenModels ?? [],
    modelOrder: preferences?.modelOrder ?? [],
  };
}

function writeSharedModelList<Settings extends ModelListSettings>(
  settings: Settings,
  instanceId: ProviderInstanceId,
  list: SharedModelList,
): Settings {
  const custom = customModelSlugs(settings, instanceId);
  return {
    ...settings,
    favorites: [
      ...(settings.favorites ?? []).filter(
        (favorite) => favorite.provider !== instanceId || custom.has(favorite.model),
      ),
      ...list.favorites
        .filter((model) => !custom.has(model))
        .map((model) => ({ provider: instanceId, model })),
    ],
    providerModelPreferences: {
      ...settings.providerModelPreferences,
      [instanceId]: { hiddenModels: list.hiddenModels, modelOrder: list.modelOrder },
    },
  };
}

const sameMembers = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) => {
  const members = new Set(right);
  return new Set(left).size === members.size && left.every((model) => members.has(model));
};

/** Whether every instance of `driver` already has `list`. */
export function hasSharedModelList(
  settings: ModelListSettings,
  driver: ProviderDriverKind,
  list: SharedModelList,
): boolean {
  return modelListInstanceIds(settings, driver).every((instanceId) => {
    const custom = customModelSlugs(settings, instanceId);
    const own = readSharedModelList(settings, instanceId, custom);
    return (
      sameMembers(
        own.favorites,
        list.favorites.filter((model) => !custom.has(model)),
      ) &&
      sameMembers(own.hiddenModels, list.hiddenModels) &&
      sameOrder(own.modelOrder, list.modelOrder)
    );
  });
}

const without = (models: ReadonlyArray<string>, others: ReadonlyArray<string>) => {
  const excluded = new Set(others);
  return models.filter((model) => !excluded.has(model));
};

const sameOrder = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((model, index) => model === right[index]);

/** A client sends the models its instance offers; the others stay behind the one they followed. */
function withUnlistedModels(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (after.length === 0) return after;
  const listed = new Set(after);
  const merged = [...after];
  before.forEach((model, index) => {
    if (listed.has(model)) return;
    listed.add(model);
    const previous = before[index - 1];
    merged.splice(previous === undefined ? 0 : merged.indexOf(previous) + 1, 0, model);
  });
  return merged;
}

function followChanges(
  previous: ServerSettings,
  next: ServerSettings,
  driver: ProviderDriverKind,
): ServerSettings {
  const known = new Set(modelListInstanceIds(previous, driver));
  const ids = modelListInstanceIds(next, driver);
  const members = ids.filter((instanceId) => known.has(instanceId));
  const starred: string[] = [];
  const unstarred: string[] = [];
  const hidden: string[] = [];
  const shown: string[] = [];
  let modelOrder: ReadonlyArray<string> | undefined;
  for (const instanceId of members) {
    // Adding or deleting a custom model is not a change to the star on it.
    const custom = new Set([
      ...customModelSlugs(previous, instanceId),
      ...customModelSlugs(next, instanceId),
    ]);
    const before = readSharedModelList(previous, instanceId, custom);
    const after = readSharedModelList(next, instanceId, custom);
    starred.push(...without(after.favorites, before.favorites));
    unstarred.push(...without(before.favorites, after.favorites));
    hidden.push(...without(after.hiddenModels, before.hiddenModels));
    shown.push(...without(before.hiddenModels, after.hiddenModels));
    if (!sameOrder(before.modelOrder, after.modelOrder)) {
      modelOrder = withUnlistedModels(before.modelOrder, after.modelOrder);
    }
  }

  let settings = next;
  if (
    modelOrder !== undefined ||
    [starred, unstarred, hidden, shown].some((models) => models.length > 0)
  ) {
    for (const instanceId of members) {
      const own = readSharedModelList(settings, instanceId);
      settings = writeSharedModelList(settings, instanceId, {
        favorites: [...new Set([...without(own.favorites, unstarred), ...starred])],
        hiddenModels: [...new Set([...without(own.hiddenModels, shown), ...hidden])],
        modelOrder: modelOrder ?? own.modelOrder,
      });
    }
  }
  const [first] = members;
  if (first === undefined) return settings;
  return ids
    .filter((instanceId) => !known.has(instanceId))
    .reduce(
      (current, instanceId) =>
        writeSharedModelList(current, instanceId, readSharedModelList(current, first)),
      settings,
    );
}

/**
 * Keeps one model list across the instances of each driver that shares it. It compares the settings
 * before and after a write, so it also covers a client that names a single instance because it does
 * not know the switch, and an instance added by that write.
 */
export function shareModelLists(
  previous: ServerSettings,
  next: ServerSettings,
  change?: SharedModelListChange,
): ServerSettings {
  let settings = next;
  if (change) {
    const { [change.driver]: _replaced, ...others } = next.sharedModelLists;
    settings = {
      ...next,
      sharedModelLists:
        change.scope === "off" ? others : { ...others, [change.driver]: change.scope },
    };
    if (change.list) {
      for (const instanceId of modelListInstanceIds(settings, change.driver)) {
        settings = writeSharedModelList(settings, instanceId, change.list);
      }
    }
  }
  for (const driver of Object.keys(settings.sharedModelLists) as ProviderDriverKind[]) {
    if (change?.driver === driver && change.list) continue;
    settings = followChanges(previous, settings, driver);
  }
  return settings;
}
