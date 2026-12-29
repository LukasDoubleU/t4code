import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { applyServerSettingsPatch } from "./serverSettings.ts";
import { hasSharedModelList, readSharedModelList, shareModelLists } from "./sharedModelLists.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const main = ProviderInstanceId.make("claudeAgent");
const work = ProviderInstanceId.make("claude_work");
const off = ProviderInstanceId.make("claude_off");
const codex = ProviderInstanceId.make("codex");

const write = (settings: ServerSettings, patch: ServerSettingsPatch) =>
  shareModelLists(settings, applyServerSettingsPatch(settings, patch), patch.setSharedModelList);

// `main` has no entry of its own: the default slot counts before anyone sets it up.
const separate = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
  providerInstances: {
    [work]: { driver, config: { customModels: ["my-model"] } },
    [off]: { driver, enabled: false },
  },
  favorites: [
    { provider: main, model: "opus" },
    { provider: work, model: "my-model" },
    { provider: work, model: "haiku" },
    { provider: codex, model: "sol" },
  ],
  providerModelPreferences: {
    [main]: { hiddenModels: ["old"], modelOrder: ["opus", "sonnet", "old"] },
    [codex]: { hiddenModels: ["luna"], modelOrder: [] },
  },
});
const list = readSharedModelList(separate, main);
const shared = write(separate, { setSharedModelList: { driver, scope: "environment", list } });
const favoritesOf = (settings: ServerSettings, instanceId: ProviderInstanceId) =>
  settings.favorites?.flatMap(({ provider, model }) => (provider === instanceId ? [model] : []));

describe("shareModelLists", () => {
  it("copies the list to every instance of the driver and keeps custom models and other drivers", () => {
    for (const instanceId of [main, work, off]) {
      expect(readSharedModelList(shared, instanceId)).toEqual(list);
    }
    expect(favoritesOf(shared, work)).toEqual(["my-model", "opus"]);
    expect(favoritesOf(shared, codex)).toEqual(["sol"]);
    expect(shared.providerModelPreferences?.[codex]).toEqual(
      separate.providerModelPreferences?.[codex],
    );
  });

  it("applies a change that names one instance to the others", () => {
    const changed = [
      { setModelsHidden: [{ provider: off, model: "sonnet", hidden: true }] },
      { setModelsHidden: [{ provider: work, model: "old", hidden: false }] },
      { setModelFavorites: [{ provider: work, model: "sonnet", favorite: true }] },
      { setModelFavorites: [{ provider: main, model: "opus", favorite: false }] },
      // `work` does not offer "old", so its client leaves it out.
      { setProviderModelOrder: { provider: work, modelOrder: ["sonnet", "opus"] } },
    ].reduce<ServerSettings>(write, shared);
    for (const instanceId of [main, work, off]) {
      expect(readSharedModelList(changed, instanceId)).toEqual({
        favorites: ["sonnet"],
        hiddenModels: ["sonnet"],
        modelOrder: ["sonnet", "old", "opus"],
      });
    }
    expect(hasSharedModelList(changed, driver, readSharedModelList(changed, off))).toBe(true);
    expect(favoritesOf(changed, work)).toContain("my-model");
  });

  it("does not share a star on a custom model, or lose others when that model is deleted", () => {
    const starred = write(shared, {
      setModelFavorites: [{ provider: work, model: "my-model", favorite: false }],
    });
    expect(favoritesOf(starred, work)).toEqual(["opus"]);
    const deleted = write(shared, {
      providerInstances: { ...shared.providerInstances, [work]: { driver } },
    });
    expect(favoritesOf(deleted, main)).toEqual(["opus"]);
  });

  it("gives an added instance the shared list, over what an earlier one with its id left", () => {
    const added = ProviderInstanceId.make("claude_new");
    const next = write(
      write(shared, { setModelsHidden: [{ provider: added, model: "stale", hidden: true }] }),
      { providerInstances: { ...shared.providerInstances, [added]: { driver } } },
    );
    expect(readSharedModelList(next, added)).toEqual(list);
  });

  it("keeps the lists when turned off and lets them differ again", () => {
    const separateAgain = write(shared, { setSharedModelList: { driver, scope: "off" } });
    expect(readSharedModelList(separateAgain, work)).toEqual(list);
    const changed = write(separateAgain, {
      setModelsHidden: [{ provider: main, model: "opus", hidden: true }],
    });
    expect(readSharedModelList(changed, work)).toEqual(list);
  });
});
