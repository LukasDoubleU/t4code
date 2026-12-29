import {
  mirrorSharedModelLists as mirrorSharedModelListsFrom,
  SHARED_MODEL_LIST_FAILURE_TITLE,
} from "@t3tools/client-runtime/shared-model-lists";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import type { M } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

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
  if (failures.length > 0) Dialog.alert(m(SHARED_MODEL_LIST_FAILURE_TITLE), failures.join("\n"));
}
