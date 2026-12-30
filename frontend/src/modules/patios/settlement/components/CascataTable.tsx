import type { CSSProperties } from "react";

import { Chip } from "../../../../components/ui";
import {
  formatMoney,
  getSettlementStatusTone,
  hasSettlementAmounts,
  hasShortfall,
  splitCascade,
} from "../settlement.adapter";
import { AMOUNT_NOT_AVAILABLE_MESSAGE } from "../../release/release.adapter";
import type { SettlementAllocationDto, SettlementDto } from "../settlement.types";
// §11 — tabela da CASCATA §6º: linhas ordenadas por orderSeq (a ordem legal) → cada tier com valor RECLAMADO e
// ALOCADO; o resíduo OWNER_BALANCE em linha distinta; e o rodapé Σ das alocações = ARREMATE em DESTAQUE (a prova
// visual do I7). HONESTIDADE DE DINHEIRO: a UI NUNCA soma/calcula — o total exibido é o hammerAmount CRU do DTO
// (a autoridade da soma é o backend, que a impõe por construção: Σ alocações == arremate). §2.8: reference já vem
// mascarada; nenhum UUID de ator é renderizado.


export function CascataTable({
  settlement,
  allocations,
}: {
  readonly settlement: SettlementDto;
  readonly allocations: readonly SettlementAllocationDto[];
}) {
  const { tiers, ownerBalance } = splitCascade(allocations);
  const currency = settlement.currency || "BRL";
  const shortfall = hasShortfall(settlement);
  const showAmounts = hasSettlementAmounts(settlement);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <Chip tone={getSettlementStatusTone(settlement.status)}>{settlement.statusLabel}</Chip>
        {settlement.soldRound != null ? <Chip tone="default">Rodada {settlement.soldRound}ª</Chip> : null}
      </div>

      <p className="ondas-cascatatable-1" >
        Distribuição do valor arrematado na ordem legal do §6º: custeio do leilão, remoção e estada (computada),
        tributos, credores preferenciais e multas. O resíduo é o saldo ao proprietário.
      </p>

      <div className="ui-table-wrap">
        <table className="ui-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th className="ondas-cascatatable-2" >Ordem</th>
              <th className="ondas-cascatatable-2" >Beneficiário</th>
              {showAmounts ? (
                <>
                  <th className="ondas-cascatatable-3" >Reclamado</th>
                  <th className="ondas-cascatatable-3" >Alocado</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {tiers.map((tier) => (
              <tr key={tier.id}>
                <td className="ondas-cascatatable-4" >
                  <strong>{tier.orderSeq}º</strong>
                </td>
                <td className="ondas-cascatatable-4" >
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>{tier.beneficiaryLabel}</span>
                    {tier.reference ? <span className="ondas-cascatatable-5" >{tier.reference}</span> : null}
                  </div>
                </td>
                {showAmounts ? (
                  <>
                    <td className="ondas-cascatatable-6" >{tier.claimAmount != null ? formatMoney(tier.claimAmount, currency) : <span className="ondas-cascatatable-7" >—</span>}</td>
                    <td className="ondas-cascatatable-6" >{formatMoney(tier.amount, currency)}</td>
                  </>
                ) : null}
              </tr>
            ))}

            {/* Resíduo OWNER_BALANCE — o que sobra do arremate após a cascata (§12). SEM valor reclamado. */}
            {ownerBalance ? (
              <tr style={{ background: "var(--surface-panel-muted)" }}>
                <td className="ondas-cascatatable-4" >
                  <strong>{ownerBalance.orderSeq}º</strong>
                </td>
                <td className="ondas-cascatatable-4" >
                  <strong>{ownerBalance.beneficiaryLabel}</strong>
                  <span className="ondas-cascatatable-8" >Resíduo da cascata</span>
                </td>
                {showAmounts ? (
                  <>
                    <td className="ondas-cascatatable-6" >
                      <span className="ondas-cascatatable-7" >—</span>
                    </td>
                    <td className="ondas-cascatatable-9" >{formatMoney(ownerBalance.amount, currency)}</td>
                  </>
                ) : null}
              </tr>
            ) : null}
          </tbody>
          {showAmounts ? (
            <tfoot>
              {/* PROVA VISUAL do I7: Σ das alocações == ARREMATE. Exibimos o hammerAmount CRU do DTO (a soma é
                  imposta pelo backend por construção — a UI não recalcula o total). */}
              <tr>
                <td className="ondas-cascatatable-10"  colSpan={2}>
                  <strong style={{ fontSize: 14 }}>Σ das alocações = arremate</strong>
                  <span className="ondas-cascatatable-8" >Soma conferida pelo sistema.</span>
                </td>
                <td className="ondas-cascatatable-11"  />
                <td className="ondas-cascatatable-12" >
                  {formatMoney(settlement.hammerAmount, currency)}
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>

      {showAmounts ? null : <p className="ondas-cascatatable-13" >{AMOUNT_NOT_AVAILABLE_MESSAGE}.</p>}

      {/* Honestidade: se as despesas excederam o arremate, os tiers inferiores e o saldo ficaram 0 — sem implicar
          pagamento integral. */}
      {shortfall ? (
        <p style={{ fontSize: 12, color: "var(--tela-aviso)", margin: "10px 0 0" }}>
          As despesas superaram o valor arrematado em {formatMoney(settlement.shortfallAmount, currency)}. A cascata paga
          na ordem legal §6º até esgotar o arremate; os níveis seguintes e o saldo ao proprietário ficam zerados.
        </p>
      ) : null}
    </div>
  );
}

export default CascataTable;
