import type { Prisma } from "@prisma/client";

import { assertPayoutProfileShares } from "../payouts/payout.service.js";
import { PayoutError } from "../payouts/payout.types.js";
import { LegacyImportIssueRepositoryError } from "./legacy-import-issues.repository.js";

export type PayoutGateIssueRef = { readonly source_table: string; readonly source_key_ref: string };

// EM-1130: pendência → acervo do pátio (hash igual ao legacyIssueKeyRef) → mapa Yard → perfil ACTIVE travado → partes.
// Roda SÓ dentro do tx de resolveIssue: não abre transação, não troca o contexto de RLS.
export async function hasValidActivePayoutProfileInTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  issue: PayoutGateIssueRef,
): Promise<boolean> {
  if (issue.source_table !== "patios") throw new LegacyImportIssueRepositoryError("payout_profile_yard_unresolved");
  const yards = await tx.$queryRaw<{ yard_id: string }[]>`SELECT DISTINCT m.target_id::text AS yard_id FROM historical_records hr JOIN legacy_record_maps m ON m.tenant_id = hr.tenant_id AND m.source_system = hr.source_system AND m.source_table = hr.source_table AND m.source_key = hr.source_key AND m.target_model = 'Yard' WHERE hr.tenant_id = ${tenantId}::uuid AND hr.source_table = 'patios' AND encode(sha256(convert_to(hr.source_system || chr(10) || hr.source_table || chr(10) || hr.source_key, 'UTF8')), 'hex') = ${issue.source_key_ref}`;
  if (yards.length !== 1) throw new LegacyImportIssueRepositoryError("payout_profile_yard_unresolved");
  const profiles = await tx.$queryRaw<{ id: string; receipt_mode: string }[]>`SELECT id::text AS id, receipt_mode FROM yard_payout_profiles WHERE tenant_id = ${tenantId}::uuid AND yard_id = ${yards[0].yard_id}::uuid AND status = 'ACTIVE' FOR SHARE`;
  if (profiles.length !== 1) return false;
  const shares = await tx.$queryRaw<{ recipient_id: string; percentage: string }[]>`SELECT recipient_id::text AS recipient_id, percentage::text AS percentage FROM yard_payout_profile_shares WHERE tenant_id = ${tenantId}::uuid AND profile_id = ${profiles[0].id}::uuid`;
  if (profiles[0].receipt_mode === "CARD_MACHINE_MANUAL") return shares.length === 0;
  if (profiles[0].receipt_mode !== "PLATFORM_ACCOUNT") return false;
  try {
    assertPayoutProfileShares(shares.map((share) => ({ recipientId: share.recipient_id, percentage: share.percentage })));
    return true;
  } catch (error) {
    if (error instanceof PayoutError) return false;
    throw error;
  }
}
