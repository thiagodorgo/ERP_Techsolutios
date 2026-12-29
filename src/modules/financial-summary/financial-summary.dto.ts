import { maskName } from "../parties/party.dto.js";
import type { FinancialSummary } from "./financial-summary.types.js";

// §2.8 — agregados e projeções mínimas de títulos recentes. Valores numéricos, datas ISO.
export function toFinancialSummaryDto(summary: FinancialSummary, personal = false) {
  return {
    receivable: { ...summary.receivable },
    payable: { ...summary.payable },
    fleet: {
      competencia: summary.fleet.competencia,
      monthAmount: summary.fleet.monthAmount,
      openAmount: summary.fleet.openAmount,
      bySource: summary.fleet.bySource.map(({ sourceType, monthAmount, openAmount }) => ({
        sourceType,
        monthAmount,
        openAmount,
      })),
    },
    settledThisMonth: { ...summary.settledThisMonth },
    cash: { ...summary.cash },
    cheques: { ...summary.cheques },
    cashFlow: summary.cashFlow.map((point) => ({ ...point })),
    // Defensivo: `computeFinancialSummary` e os repositórios SEMPRE populam os seis meios; `?? []` só protege
    // chamadores que montam um `FinancialSummary` parcial (fixtures e dado legado), sem derrubar o DTO.
    settledByPaymentMethod: (summary.settledByPaymentMethod ?? []).map((item) => ({ ...item })),
    recentTitles: summary.recentTitles.map((title) => ({
      id: title.id,
      direction: title.direction,
      partyName: personal ? title.partyName : maskName(title.partyName) ?? "",
      amount: title.amount,
      openAmount: title.openAmount,
      dueDate: title.dueDate.toISOString().slice(0, 10),
      status: title.status,
      overdue: title.overdue,
    })),
  };
}
