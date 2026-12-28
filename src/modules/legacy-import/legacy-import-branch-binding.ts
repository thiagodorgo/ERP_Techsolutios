// B-PATIO-FILIAL-OBRIGATORIA F2 — cada organização carrega o sistema antigo numa filial só.
// A conferência antes do lote só LÊ; a vinculação nasce na transação da primeira gravação com filial.
import type { Prisma } from "@prisma/client";

import type { LegacyImportRepository } from "./legacy-import.types.js";

const BRANCH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Nome preservado para os chamadores de carga; a conferência em si só faz leituras.
export const assertAndClaimLegacyImportBranch = assertLegacyImportBranch;

export async function assertLegacyImportBranch(
  repository: Pick<LegacyImportRepository, "listTenantBranches" | "readLegacyImportBranchBinding">,
  tenantId: string,
  sourceOrganizationMap: Readonly<Record<string, string>> | undefined,
  m01BranchMap?: ReadonlyMap<string, string>,
): Promise<void> {
  const mapEntries = Object.entries(sourceOrganizationMap ?? {});
  const projectedEntries = [...(m01BranchMap ?? [])];
  const entries = [...mapEntries, ...projectedEntries];
  for (const [code, branchId] of entries) {
    if (typeof branchId !== "string" || !BRANCH_UUID.test(branchId)) {
      throw new Error(`legacy_import_invalid_branch_id:${code}`);
    }
  }
  if (entries.length === 0) return;

  const ids = [...new Set(entries.map(([, branchId]) => branchId.toLowerCase()))].sort();
  const found = new Map(
    (await repository.listTenantBranches(tenantId, ids)).map((branch) => [branch.id.toLowerCase(), branch]),
  );
  const codesWhere = (failed: (branchId: string) => boolean): string =>
    [...new Set(entries.filter(([, branchId]) => failed(branchId.toLowerCase())).map(([code]) => code))].sort().join(",");

  const outside = codesWhere((branchId) => !found.has(branchId));
  if (outside) throw new Error(`legacy_import_branch_outside_tenant:${outside}`);
  for (const [code, branchId] of entries) {
    const { kind, status } = found.get(branchId.toLowerCase())!;
    if (kind !== "FILIAL") throw new Error(`legacy_import_branch_not_filial:${code}`);
    if (status !== "active") throw new Error(`legacy_import_branch_inactive:${code}`);
  }

  const wanted = [...new Set(mapEntries.map(([, branchId]) => branchId.toLowerCase()))];
  const projected = [...new Set(projectedEntries.map(([, branchId]) => branchId.toLowerCase()))];
  if (wanted.length > 1) throw new Error("legacy_import_branch_map_multiple_targets");
  if (projected.length > 1) throw new Error("legacy_import_branch_map_multiple_targets");
  if (wanted.length === 1 && projected.length === 1 && wanted[0] !== projected[0]) {
    throw new Error("legacy_import_branch_binding_mismatch");
  }

  const branchId = wanted[0] ?? projected[0]!;
  const boundBranchId = (await repository.readLegacyImportBranchBinding(tenantId))?.toLowerCase() ?? branchId;
  if (boundBranchId !== branchId) throw new Error("legacy_import_branch_binding_mismatch");
}

/** Leitura da vinculação da organização. Chamar dentro da transação com o contexto RLS. */
export async function readLegacyImportBranchBindingInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ branch_id: string }[]>`
    SELECT branch_id::text AS branch_id FROM legacy_import_tenant_branch_bindings WHERE tenant_id = ${tenantId}::uuid`;
  return rows[0]?.branch_id ?? null;
}

/**
 * Reclama a filial da organização na MESMA transação da gravação: a primeira vence, a segunda filial é recusada e a
 * transação inteira volta. Sob RepeatableRead/Serializable a perdedora cai no erro de serialização, também fechado.
 */
export async function claimLegacyImportBranchForWrite(
  tx: Prisma.TransactionClient,
  tenantId: string,
  branchId: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO legacy_import_tenant_branch_bindings (tenant_id, branch_id)
    VALUES (${tenantId}::uuid, ${branchId}::uuid)
    ON CONFLICT (tenant_id) DO NOTHING`;
  const winner = await readLegacyImportBranchBindingInTx(tx, tenantId);
  if (winner?.toLowerCase() !== branchId.toLowerCase()) throw new Error("legacy_import_branch_binding_mismatch");
}
