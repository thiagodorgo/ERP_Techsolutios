import { isDeepStrictEqual } from "node:util";

import { LegacyImportError } from "../legacy-import.types.js";

/** A parity row carries only an opaque identity and a verdict. Values never enter errors or logs. */
export type M02InspectionFieldParity = {
  readonly sourceTable: string;
  readonly sourceKeyRef: string;
  readonly sourceColumn: string;
  readonly matched: boolean;
};

export type M02MediaParity = M02InspectionFieldParity;

export type M02ReconciliationRow = {
  readonly sourceTable: string;
  readonly sourceKeyRef: string;
  /** Distingue peças de mídia da mesma linha legada; nunca entra no relatório ou no erro. */
  readonly originRef?: string;
  readonly fields: Readonly<Record<string, unknown>>;
};

function identity(row: Pick<M02ReconciliationRow, "sourceTable" | "sourceKeyRef" | "originRef">): string {
  return JSON.stringify([row.sourceTable, row.sourceKeyRef, row.originRef ?? null]);
}

function reconcileRows(
  expected: readonly M02ReconciliationRow[],
  observed: readonly M02ReconciliationRow[],
): M02InspectionFieldParity[] {
  const byIdentity = new Map(observed.map((row) => [identity(row), row]));
  const report: M02InspectionFieldParity[] = [];
  for (const row of expected) {
    const actual = byIdentity.get(identity(row));
    byIdentity.delete(identity(row));
    const columns = new Set([...Object.keys(row.fields), ...Object.keys(actual?.fields ?? {})]);
    if (columns.size === 0) columns.add("record");
    for (const sourceColumn of columns) {
      const hasExpected = Object.hasOwn(row.fields, sourceColumn);
      const hasActual = actual !== undefined && Object.hasOwn(actual.fields, sourceColumn);
      report.push({
        sourceTable: row.sourceTable,
        sourceKeyRef: row.sourceKeyRef,
        sourceColumn,
        matched: hasExpected && hasActual && isDeepStrictEqual(row.fields[sourceColumn], actual.fields[sourceColumn]),
      });
    }
  }
  for (const row of byIdentity.values()) {
    report.push({ sourceTable: row.sourceTable, sourceKeyRef: row.sourceKeyRef, sourceColumn: "record", matched: false });
  }
  return report;
}

export function reconcileM02InspectionSlice(
  expected: readonly M02ReconciliationRow[],
  observed: readonly M02ReconciliationRow[],
): M02InspectionFieldParity[] {
  return reconcileRows(expected, observed);
}

export function reconcileM02MediaSlice(
  expected: readonly M02ReconciliationRow[],
  observed: readonly M02ReconciliationRow[],
): M02MediaParity[] {
  return reconcileRows(expected, observed);
}

function safeToken(value: string): string {
  return /^[a-zA-Z0-9_.-]{1,128}$/.test(value) ? value : "opaque";
}

export function assertM02SliceReconciled(report: readonly M02InspectionFieldParity[]): void {
  const mismatch = report.find((row) => !row.matched);
  if (mismatch) {
    throw new LegacyImportError(
      "legacy_m02_reconciliation_mismatch",
      `${safeToken(mismatch.sourceTable)}:${safeToken(mismatch.sourceColumn)}:${safeToken(mismatch.sourceKeyRef)}`,
    );
  }
}
