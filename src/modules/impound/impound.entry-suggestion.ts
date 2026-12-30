import type { YardComparisonComponent } from "../checklists/yard-checklist-comparison.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../checklists/yard-checklist.catalog.js";

export type EntryInspectionSuggestion = {
  pneus: string | null;
  equipamentosAusentes: string | null;
  lataria: string | null;
  hodometro: string | null;
  hodometroOrigem?: "coleta";
  observacoes: string | null;
};

const catalog = new Map(YARD_CHECKLIST_TEMPLATE_DEFINITIONS.flatMap((definition) =>
  definition.components.map((component) => [component.key, component] as const),
));
const equipment = new Set(["vi_estepe", "vi_triangulo", "vi_macaco", "vi_chave_rodas", "vi_chave_roda", "vi_extintor", "vev_estepe", "vev_triangulo", "vev_macaco", "vev_chave_roda"]);
const exterior = /^(?:vi|vev)_(?:retrovisor|espelho_retrovisor|farol|seta|lanterna|alerta|paralama|parabrisa|limp_parabrisa|vidro|lateral|parachoque|capo|porta|teto$|grade$|frisos_laterais$|antena|placa|calotas|manete|escapamento)/;
const wheels = /^(?:vi|vev)_(?:pneu|roda)/;

/** Sugestões de uma vistoria já selecionada; null significa que não há sugestão. */
export function suggestEntryInspection(components: readonly YardComparisonComponent[]): EntryInspectionSuggestion {
  const pneus: string[] = [];
  const equipamentos: string[] = [];
  const lataria: string[] = [];
  let hodometro: string | null = null;
  let observacoes: string | null = null;
  for (const answer of components) {
    const item = catalog.get(answer.componentKey);
    if (!item || item.type !== answer.type) continue;
    const column = item.sourceColumn;
    if (column === "vi_km" || column === "vi_obs") {
      const value = answer.value;
      if ((typeof value === "string" && value.trim() !== "") || (column === "vi_km" && typeof value === "number" && Number.isFinite(value))) {
        if (column === "vi_km") hodometro = String(value);
        else observacoes = String(value);
      }
      continue;
    }
    if (item.type !== "single_choice") continue;
    if (equipment.has(column)) {
      if (answer.value === "N") equipamentos.push(item.label);
    } else if (wheels.test(column)) {
      if (answer.value === "A" || answer.value === "N") pneus.push(`${item.label}: ${answer.value === "A" ? "Avariado" : "Não"}`);
    } else if (exterior.test(column) && answer.value === "A") {
      lataria.push(`${item.label}: Avariado`);
    }
  }
  return { pneus: pneus.length ? pneus.join("; ") : null, equipamentosAusentes: equipamentos.length ? equipamentos.join("; ") : null, lataria: lataria.length ? lataria.join("; ") : null, hodometro, observacoes };
}
