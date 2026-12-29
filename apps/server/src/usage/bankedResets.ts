import type { OrchestratorMcpResetCredits } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderResetCreditKind,
  ServerProviderResetCreditOption,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { remainingPercent } from "@t3tools/shared/usageLimits";

import { windowLimitsModel } from "@t3tools/shared/usageLimits";

const HOUR = 60 * 60_000;
/** With no other account ready, a wait longer than this is worth a banked reset. */
const SPEND_RESET_AFTER_WAIT_MS = 6 * HOUR;
/** A reset this close to lapsing is spent at its account's next usage limit, whatever the wait. */
const SPEND_RESET_BEFORE_LAPSE_MS = 48 * HOUR;

/** The instance's "Use banked resets automatically" switch, which also lets agents redeem them. */
export function usesBankedResets(
  settings: Pick<ServerSettings, "providerInstances">,
  instanceId: ProviderInstanceId,
): boolean {
  const config = settings.providerInstances[instanceId]?.config;
  return (
    typeof config === "object" &&
    config !== null &&
    (config as { readonly autoRedeemResetCredits?: unknown }).autoRedeemResetCredits === true
  );
}

// Claude's window ids. A Fable reset gives back Fable's share of the weekly window but does not
// refill it, so it frees only the Fable allowance.
const isSession = (window: ServerProviderUsageWindow) => window.id === "five_hour";
const isWeekly = (window: ServerProviderUsageWindow) => window.id === "seven_day";
const isFableWeekly = (window: ServerProviderUsageWindow) =>
  window.id.startsWith("seven_day_") && window.id.includes("fable");
const REFILLS: Record<
  ServerProviderResetCreditKind,
  (window: ServerProviderUsageWindow) => boolean
> = {
  session: isSession,
  weekly: isWeekly,
  fable: isFableWeekly,
  full: (window) => isSession(window) || isWeekly(window),
};

const resetMs = (window: ServerProviderUsageWindow) => {
  const at = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
};

const expiryMs = (option: ServerProviderResetCreditOption) => {
  const at = option.expiresAt === undefined ? Number.NaN : Date.parse(option.expiresAt);
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
};

function blockingWindows(
  limits: ServerProviderUsageLimits | undefined,
  model: string,
  now: number,
): ReadonlyArray<ServerProviderUsageWindow> {
  return (limits?.windows ?? []).filter(
    (window) =>
      (window.kind === "session" || window.kind === "weekly") &&
      windowLimitsModel(window, model) &&
      remainingPercent(window) < 1 &&
      resetMs(window) > now,
  );
}

/** Whether the reading shows a window that stops a turn on `model`. */
export const blocksModel = (
  limits: ServerProviderUsageLimits | undefined,
  model: string,
  now: number,
) => blockingWindows(limits, model, now).length > 0;

export interface BankedResetChoice {
  readonly option: ServerProviderResetCreditOption;
  /** `lapsing`: it expires soon. `longWait`: no other account is ready and the wait is long. */
  readonly reason: "lapsing" | "longWait";
  /** When the account would have been usable again without it. */
  readonly blockedUntil: number;
}

/**
 * The banked reset to redeem after a turn on `model` hit its account's usage limit, if any. It
 * must refill every window that blocks the model; of those that do, the one expiring first.
 */
export function chooseBankedReset(input: {
  readonly limits: ServerProviderUsageLimits | undefined;
  readonly model: string;
  readonly now: number;
  readonly anotherAccountReady: boolean;
}): BankedResetChoice | null {
  const blocking = blockingWindows(input.limits, input.model, input.now);
  if (blocking.length === 0) return null;
  const [option] = (input.limits?.resetCredits?.options ?? [])
    .filter((candidate) => {
      const kind = candidate.kind;
      return (
        candidate.availableCount > 0 &&
        kind !== undefined &&
        blocking.every((window) => REFILLS[kind](window))
      );
    })
    .sort((left, right) => expiryMs(left) - expiryMs(right));
  if (option === undefined) return null;
  const blockedUntil = Math.max(...blocking.map(resetMs));
  if (expiryMs(option) - input.now <= SPEND_RESET_BEFORE_LAPSE_MS) {
    return { option, reason: "lapsing", blockedUntil };
  }
  if (input.anotherAccountReady || blockedUntil - input.now <= SPEND_RESET_AFTER_WAIT_MS) {
    return null;
  }
  return { option, reason: "longWait", blockedUntil };
}

const waitsForBackgroundWork = (account: string) =>
  `The turn continues on ${account} once its running background agents and commands finish.`;

/**
 * The line a thread shows when a banked reset let its turn continue on the same account, or,
 * with `waitsForBackgroundWork`, when the turn waits for that account's background work first.
 */
export function bankedResetNotice(input: {
  readonly choice: BankedResetChoice;
  readonly account: string;
  readonly left: number;
  readonly time: (at: number) => string;
  readonly waitsForBackgroundWork?: boolean;
}): string {
  const { choice } = input;
  const why =
    choice.reason === "lapsing"
      ? choice.option.expiresAt === undefined
        ? "before it expires"
        : `before it expires at ${input.time(expiryMs(choice.option))}`
      : `instead of waiting until ${input.time(choice.blockedUntil)}`;
  const left =
    input.left === 0
      ? "No banked resets left."
      : `${input.left} banked ${input.left === 1 ? "reset" : "resets"} left.`;
  const redeemed = `Redeemed a banked reset on ${input.account} (${choice.option.label}) ${why}. ${left}`;
  return input.waitsForBackgroundWork === true
    ? `${redeemed} ${waitsForBackgroundWork(input.account)}`
    : redeemed;
}

/** The line a thread shows when another turn's reset already freed its account. */
export function justResetNotice(account: string, options?: { waitsForBackgroundWork?: boolean }) {
  const reset = `${account} was just reset with a banked reset.`;
  return options?.waitsForBackgroundWork === true
    ? `${reset} ${waitsForBackgroundWork(account)}`
    : `${reset} The turn continues there.`;
}

/** An account's banked resets as agents see them; none when it has none to redeem. */
export function agentResetCredits(
  credits: ServerProviderResetCredits | undefined,
  redeemable: boolean,
): OrchestratorMcpResetCredits | undefined {
  if (credits === undefined || credits.availableCount === 0) return undefined;
  return {
    availableCount: credits.availableCount,
    ...(credits.nextExpiresAt === undefined ? {} : { nextExpiresAt: credits.nextExpiresAt }),
    options: (credits.options ?? []).map((option) => ({
      creditId: option.creditId,
      label: option.label,
      ...(option.kind === undefined ? {} : { refills: option.kind }),
      availableCount: option.availableCount,
      ...(option.expiresAt === undefined ? {} : { expiresAt: option.expiresAt }),
    })),
    redeemable,
  };
}
