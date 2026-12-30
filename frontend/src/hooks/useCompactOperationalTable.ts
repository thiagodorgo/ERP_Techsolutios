import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 1180px)";

function read() {
  return globalThis.window?.matchMedia?.(QUERY).matches ?? false;
}

function subscribe(onChange: () => void) {
  const media = globalThis.window?.matchMedia?.(QUERY);
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}

export function useCompactOperationalTable() {
  return useSyncExternalStore(subscribe, read, () => false);
}
