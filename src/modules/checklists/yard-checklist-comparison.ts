import type { ChecklistComponentType } from "./checklist.types.js";

export type YardComparisonState =
  | "comparable"
  | "missing_entry"
  | "missing_exit"
  | "incompatible_models";

export type YardComparisonComponent = {
  readonly componentKey: string;
  readonly label: string;
  readonly type: ChecklistComponentType;
  readonly value: unknown;
};

export type YardComparisonRun = {
  readonly runId: string;
  readonly templateId?: string;
  readonly templateVersion: number;
  readonly components: readonly YardComparisonComponent[];
};

export type YardEntryExitComparisonInput = {
  readonly entry?: YardComparisonRun;
  readonly exit?: YardComparisonRun;
};

export type YardEntryExitDifference = {
  readonly componentKey: string;
  readonly label: string;
  readonly entryValue: unknown;
  readonly exitValue: unknown;
  readonly worsened: boolean;
};

export type YardEntryExitComparison = {
  readonly state: YardComparisonState;
  readonly differences: readonly YardEntryExitDifference[];
};

const IGNORED_TYPES = new Set<ChecklistComponentType>(["signature", "acknowledgement"]);

/** Compara a prova vigente de entrada com a de saída sem converter ausência em zero. */
export function compareYardEntryExit(input: YardEntryExitComparisonInput): YardEntryExitComparison {
  if (!input.entry) return { state: "missing_entry", differences: [] };
  if (!input.exit) return { state: "missing_exit", differences: [] };
  if (
    input.entry.templateVersion !== input.exit.templateVersion ||
    (input.entry.templateId !== undefined &&
      input.exit.templateId !== undefined &&
      input.entry.templateId !== input.exit.templateId)
  ) {
    return { state: "incompatible_models", differences: [] };
  }

  const entryByKey = new Map(input.entry.components.map((component) => [component.componentKey, component]));
  const exitByKey = new Map(input.exit.components.map((component) => [component.componentKey, component]));
  const keys = [...new Set([...entryByKey.keys(), ...exitByKey.keys()])].sort();
  const differences: YardEntryExitDifference[] = [];

  for (const componentKey of keys) {
    const entry = entryByKey.get(componentKey);
    const exit = exitByKey.get(componentKey);
    const type = exit?.type ?? entry?.type;
    if (type === undefined || IGNORED_TYPES.has(type)) continue;

    const entryValue = entry?.value ?? null;
    const exitValue = exit?.value ?? null;
    const normalizedEntryValue = entryValue ?? null;
    const normalizedExitValue = exitValue ?? null;
    if (entryValue !== exitValue && !sameStructuredValue(normalizedEntryValue, normalizedExitValue)) {
      differences.push({
        componentKey,
        label: exit?.label ?? entry?.label ?? componentKey,
        entryValue: normalizedEntryValue,
        exitValue: normalizedExitValue,
        worsened: isWorsened(normalizedEntryValue, normalizedExitValue),
      });
    }
  }

  return { state: "comparable", differences };
}

function sameStructuredValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function isWorsened(entryValue: unknown, exitValue: unknown): boolean {
  return entryValue === "S" && (exitValue === "N" || exitValue === "A");
}
