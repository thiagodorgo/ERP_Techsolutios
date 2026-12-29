import type { ChargeKind } from "../../charging/charge.types.js";

/**
 * d18item — classificação dos itens do veículo antigo (`veiculos_itens`) para o tipo de cobrança do ERP.
 *
 * Sinal primário: `vei_tipo_cobranca` (Diária | Unitária | Por KM Rodado | Por Hora | Por Valor | vazio).
 * O id do item (`vei_item`) NUNCA classifica sozinho — o significado de cada id muda por organização e o único
 * id cravado no dicionário é "9 = diária". Para a remoção, a descrição congelada (`vei_descricao`) é exigida
 * como confirmação e o `vei_item` precisa existir no catálogo da organização recebido pela função: nada de
 * aceitar texto solto. Regra em `EXEC/resposta-d17itens-2912.md` §4; decisão do dono vence.
 *
 * Dinheiro em centavos (bigint) ou decimal textual — nunca float. Repetir a carga não duplica (função pura;
 * o agregado desduplica por `vei_id` e recusa conteúdo divergente, inclusive de valor).
 */

export type LegacyVehicleItemHoldReason =
  | "empty_billing_type" // vei_tipo_cobranca vazio — 9,2% do legado; não se adivinha
  | "unknown_billing_type" // valor fora do vocabulário {Diária, Unitária, Por KM Rodado, Por Hora, Por Valor}
  | "missing_vehicle" // vei_id_veic null (órfãs) — sem vínculo ao processo não há cobrança provável
  | "missing_description" // remoção sem vei_descricao — a descrição confirma (não decide) a remoção
  | "missing_catalog_item" // vei_item null OU sem itens_planilha correspondente no catálogo recebido
  | "missing_sector_sheet" // vei_id_planilha_setor null — sem a tabela do setor de onde sai o preço
  | "daily_without_period"; // Diária sem vei_inicio/vei_final — sem período não há prova da diária

export type LegacyVehicleItemChargeKind = Extract<ChargeKind, "DAILY" | "REMOVAL" | "ADDITIONAL" | "ADJUSTMENT">;

export type LegacyVehicleItemClassification =
  | { readonly kind: LegacyVehicleItemChargeKind }
  | { readonly kind: null; readonly kindReason: LegacyVehicleItemHoldReason };

/** Item do catálogo da organização (`itens_planilha`) para comprovar que `vei_item` existe de fato. */
export type LegacyVehicleItemCatalogEntry = {
  readonly it_id: string;
  readonly it_apagado?: string | null;
};

/** Linha `veiculos_itens` do dump legado, já com os textos convertidos de latin1 para UTF-8 na migração. */
export type LegacyVehicleItemRow = {
  readonly vei_id?: string | null;
  readonly vei_tipo_cobranca: string | null | undefined;
  readonly vei_descricao: string | null | undefined;
  readonly vei_item: string | null | undefined;
  readonly vei_id_planilha_setor: string | null | undefined;
  readonly vei_id_veic: string | null | undefined;
  readonly vei_inicio: string | null | undefined;
  readonly vei_final: string | null | undefined;
  readonly vei_valtotal: string | null | undefined;
  readonly vei_quant_cobrada: string | null | undefined;
};

const REMOVAL_BILLING_TYPES = new Set(["Unitária", "Por KM Rodado", "Por Hora"]);

function text(value: unknown): string | null {
  return value === null || value === undefined || String(value).trim() === "" ? null : String(value).trim();
}

/** Centavos com sinal, sem float; null para ausente ou formato fora do padrão do dump. */
function signedCents(value: unknown): bigint | null {
  const raw = text(value);
  if (raw === null) return null;
  const match = /^([+-]?)(\d+)(?:[.,](\d{1,2}))?$/.exec(raw);
  if (!match) return null;
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -cents : cents;
}

/** Inteiro com sinal (vei_quant_cobrada pode ser negativo: mínimo medido −16). */
function signedInteger(value: unknown): bigint | null {
  const raw = text(value);
  if (raw === null) return null;
  const match = /^([+-]?)(\d+)$/.exec(raw);
  if (!match) return null;
  return match[1] === "-" ? -BigInt(match[2]!) : BigInt(match[2]!);
}

/** Ajuste (append-only com sinal) identificado por saldo ou quantidade negativos — nunca UPDATE/DELETE de valor. */
function isAdjustment(row: LegacyVehicleItemRow): boolean {
  const total = signedCents(row.vei_valtotal);
  if (total !== null && total < 0n) return true;
  const quantity = signedInteger(row.vei_quant_cobrada);
  if (quantity !== null && quantity < 0n) return true;
  return false;
}

/** O item existe no catálogo recebido: id correspondente e não apagado. Sem catálogo não há confirmação. */
function catalogHasItem(catalog: readonly LegacyVehicleItemCatalogEntry[] | null | undefined, itemId: string): boolean {
  if (!catalog) return false;
  return catalog.some((entry) => text(entry.it_id) === itemId && text(entry.it_apagado) !== "S");
}

/** Remoção (Unitária/KM/Hora): exige descrição comprovada e item presente no catálogo da organização. */
function classifyRemoval(row: LegacyVehicleItemRow, catalog: readonly LegacyVehicleItemCatalogEntry[] | null | undefined): LegacyVehicleItemClassification {
  if (text(row.vei_descricao) === null) return { kind: null, kindReason: "missing_description" };
  const itemId = text(row.vei_item);
  if (itemId === null) return { kind: null, kindReason: "missing_catalog_item" };
  if (text(row.vei_id_planilha_setor) === null) return { kind: null, kindReason: "missing_sector_sheet" };
  if (!catalogHasItem(catalog, itemId)) return { kind: null, kindReason: "missing_catalog_item" };
  return { kind: "REMOVAL" };
}

export function classifyLegacyVehicleItem(
  row: LegacyVehicleItemRow,
  catalog?: readonly LegacyVehicleItemCatalogEntry[] | null,
): LegacyVehicleItemClassification {
  const tipo = text(row.vei_tipo_cobranca);
  // G1: tipo vazio/nulo vai SEMPRE para a espera, inclusive com saldo/quantidade negativos (guarda antes do ajuste).
  if (tipo === null) return { kind: null, kindReason: "empty_billing_type" };

  if (isAdjustment(row)) return { kind: "ADJUSTMENT" };

  if (text(row.vei_id_veic) === null) return { kind: null, kindReason: "missing_vehicle" };

  switch (tipo) {
    case "Diária":
      if (text(row.vei_inicio) === null || text(row.vei_final) === null) {
        return { kind: null, kindReason: "daily_without_period" };
      }
      return { kind: "DAILY" };
    case "Unitária":
    case "Por KM Rodado":
    case "Por Hora":
      return classifyRemoval(row, catalog);
    case "Por Valor":
      return { kind: "ADDITIONAL" };
    default:
      return { kind: null, kindReason: "unknown_billing_type" };
  }
}

export type ClassifiedVehicleItem = {
  readonly sourceKey: string;
  readonly classification: LegacyVehicleItemClassification;
};

function classificationKey(c: LegacyVehicleItemClassification): string {
  return c.kind === null ? `hold:${c.kindReason}` : c.kind;
}

/** Conteúdo normalizado da linha: a mesma identidade (`vei_id`) exige o MESMO conteúdo, inclusive valor. */
function itemContentKey(row: LegacyVehicleItemRow): string {
  return [
    text(row.vei_tipo_cobranca),
    text(row.vei_descricao),
    text(row.vei_item),
    text(row.vei_id_planilha_setor),
    text(row.vei_id_veic),
    text(row.vei_inicio),
    text(row.vei_final),
    signedCents(row.vei_valtotal)?.toString() ?? "",
    signedInteger(row.vei_quant_cobrada)?.toString() ?? "",
  ].join("\0");
}

/**
 * Classifica a lista desduplicando pela identidade exata (`vei_id`). Repetir a carga da mesma linha devolve a
 * MESMA classificação uma única vez; duplicatas com conteúdo divergente (tipo, descrição, período ou VALOR)
 * são recusadas (nunca duas cobranças nem divergência descartada em silêncio).
 */
export function classifyLegacyVehicleItems(
  rows: readonly LegacyVehicleItemRow[],
  catalog?: readonly LegacyVehicleItemCatalogEntry[] | null,
): readonly ClassifiedVehicleItem[] {
  const seen = new Map<string, { readonly key: string; readonly classification: LegacyVehicleItemClassification }>();
  for (const row of rows) {
    const sourceKey = text(row.vei_id);
    if (sourceKey === null) {
      throw new Error("legacy_vehicle_item_source_key_required");
    }
    const classification = classifyLegacyVehicleItem(row, catalog);
    const key = `${classificationKey(classification)}\0${itemContentKey(row)}`;
    const previous = seen.get(sourceKey);
    if (previous !== undefined) {
      if (previous.key !== key) {
        throw new Error(`legacy_vehicle_item_conflicting_duplicate:${sourceKey}`);
      }
      continue;
    }
    seen.set(sourceKey, { key, classification });
  }
  return [...seen].map(([sourceKey, { classification }]) => ({ sourceKey, classification }));
}

// Guarda de tipo em tempo de compilação: o vocabulário de remoção do legado não sai do conjunto de tipos do ERP.
export const LEGACY_VEHICLE_ITEM_BILLING_TYPES: readonly string[] = [...REMOVAL_BILLING_TYPES, "Diária", "Por Valor"];