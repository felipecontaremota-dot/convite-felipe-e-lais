import { useSyncExternalStore } from "react";
const mounted = new Map<string, boolean>();
const listeners = new Set<() => void>();
export const hasOther = () =>
  [...mounted.values()].some((isReminder) => !isReminder);
export function registerModal(id: string, reminder = false) {
  const before = hasOther();
  mounted.set(id, reminder);
  if (before !== hasOther()) listeners.forEach((fn) => fn());
  return () => {
    const old = hasOther();
    mounted.delete(id);
    if (old !== hasOther()) listeners.forEach((fn) => fn());
  };
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export function useOtherModal() {
  return useSyncExternalStore(subscribe, hasOther, () => false);
}
