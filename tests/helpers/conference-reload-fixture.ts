import type { ConferenceEvidenceSources } from "../../src/modules/legacy-import/importers/m03-conference-evidence.js";

export const RELOAD_PAID_ON = "2026-06-15";
const sources = ["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"] as const;
type Reload = { unit: string; total: string; dailyCount?: number; paidOn?: string } | "no-title" | "no-rows" | "partial";

export function conferenceReload(key: string, packageHash: string, reload: Reload): ConferenceEvidenceSources {
  const payment = typeof reload === "object" ? reload : reload === "no-title" ? positiveReceipt : undefined;
  const paidOn = payment?.paidOn ?? RELOAD_PAID_ON;
  const rows = {
    veiculos_itens: payment ? [{
      vei_id_veic: key, vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_travado: "S",
      vei_tipo_cobranca: "Diária", vei_inicio: null, vei_final: paidOn, vei_quant_cobrada: String(payment.dailyCount ?? 5),
      vei_valunit: payment.unit, vei_valtotal: payment.total,
    }] : [],
    contas: payment && reload !== "no-title" ? [{
      ct_docto: key, ct_empresa: "1", ct_receber_pagar: "R", ct_apagado: "N", ct_canc: "N",
      ct_quitado: "S", ct_valorpago: payment.total,
    }] : [],
    conta_corrente: [],
    documentos_fiscais: [],
  };
  return {
    vehicles: [{
      ve_id: key, ve_empresa: "1", ve_apagado: "N", ve_data_saida: null,
      ve_data_entrada: "2026-06-10", ve_data_pagto: payment ? paidOn : null,
    }],
    sources: sources.map((source) => ({
      source, rows: rows[source],
      completeness: reload === "partial" && source === "contas" ? undefined : {
        source, packageSha256: packageHash, fileSha256: packageHash, declaredRows: rows[source].length,
      },
    })),
  };
}

export const positiveReceipt = { unit: "12.35", total: "61.75" };
export const changedReceipt = { unit: "12.36", total: "61.80" };
export const zeroReceipt = { unit: "0.00", total: "0.00" };
export const threeDayReceipt = { unit: "12.35", total: "37.05", dailyCount: 3, paidOn: "2026-06-13" };
