import { StatusPill } from "../../../../components/patterns";
import { getDispatchPriorityLabel, getDispatchPriorityTone } from "../dispatches.adapter";
import type { DispatchPriority } from "../dispatches.types";

export function DispatchPriorityBadge({ priority }: { readonly priority: DispatchPriority }) {
  const tone = getDispatchPriorityTone(priority);
  const color = tone === "default" ? "var(--text-secondary)" : `var(--color-status-${tone})`;
  return <StatusPill label={getDispatchPriorityLabel(priority)} fg={color} bg={`color-mix(in srgb, ${color} 11%, var(--surface-panel))`} sm />;
}
