import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import * as Effect from "effect/Effect";

import type * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

/** Redeems one of an instance's banked resets, for Usage → Limits and for agents. */
export const redeemResetCredit = Effect.fn("redeemResetCredit")(function* (
  instances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  input: { readonly instanceId: ProviderInstanceId; readonly creditId?: string | undefined },
) {
  const refuse = (detail: string, cause?: unknown) =>
    new ProviderSetupError({
      instanceId: input.instanceId,
      operation: "consume-reset-credit",
      detail,
      ...(cause === undefined ? {} : { cause }),
    });
  const instance = yield* instances.getInstance(input.instanceId);
  if (instance === undefined || !instance.enabled) {
    return yield* refuse(instance ? "This provider is disabled." : "Provider instance not found.");
  }
  if (instance.consumeResetCredit === undefined) {
    return yield* refuse("This provider does not bank reset credits.");
  }
  const outcome = yield* instance
    .consumeResetCredit(input.creditId)
    .pipe(Effect.mapError((error) => refuse(error.detail, error)));
  return { outcome };
});
