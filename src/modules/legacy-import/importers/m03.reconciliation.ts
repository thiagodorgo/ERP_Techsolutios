import { isM03StatementCurrency } from "../m03-payment-statement.service.js";
import type {
  LegacyMoneyAmounts, LegacyMoneyCell, LegacyReconciliationMoneyField, LegacyReconciliationSnapshot, M03ReconciliationMoneyFact,
} from "../reconciliation.types.js";
import { LEGACY_M10_MONEY_COLUMNS, legacyM10CellCents, remeasureLegacyM10 } from "./m10.import.js";
import { legacyM04MoneyToCents } from "./m04.js";

/**
 * Uma linha de pagamento ou de estorno do legado. O legado não grava moeda, obrigação nem estado nestas tabelas: quem
 * leu a origem informa cada um, com a prova dele. O que faltar vai para a espera; aqui nada é suposto.
 */
export type M03MoneyRow = {
  readonly table: "m10_pagamentos" | "m10_estornos";
  readonly payload: Readonly<Record<string, unknown>>;
  readonly obligationKey?: string;
  readonly settlementKey?: string;
  readonly currency?: string;
  readonly state?: string;
};
/** A mesma liquidação contada de novo no extrato ou nas contas. Confere o valor e nunca vira segunda receita. */
export type M03MirrorRow = {
  readonly table: "conta_corrente" | "contas";
  readonly key: string;
  /** Texto decimal da origem, em reais. */
  readonly value: string;
  readonly settles?: { readonly obligationKey: string; readonly settlementKey: string; readonly currency: string };
};
export type M03ReconciliationInput = {
  /** O retrato que a carga montou para este lote. Suas tabelas dizem quais linhas têm de aparecer. */
  readonly base: LegacyReconciliationSnapshot;
  /** Lidas da cópia capturada do legado. */
  readonly source: readonly M03MoneyRow[];
  /** As mesmas linhas como o lote as guardou no acervo. */
  readonly target: readonly M03MoneyRow[];
  readonly mirrors: readonly M03MirrorRow[];
};

type HoldReason =
  | "amount_invalid" | "currency_unknown" | "obligation_unknown" | "settlement_unknown" | "state_unknown" | "group_incomplete"
  | "row_missing" | "row_not_loaded" | "row_repeated" | "mirror_unlinked" | "mirror_amount_mismatch";
/** Linha em espera. A chave é privada: não sai na tela. */
export type M03ReconciliationHold = { readonly side: "source" | "target"; readonly table: string; readonly key: string; readonly reason: HoldReason };

const KEY_COLUMN = { m10_pagamentos: "pag_id", m10_estornos: "est_id" } as const;
type MoneyTable = keyof typeof KEY_COLUMN;
const TABLES = Object.keys(KEY_COLUMN) as MoneyTable[];
const COLUMN: Readonly<Record<MoneyTable, Readonly<Record<LegacyReconciliationMoneyField, string | null>>>> = {
  m10_pagamentos: {
    calculated: "pag_calculado", charged: "pag_cobrado", paid: "pag_pago", refunded: "pag_estornado", net: "pag_liquido", balance: "pag_saldo",
  },
  m10_estornos: { calculated: null, charged: null, paid: null, refunded: "est_valor", net: null, balance: null },
};
const known = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const NO_MONEY: LegacyMoneyAmounts = {
  calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0",
};
/** Fato sem coordenada nenhuma: o motor o conta como incompleto e o relatório fica bloqueado. */
const HELD: M03ReconciliationMoneyFact = {
  obligationKey: "", settlementKey: "", currency: "", process: "", account: "", month: "", beneficiary: "", state: "", amounts: NO_MONEY,
};
const settlementId = (row: { obligationKey: string; settlementKey: string; currency: string }) =>
  JSON.stringify([row.obligationKey, row.settlementKey, row.currency]);

/**
 * Retrato do M03 para a conciliação: os seis valores de cada liquidação, dos dois lados, na moeda e na obrigação que a
 * origem informou. O motor compara por moeda e por grupo, sem tolerância; cada linha em espera bloqueia o relatório.
 */
export function buildM03ReconciliationSnapshot(input: M03ReconciliationInput): LegacyReconciliationSnapshot {
  return assemble(input).snapshot;
}

/** Por que cada linha ficou em espera, para quem vai completar a origem. */
export function listM03ReconciliationHolds(input: M03ReconciliationInput): readonly M03ReconciliationHold[] {
  return assemble(input).holds;
}

function assemble({ base, source, target, mirrors }: M03ReconciliationInput) {
  if (base.reportVersion !== undefined || base.m03Money !== undefined) throw new Error("legacy_m03_reconciliation_base_invalid");
  const holds: M03ReconciliationHold[] = [];
  const sides = {
    source: readSide("source", base, source, holds),
    target: readSide("target", base, target, holds),
  };
  const settlements = new Map(sides.source.map((fact) => [settlementId(fact), fact]));
  for (const mirror of mirrors) {
    const reason = mirrorProblem(mirror, settlements);
    if (reason) holds.push({ side: "source", table: mirror.table, key: mirror.key, reason });
  }
  const held = (side: "source" | "target") => holds.filter((hold) => hold.side === side).map(() => HELD);
  return {
    holds,
    snapshot: {
      ...base,
      m03Money: { source: [...sides.source, ...held("source")], target: [...sides.target, ...held("target")] },
    } satisfies LegacyReconciliationSnapshot,
  };
}

function readSide(
  side: "source" | "target", base: LegacyReconciliationSnapshot, rows: readonly M03MoneyRow[], holds: M03ReconciliationHold[],
): M03ReconciliationMoneyFact[] {
  const facts: M03ReconciliationMoneyFact[] = [];
  for (const table of TABLES) {
    const loaded = base.tables.filter(({ sourceTable }) => sourceTable === table);
    const expected = new Set(loaded.flatMap((item) => side === "source" ? item.sourceKeys : [...item.preservedKeys, ...item.heldKeys]));
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.table !== table) continue;
      const key = String(row.payload[KEY_COLUMN[table]] ?? "").trim();
      const result = seen.has(key) ? "row_repeated" : !expected.has(key) ? "row_not_loaded" : readFact(row, key, side);
      seen.add(key);
      if (typeof result === "string") holds.push({ side, table, key, reason: result });
      else facts.push(result);
    }
    for (const key of expected) if (!seen.has(key)) holds.push({ side, table, key, reason: "row_missing" });
  }
  if (rows.some(({ table }) => !TABLES.includes(table))) throw new Error("legacy_m03_reconciliation_table_invalid");
  return facts;
}

function readFact(row: M03MoneyRow, key: string, side: "source" | "target"): M03ReconciliationMoneyFact | HoldReason {
  const { table, payload, obligationKey, settlementKey, currency, state } = row;
  if (!isM03StatementCurrency(currency)) return "currency_unknown";
  if (!known(obligationKey)) return "obligation_unknown";
  if (!known(settlementKey)) return "settlement_unknown";
  if (!known(state)) return "state_unknown";
  // Valor ausente não é zero: só a carga guarda o vazio, a conta não o supõe.
  if (LEGACY_M10_MONEY_COLUMNS[table]!.some((column) => !known(payload[column]) || !isCents(column, payload))) return "amount_invalid";
  const [money] = remeasureLegacyM10(table, [{ source_key: key, payload, integrity_sha256: null }]).money;
  const { process, account, month, beneficiary } = money!.group;
  if (![process, account, beneficiary].every(known) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return "group_incomplete";
  const cells = Object.fromEntries(Object.entries(COLUMN[table]).map(([field, sourceColumn]) =>
    [field, sourceColumn ? [{ sourceTable: table, sourceColumn, sourceKey: key }] : []])) as unknown as Record<LegacyReconciliationMoneyField, LegacyMoneyCell[]>;
  return {
    obligationKey, settlementKey, currency, process, account, month, beneficiary, state, amounts: money!.source,
    ...(side === "target" ? { cells } : {}),
  };
}

function isCents(column: string, payload: unknown): boolean {
  try {
    legacyM10CellCents(column, payload);
    return true;
  } catch {
    return false;
  }
}

/** O extrato e a conta têm de apontar uma liquidação que já está no retrato, com o valor cobrado ou o pago dela. */
function mirrorProblem(mirror: M03MirrorRow, settlements: ReadonlyMap<string, M03ReconciliationMoneyFact>): HoldReason | undefined {
  const fact = mirror.settles && settlements.get(settlementId(mirror.settles));
  if (!fact) return "mirror_unlinked";
  let cents: bigint | null;
  try {
    cents = legacyM04MoneyToCents(mirror.value);
  } catch {
    return "amount_invalid";
  }
  if (cents === null) return "amount_invalid";
  return [fact.amounts.chargedCents, fact.amounts.paidCents].some((value) => BigInt(value) === cents) ? undefined : "mirror_amount_mismatch";
}
