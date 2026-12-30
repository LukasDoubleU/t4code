import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderResetCreditOption,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  agentResetCredits,
  bankedResetNotice,
  chooseBankedReset,
  usesBankedResets,
} from "./bankedResets.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-01T00:00:00.000Z");
const at = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + hours * HOUR));

const window = (
  id: string,
  usedPercent: number,
  resetsInHours: number,
): ServerProviderUsageWindow => ({
  id,
  kind: id === "five_hour" ? "session" : "weekly",
  label: id,
  usedPercent,
  resetsAt: at(resetsInHours),
});

const option = (
  kind: NonNullable<ServerProviderResetCreditOption["kind"]>,
  expiresInHours?: number,
): ServerProviderResetCreditOption => ({
  creditId: `${kind}_credit`,
  label: `${kind} reset`,
  description: "Refills a limit.",
  kind,
  availableCount: 1,
  ...(expiresInHours === undefined ? {} : { expiresAt: at(expiresInHours) }),
});

const limits = (
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  options: ReadonlyArray<ServerProviderResetCreditOption>,
): ServerProviderUsageLimits => ({
  checkedAt: at(0),
  windows,
  resetCredits: {
    availableCount: options.reduce((sum, credit) => sum + credit.availableCount, 0),
    options,
  },
});

const choose = (
  input: ServerProviderUsageLimits,
  anotherAccountReady = false,
  model = "claude-opus-5-5",
) => chooseBankedReset({ limits: input, model, now: NOW, anotherAccountReady });

describe("chooseBankedReset", () => {
  const weeklyBlocked = [window("five_hour", 20, 2), window("seven_day", 100, 72)];

  it("spends the reset that refills the blocking window when the wait is long and no account is ready", () => {
    expect(
      choose(limits(weeklyBlocked, [option("session", 100), option("weekly", 300)])),
    ).toMatchObject({ option: { creditId: "weekly_credit" }, reason: "longWait" });
  });

  it("keeps a reset that would not end a long wait", () => {
    // Another account is ready, or the window frees up within 6 hours.
    expect(choose(limits(weeklyBlocked, [option("weekly", 300)]), true)).toBeNull();
    expect(
      choose(
        limits([window("five_hour", 100, 5), window("seven_day", 40, 72)], [option("full", 300)]),
      ),
    ).toBeNull();
    // Nothing that refills the weekly window is banked.
    expect(choose(limits(weeklyBlocked, [option("session", 100)]))).toBeNull();
  });

  it("spends a reset about to lapse at any usage limit, even with another account ready", () => {
    const shortWait = [window("five_hour", 100, 1), window("seven_day", 40, 72)];
    expect(choose(limits(shortWait, [option("session", 47)]), true)).toMatchObject({
      option: { creditId: "session_credit" },
      reason: "lapsing",
    });
    expect(choose(limits(shortWait, [option("session", 49)]), true)).toBeNull();
  });

  it("takes the matching reset that expires first", () => {
    expect(
      choose(limits(weeklyBlocked, [option("weekly", 400), option("full", 200)])),
    ).toMatchObject({ option: { creditId: "full_credit" } });
  });

  it("needs one reset that refills every blocking window", () => {
    const both = [window("five_hour", 100, 4), window("seven_day", 100, 72)];
    expect(choose(limits(both, [option("weekly", 300)]))).toBeNull();
    expect(choose(limits(both, [option("weekly", 300), option("full", 400)]))).toMatchObject({
      option: { creditId: "full_credit" },
      blockedUntil: NOW + 72 * HOUR,
    });
  });

  it("frees Fable's weekly allowance only with a Fable reset, and only for a Fable turn", () => {
    const fable = [
      window("five_hour", 10, 2),
      window("seven_day", 50, 72),
      window("seven_day_fable", 100, 72),
    ];
    expect(
      choose(
        limits(fable, [option("weekly", 300), option("fable", 400)]),
        false,
        "claude-fable-5-2",
      ),
    ).toMatchObject({ option: { creditId: "fable_credit" } });
    // An Opus turn is not held back by Fable's allowance.
    expect(choose(limits(fable, [option("fable", 400)]))).toBeNull();
  });

  it("does nothing without a blocking window or a reset of a known kind", () => {
    expect(choose(limits([window("seven_day", 60, 72)], [option("weekly", 10)]))).toBeNull();
    const { kind: _kind, ...unknownKind } = option("weekly", 10);
    expect(choose(limits(weeklyBlocked, [unknownKind]))).toBeNull();
  });
});

describe("bankedResetNotice", () => {
  const time = (value: number) => DateTime.formatIso(DateTime.makeUnsafe(value)).slice(11, 16);

  it("names the reset, why it was used, and how many are left", () => {
    expect(
      bankedResetNotice({
        choice: { option: option("weekly"), reason: "longWait", blockedUntil: NOW + 3 * HOUR },
        account: "Work",
        left: 2,
        time,
      }),
    ).toBe(
      "Redeemed a banked reset on Work (weekly reset) instead of waiting until 03:00. 2 banked resets left.",
    );
    expect(
      bankedResetNotice({
        choice: { option: option("full", 5), reason: "lapsing", blockedUntil: NOW + HOUR },
        account: "Work",
        left: 0,
        time,
      }),
    ).toBe(
      "Redeemed a banked reset on Work (full reset) before it expires at 05:00. No banked resets left.",
    );
  });
});

describe("usesBankedResets", () => {
  const instanceId = ProviderInstanceId.make("claude_work");

  it("is on only when the instance's switch is", () => {
    const settings = (config: unknown) => ({
      providerInstances: { [instanceId]: { driver: "claudeAgent", config } },
    });
    expect(usesBankedResets(settings({ autoRedeemResetCredits: true }) as never, instanceId)).toBe(
      true,
    );
    expect(usesBankedResets(settings({}) as never, instanceId)).toBe(false);
    expect(usesBankedResets({ providerInstances: {} }, instanceId)).toBe(false);
  });
});

describe("agentResetCredits", () => {
  it("lists what each reset refills, and nothing for an account with none", () => {
    expect(
      agentResetCredits(
        { availableCount: 1, nextExpiresAt: at(5), options: [option("weekly", 5)] },
        true,
      ),
    ).toEqual({
      availableCount: 1,
      nextExpiresAt: at(5),
      options: [
        {
          creditId: "weekly_credit",
          label: "weekly reset",
          refills: "weekly",
          availableCount: 1,
          expiresAt: at(5),
        },
      ],
      redeemable: true,
    });
    expect(agentResetCredits({ availableCount: 0 }, true)).toBeUndefined();
  });
});
