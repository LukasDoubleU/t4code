// oxlint-disable effecttsgo/global-date -- Tests exercise the local calendar's DST boundary.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CALM_HOST_PRESSURE,
  severeHostPressureKinds,
  type HostPressure,
} from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it, vi } from "vite-plus/test";

import { hideHostPressure, shownHostPressureKinds } from "./hostPressureDismissals.ts";

const studio = EnvironmentId.make("studio");
const HOUR = 60 * 60 * 1000;
const machine = (overrides: Partial<HostPressure>) => {
  const pressure = { ...CALM_HOST_PRESSURE, ...overrides };
  return { environmentId: studio, pressure, kinds: severeHostPressureKinds(pressure) };
};

describe("host pressure dismissals", () => {
  it("raises no notice for a machine that is only busy", () => {
    const busy = machine({ cpu: "severe", io: "severe", severeSince: { cpu: 1_000, io: 1_000 } });
    expect(shownHostPressureKinds([], busy, 2_000)).toEqual([]);
  });

  it("hides until the problem clears, then shows its return", () => {
    const lowOnMemory = machine({ memory: "severe", severeSince: { memory: 1_000 } });
    const hidden = hideHostPressure([], [lowOnMemory], "untilClear", 5_000);
    expect(shownHostPressureKinds(hidden, lowOnMemory, 5_000 + 48 * HOUR)).toEqual([]);

    const returned = machine({ memory: "severe", severeSince: { memory: 90_000 } });
    expect(shownHostPressureKinds(hidden, returned, 100_000)).toEqual(["memory"]);
  });

  it("shows a timed hide again once its time passes", () => {
    const lowOnMemory = machine({ memory: "severe", severeSince: { memory: 1_000 } });
    const hidden = hideHostPressure([], [lowOnMemory], "hour", 5_000);
    expect(shownHostPressureKinds(hidden, lowOnMemory, 5_000 + HOUR - 1)).toEqual([]);
    expect(shownHostPressureKinds(hidden, lowOnMemory, 5_000 + HOUR)).toEqual(["memory"]);
  });

  it("keeps Tomorrow on the next calendar day across Nuuk's spring DST gap", () => {
    vi.stubEnv("TZ", "America/Nuuk");
    try {
      const lowOnMemory = machine({ memory: "severe", severeSince: { memory: 1_000 } });
      const lateFriday = new Date(2026, 2, 27, 23, 30).getTime();
      const saturdayMorning = new Date(2026, 2, 28, 9).getTime();
      const hidden = hideHostPressure([], [lowOnMemory], "tomorrow", lateFriday);
      expect(shownHostPressureKinds(hidden, lowOnMemory, saturdayMorning - 1)).toEqual([]);
      expect(shownHostPressureKinds(hidden, lowOnMemory, saturdayMorning)).toEqual(["memory"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps showing a different problem on the same machine", () => {
    const lowOnMemory = machine({ memory: "severe", severeSince: { memory: 1_000 } });
    const hidden = hideHostPressure([], [lowOnMemory], "untilClear", 5_000);
    const alsoFull = machine({
      memory: "severe",
      disk: "severe",
      severeSince: { memory: 1_000, disk: 6_000 },
    });
    expect(shownHostPressureKinds(hidden, alsoFull, 7_000)).toEqual(["disk"]);
  });
});
