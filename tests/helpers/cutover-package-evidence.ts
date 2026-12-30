import { createHash } from "node:crypto";

import { sealCutoverPackage } from "../../src/modules/legacy-import/cutover-package.js";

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

/** Pacote sintético pronto para a abertura do corte pedido, com a aprovação que o cita. */
export function readyCutoverPackage(scope: Fields & { readonly manifest_sha256: string }) {
  const proof = (measured: string) => sealReceipt({ ...scope, status: "passed", measured });
  const rollback = (mode: string) => {
    const payload = {
      ...scope, mode, status: "passed", started_at: "2027-01-02T03:00:00.000Z", finished_at: "2027-01-02T03:02:00.000Z",
      source_frozen: true, other_organizations_unchanged: true, captured_new_events: "0", replayed_new_events: "0",
      missing_events: "0", money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0",
    };
    return { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
  };
  const evidence = rehearsalEvidence(scope, { technical: "rehearsal-1", acceptance: "rehearsal-2" });
  const input = {
    identity: scope, acceptance_rehearsal: evidence.acceptance_rehearsal, restore: evidence.measured_restore,
    comparison: { ...scope, consistent: true, differences: [] },
    rollback_pre_open: rollback("pre_open"), rollback_post_open: rollback("post_open"),
    load: proof("load"), counts: proof("counts"), approvals: proof("approvals"),
    final_manifest: { ...scope, integrity_sha256: scope.manifest_sha256 }, window: { ...scope, window_ms: 1000 },
    operational_evidence: evidence,
  };
  const { content_sha256 } = sealCutoverPackage(input as never);
  const pkg = sealCutoverPackage({
    ...input, operational_evidence: { ...evidence, final_dry_run: finalDryRun(scope, content_sha256) },
  } as never);
  return { pkg, pin: { identity: scope, integrity_sha256: pkg.integrity_sha256 } };
}
