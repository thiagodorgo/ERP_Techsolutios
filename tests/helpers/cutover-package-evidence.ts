import { createHash } from "node:crypto";

type Fields = Record<string, unknown>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, child]) => [key, canonical(child)]));
}

/** Fecha um recibo com o digest do próprio conteúdo. */
export function sealReceipt<T extends Fields>(content: T): T & { readonly integrity_sha256: string } {
  return { ...content, integrity_sha256: createHash("sha256").update(JSON.stringify(canonical(content))).digest("hex") };
}

/** Medições inventadas, na FORMA que o selo exige. Servem só para exercitar o selo em memória;
 * nenhuma delas é gravada no repositório como evidência da virada. */
export function rehearsalEvidence(scope: Fields, executionRefs: { readonly technical: string; readonly acceptance: string }) {
  const counts = { tenants: 2, users: 5, rls_policies: 300, tables: 400 };
  return {
    technical_rehearsal: sealReceipt({
      ...scope, status: "passed", kind: "technical", execution_ref: executionRefs.technical,
      started_at: "2026-12-28T12:00:00.000Z", finished_at: "2026-12-28T13:00:00.000Z", restore_seconds: 61, post_open_seconds: 62,
    }),
    acceptance_rehearsal: sealReceipt({
      ...scope, status: "passed", kind: "acceptance", execution_ref: executionRefs.acceptance,
      started_at: "2026-12-29T12:00:00.000Z", finished_at: "2026-12-29T13:00:00.000Z", restore_seconds: 63, post_open_seconds: 64,
    }),
    measured_restore: sealReceipt({
      ...scope, status: "passed", backup_bytes: 1024, backup_sha256: "1".repeat(64), restored_sha256: "1".repeat(64),
      expected_counts: counts, restored_counts: { ...counts },
    }),
  };
}

export function finalDryRun(scope: Fields, contentSha256: string) {
  return sealReceipt({
    ...scope, status: "passed", content_sha256: contentSha256, external_effects: 0,
    started_at: "2026-12-30T12:00:00.000Z", finished_at: "2026-12-30T12:10:00.000Z",
  });
}
