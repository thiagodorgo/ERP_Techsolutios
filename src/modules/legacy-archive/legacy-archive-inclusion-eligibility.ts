import {
  decideM01VehicleRow,
  type M01DecisionContext,
  type M01VehicleDecision,
  type M01VehicleRow,
} from "../legacy-import/contracts/m01-load-contract.js";

type InclusionRefusal =
  | "registro_de_teste"
  | "leiloado_no_antigo_aguarda_ato_de_venda"
  | "encerrado_comum"
  | "registro_em_trabalho";

type M01InclusionEligibility =
  | { readonly eligible: true; readonly decision: M01VehicleDecision }
  | { readonly eligible: false; readonly decision: M01VehicleDecision; readonly reason: InclusionRefusal };

function inclusionRefusal(decision: M01VehicleDecision): InclusionRefusal | null {
  if (decision.kind === "hold" && decision.recordClass === "test") return "registro_de_teste";

  // A situação 8 pertence à carga de venda da 08d. A 4 também é Leiloado no dicionário,
  // sem ocorrência no levantamento. A decisão de espera pode trazer outro motivo.
  if (decision.statusCode === "8" || decision.statusCode === "4" ||
      (decision.kind === "hold" && decision.reason === "leiloado_no_antigo_aguarda_ato_de_venda")) {
    return "leiloado_no_antigo_aguarda_ato_de_venda";
  }

  switch (decision.kind) {
    case "work": return "registro_em_trabalho";
    case "history": return "encerrado_comum";
    case "excluded":
    case "hold": return null;
  }
}

export function isIncludableDecision(decision: M01VehicleDecision): boolean {
  return inclusionRefusal(decision) === null;
}

/** Recalcula a elegibilidade com a ficha do arquivo e o contexto da carga. */
export function decideM01InclusionEligibility(
  row: M01VehicleRow,
  context: M01DecisionContext,
): M01InclusionEligibility {
  const decision = decideM01VehicleRow(row, context);
  const reason = inclusionRefusal(decision);
  if (reason !== null) return { eligible: false, decision, reason };
  return { eligible: true, decision };
}
