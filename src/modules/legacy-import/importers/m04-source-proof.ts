import { legacyPaymentMethodByName } from "../../document-types/legacy-document-type-map.js";
import type { readM04RegistrySheet } from "./m04-registry-sheet.js";
import type { M04ProveSource, M04SourceProof } from "./m04.import.js";

type LegacyRow = Readonly<Record<string, unknown>>;

/** Tabelas cuja chave própria está no recorte do inventário M04. As outras não têm chave comprovada, e a carga para. */
const OWN_KEY: Readonly<Partial<Record<string, string>>> = {
  auto_socorro: "as_id", bancos: "bc_id", centro_custo: "cc_id", contas: "ct_id", financeiras: "fn_id",
  historico: "ht_id", origem_conta: "oc_id", pessoas: "pe_id", veiculos_custo: "vc_id",
};
/** Texto que o sistema antigo grava na conta criada para testar o pagamento. */
const TEST_PAYMENT_STATUS = "PAGAMENTO PENDENTE DE TESTE";

const text = (value: unknown): string => value === null || value === undefined ? "" : String(value).trim();
const mark = (value: unknown): string => text(value).toUpperCase();

/** Índice pela chave. A chave repetida não identifica ninguém e sai do índice. */
function indexRows(rows: readonly LegacyRow[], key: string): ReadonlyMap<string, LegacyRow> {
  const index = new Map<string, LegacyRow>();
  const repeated = new Set<string>();
  for (const row of rows) {
    const id = text(row[key]);
    if (!id) continue;
    if (index.has(id)) repeated.add(id);
    index.set(id, row);
  }
  for (const id of repeated) index.delete(id);
  return index;
}

/**
 * Prova da conta lida só das colunas do retrato (B-LEG-M04-08). O que o retrato não comprova fica sem prova, e a régua
 * única manda a conta para a lista com o motivo.
 */
export function createLegacyM04SourceProver(
  { accounts, documentTypes, registry }: {
    readonly accounts: readonly LegacyRow[]; readonly documentTypes: readonly LegacyRow[];
    /** Conta bancária e pessoa: papel pelas marcas do retrato e o que a ficha completou. */
    readonly registry?: Pick<ReturnType<typeof readM04RegistrySheet>, "proofOf">;
  },
): M04ProveSource {
  const accountById = indexRows(accounts, "bc_id");
  const documentTypeById = indexRows(documentTypes, "dc_id");
  const isKept = (value: unknown) => ["", "N"].includes(mark(value));

  /** A conta sem marca de cancelada nem apagada está viva; quitada ou não, ela entra pelo que tem de pagamento. */
  const accountState = (row: LegacyRow): M04SourceProof["accountState"] => {
    const status = mark(row.ct_status_nome);
    if (mark(row.ct_canc) !== "N" || !isKept(row.ct_apagado) || !["S", "N"].includes(mark(row.ct_quitado))) return undefined;
    if (status === TEST_PAYMENT_STATUS) return { state: "open", isTest: true };
    return status || text(row.ct_status_cod) ? undefined : { state: "open", isTest: false };
  };

  const settlementProof = (row: LegacyRow): M04SourceProof["settlementProof"] => {
    if (mark(row.ct_quitado) !== "S" && !text(row.ct_pagto)) return undefined;
    const form = documentTypeById.get(text(row.ct_tipdoc));
    const method = form && isKept(form.dc_apagado) ? legacyPaymentMethodByName(text(form.dc_descricao)) : null;
    return {
      ...(text(row.ct_baixado_por) && { author: { table: "usuarios", sourceKey: String(row.ct_baixado_por) } }),
      // D-SAN3-20-CHEQUE-SO-PELA-COMPENSACAO: cheque só baixa conta pelo módulo de cheques, então ele não comprova a baixa.
      ...(method && method !== "check" && { paymentMethod: method }),
    };
  };

  return ({ origin, row }) => {
    const key = OWN_KEY[origin.table];
    if (!key || !origin.sourceKey.trim() || String(row[key]) !== origin.sourceKey) return null;
    if (origin.table !== "contas") return registry?.proofOf(origin.table, origin.sourceKey) ?? {};
    const state = accountState(row);
    const account = accountById.get(text(row.ct_banco));
    const settlement = settlementProof(row);
    return {
      ...(state && { accountState: state }),
      ...(account && isKept(account.bc_apagado) && { accountProducer: { table: "bancos", sourceKey: text(row.ct_banco) } }),
      ...(settlement && { settlementProof: settlement }),
    };
  };
}
