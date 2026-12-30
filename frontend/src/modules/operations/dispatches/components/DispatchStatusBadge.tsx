import { StatusPill } from "../../../../components/patterns";
import { getDispatchStatusLabel, getDispatchStatusTone } from "../dispatches.adapter";
import type { DispatchStatus } from "../dispatches.types";

export function DispatchStatusBadge({ status }: { readonly status: DispatchStatus }) {
  const color = `var(--color-status-${getDispatchStatusTone(status)})`;
  return <StatusPill label={getDispatchStatusLabel(status)} fg={color} bg={`color-mix(in srgb, ${color} 11%, var(--surface-panel))`} sm />;
}
