import { maskName } from "../parties/party.dto.js";
import type { ListFinancialSettlementResult } from "./financial-settlement.types.js";

// B-LEG-M04-03a (§5.1) — o envelope da lista de liquidações: uma linha por LANÇAMENTO de título,
// dinheiro em CENTAVOS (R1) e os totais do recorte inteiro (R8). §2.8 — sem tenant_id (resolvido pelo
// ator), sem valor nominal do título e sem segredo; `occurredAt` sai como ISO (instante), o período
// civil (R9) é só entrada de filtro.
export function toFinancialSettlementListDto(result: ListFinancialSettlementResult, personal = false) {
  return {
    items: result.items.map((item) => ({
      entryId: item.entryId,
      titleId: item.titleId,
      occurredAt: item.occurredAt.toISOString(),
      amountCents: item.amountCents,
      ...(item.abatementCents !== 0 ? { [item.legacyDifference ? "legacyDifferenceCents" : "abatementCents"]: item.abatementCents } : {}),
      ...(item.authorMissing ? { authorMissing: true } : {}),
      paymentMethod: item.paymentMethod,
      accountId: item.accountId,
      partyName: personal ? item.partyName : maskName(item.partyName),
      document: item.document ?? null,
    })),
    aggregate: {
      count: result.aggregate.count,
      amountCents: result.aggregate.amountCents,
    },
    limit: result.limit,
    offset: result.offset,
  };
}
