import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

export function useNowMinute(): string {
  return useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot, minuteTick.getSnapshot);
}

const noTick = () => () => undefined;
const noTime = () => null;
const nowTenMinutes = () => `${minuteTick.getSnapshot().slice(0, -1)}0:00.000Z`;

/** Wakes its component six times an hour, or never while disabled. For windows of hours. */
export function useNowTenMinutes(enabled: boolean): string | null {
  const read = enabled ? nowTenMinutes : noTime;
  return useSyncExternalStore(enabled ? minuteTick.subscribe : noTick, read, read);
}
