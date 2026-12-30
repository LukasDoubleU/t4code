import {
  mirrorSharedModelLists as mirrorSharedModelListsFrom,
  SHARED_MODEL_LIST_FAILURE_TITLE,
} from "@t3tools/client-runtime/shared-model-lists";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import type { M } from "gt-i18n";

import { alert } from "../ui/uikit.ts";
import { environmentPresentations } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

/** Sends a list all environments share on to the others, and names those that did not take it. */
export async function mirrorSharedModelLists(
  sourceId: EnvironmentId,
  saved: ServerSettings,
  patch: ServerSettingsPatch,
  m: M,
): Promise<void> {
  const failures = await mirrorSharedModelListsFrom(
    {
      registry: appAtomRegistry,
      presentationsAtom: environmentPresentations.presentationsAtom,
      updateSettings: serverEnvironment.updateSettings,
    },
    sourceId,
    saved,
    patch,
    m,
  );
  if (failures.length > 0) alert(m(SHARED_MODEL_LIST_FAILURE_TITLE), failures.join("\n"));
}
