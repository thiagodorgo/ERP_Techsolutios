import { AuctionError } from "./auction.types.js";
import type { Prisma } from "@prisma/client";

export type RecyclingLegalBasis = "OVER_ONE_YEAR" | "UNRECOVERABLE";
export type RecyclingAct = {
  readonly legalBasis?: unknown;
  readonly authorityReference?: unknown;
  readonly reason?: string;
};
export type RecyclingFacts = {
  readonly enteredAt?: Date | null;
  readonly ownerNotified: boolean;
  readonly ownerArAt?: Date | null;
  readonly registeredNotice?: boolean;
};

function refused(reason: string, message: string): never {
  throw new AuctionError(409, "AUCTION_GUARD_FAILED", reason, message);
}

// CTB art. 328, §§16–18. A hipótese não se deduz da classificação nem do tempo de pátio.
// O relógio vem do servidor; o cliente não informa datas para satisfazer o prazo.
export function assertRecyclingTerm(facts: RecyclingFacts, act: RecyclingAct, now: Date): RecyclingLegalBasis {
  if (act.legalBasis !== "OVER_ONE_YEAR" && act.legalBasis !== "UNRECOVERABLE") {
    refused("recycling_basis_required", "Escolha a hipótese legal da reciclagem.");
  }
  const enteredAt = facts.enteredAt;
  if (!enteredAt || !Number.isFinite(enteredAt.getTime()) || enteredAt > now) {
    refused("recycling_entry_required", "Confira a data de entrada do veículo antes de reciclar.");
  }
  if (act.legalBasis === "OVER_ONE_YEAR") {
    const anniversary = new Date(enteredAt);
    anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
    if (now <= anniversary) {
      refused("recycling_term_not_reached", "A reciclagem pelo § 16 exige mais de um ano de permanência no depósito.");
    }
  } else {
    if (!facts.ownerArAt && !facts.registeredNotice) {
      refused("recycling_owner_not_notified", "Registre a notificação inicial ao proprietário ou a dispensa fundamentada.");
    }
    if ((facts.ownerArAt && (!Number.isFinite(facts.ownerArAt.getTime()) || facts.ownerArAt < enteredAt))
      || now.getTime() < enteredAt.getTime() + 60 * 86_400_000) {
      refused("recycling_term_not_reached", "Aguarde 60 dias desde a entrada do veículo no pátio.");
    }
  }
  if (!facts.ownerNotified) {
    refused("recycling_owner_not_notified", "Registre a notificação inicial ao proprietário ou a dispensa fundamentada.");
  }
  if (act.legalBasis === "UNRECOVERABLE" && (typeof act.authorityReference !== "string" || !act.authorityReference.trim() || act.authorityReference.trim().length > 500)) {
    refused("recycling_authority_missing", "Informe a referência do ato da autoridade responsável pelo leilão.");
  }
  return act.legalBasis;
}

// Chamado no cliente da transação que já travou o processo; todas as leituras levam a organização.
export async function readRecyclingFactsTx(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<RecyclingFacts> {
  const rows = await tx.$queryRaw<Array<{ entered_at: Date | null; owner_notified: boolean; registered_notice: boolean; owner_ar_at: Date | null }>>`
    SELECT p.entered_at,
      EXISTS (SELECT 1 FROM process_notifications n
               WHERE n.tenant_id=p.tenant_id AND n.process_id=p.id AND n.kind='OWNER_INITIAL'
                 AND (n.status='ISSUED' OR (n.status='WAIVED' AND length(trim(coalesce(n.reason,'')))>0))) AS owner_notified,
      EXISTS (SELECT 1 FROM process_notifications n
               WHERE n.tenant_id=p.tenant_id AND n.process_id=p.id AND n.kind='OWNER_INITIAL'
                 AND ((n.status='ISSUED' AND n.channel IN ('EDICT','IN_PERSON'))
                      OR (n.status='WAIVED' AND length(trim(coalesce(n.reason,'')))>0))) AS registered_notice,
      (SELECT d.returned_at FROM process_notification_dispatches d
         JOIN process_notifications n ON n.tenant_id=d.tenant_id AND n.id=d.notification_id AND n.process_id=d.process_id
        WHERE d.tenant_id=p.tenant_id AND d.process_id=p.id AND n.kind='OWNER_INITIAL'
          AND d.channel IN ('POSTAL','SNE') AND d.voided_at IS NULL
          AND d.ar_number IS NOT NULL AND d.returned_at IS NOT NULL AND d.result IS NOT NULL
        ORDER BY d.sent_at DESC, d.sequence DESC LIMIT 1) AS owner_ar_at
      FROM impound_processes p WHERE p.tenant_id=${tenantId}::uuid AND p.id=${processId}::uuid
  `;
  return { enteredAt: rows[0]?.entered_at, ownerNotified: rows[0]?.owner_notified ?? false, registeredNotice: rows[0]?.registered_notice ?? false, ownerArAt: rows[0]?.owner_ar_at };
}
