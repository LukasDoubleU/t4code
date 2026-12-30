import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const allowed = ProviderInstanceId.make("claude-allowed");
const kept = ProviderInstanceId.make("claude-kept");
const empty = ProviderInstanceId.make("claude-empty");

const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:banked-resets"),
  requestNamespace: "client:banked-resets",
  thread: undefined,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const credits = (count: number): ServerProviderResetCredits => ({
  availableCount: count,
  nextExpiresAt: "2026-12-08T00:00:00.000Z",
  nextCreditId: "weekly_credit",
  options: [
    {
      creditId: "weekly_credit",
      label: "Weekly reset",
      description: "Refills your weekly limit.",
      kind: "weekly",
      availableCount: count,
      expiresAt: "2026-12-08T00:00:00.000Z",
    },
  ],
});

const provider = (
  instanceId: ProviderInstanceId,
  resetCredits?: ServerProviderResetCredits,
): ServerProvider => ({
  instanceId,
  driver: claude,
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-12-01T00:00:00.000Z",
    windows: [],
    ...(resetCredits === undefined ? {} : { resetCredits }),
  },
});

const layerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-banked-resets-",
}).pipe(Layer.provide(NodeServices.layer));

/** A fake account per instance; a redemption records its credit and spends one reset. */
const makeService = () => {
  const redeemed: Array<string | undefined> = [];
  let providers = [provider(allowed, credits(2)), provider(kept, credits(1)), provider(empty)];
  const instance = (instanceId: ProviderInstanceId) =>
    ({
      instanceId,
      enabled: true,
      consumeResetCredit: (creditId: string | undefined) =>
        Effect.sync(() => {
          redeemed.push(creditId);
          providers = providers.map((entry) =>
            entry.instanceId === instanceId ? provider(instanceId, credits(1)) : entry,
          );
          return "reset" as const;
        }),
    }) as unknown as ProviderInstance;
  const layer = OrchestratorMcpService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        layerConfig,
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        ServerSettings.layerTest({
          providerInstances: {
            [allowed]: { driver: claude, config: { autoRedeemResetCredits: true } },
            [kept]: { driver: claude },
            [empty]: { driver: claude, config: { autoRedeemResetCredits: true } },
          },
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.sync(() => providers),
        }),
        Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
          getInstance: (instanceId) => Effect.succeed(instance(instanceId)),
          listInstances: Effect.succeed([]),
          listUnavailable: Effect.succeed([]),
          streamChanges: Stream.empty,
          subscribeChanges: Effect.never,
        }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      ),
    ),
  );
  return { redeemed, layer };
};

describe("banked resets for agents", () => {
  it.effect("lists each account's banked resets and whether agents may redeem them", () => {
    const { layer } = makeService();
    return Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const byInstance = new Map(
        (yield* service.capabilities(scope)).providers.map((entry) => [
          entry.providerInstanceId,
          entry.resetCredits,
        ]),
      );
      assert.deepEqual(byInstance.get(allowed), {
        availableCount: 2,
        nextExpiresAt: "2026-12-08T00:00:00.000Z",
        options: [
          {
            creditId: "weekly_credit",
            label: "Weekly reset",
            refills: "weekly",
            availableCount: 2,
            expiresAt: "2026-12-08T00:00:00.000Z",
          },
        ],
        redeemable: true,
      });
      assert.isFalse(byInstance.get(kept)?.redeemable);
      assert.isUndefined(byInstance.get(empty));
    }).pipe(Effect.provide(layer));
  });

  it.effect("redeems one when the account's switch allows it, and says what is left", () => {
    const { layer, redeemed } = makeService();
    return Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const result = yield* service.redeemReset({
        providerInstanceId: allowed,
        creditId: "weekly_credit",
      });
      assert.equal(result.outcome, "reset");
      assert.equal(result.resetCredits?.availableCount, 1);
      assert.deepEqual(redeemed, ["weekly_credit"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses an account whose switch is off, without redeeming", () => {
    const { layer, redeemed } = makeService();
    return Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const failure = yield* Effect.flip(service.redeemReset({ providerInstanceId: kept }));
      assert.equal(failure.code, "capability_denied");
      assert.deepEqual(redeemed, []);
    }).pipe(Effect.provide(layer));
  });
});
