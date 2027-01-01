import { LEGACY_CURRENCY } from "../financial-evidence.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import { isM03StatementCurrency } from "../m03-payment-statement.service.js";
import { LEGACY_RECONCILIATION_MONEY_FIELDS } from "../reconciliation.types.js";
import type {
  LegacyMoneyAmounts, LegacyMoneyCell, LegacyReconciliationMoneyField, LegacyReconciliationSnapshot, M03ReconciliationMoneyFact,
} from "../reconciliation.types.js";
import { m04MoneyStatus, m04PrivateSourceTable, prepareM04Money, type M04SourceProof } from "./m04.import.js";
import { LEGACY_M10_MONEY_COLUMNS, legacyM10CellCents, remeasureLegacyM10 } from "./m10.import.js";
import { compileLegacyM04ColumnPlan, legacyM04MoneyToCents, type LegacyM04InventoryRow } from "./m04.js";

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
/** As contas a pagar e a receber: é nelas que o legado guarda a obrigação e o pagamento. A chave é `ct_id`. */
export type M03BillsInput = {
  readonly inventory: readonly LegacyM04InventoryRow[];
  /** A linha da cópia capturada e a prova que a carga recebeu para ela. */
  readonly source: readonly { readonly row: Readonly<Record<string, unknown>>; readonly proof?: M04SourceProof }[];
  /** A mesma linha como o lote a guardou, com a chave do acervo. */
  readonly target: readonly { readonly archiveKey: string; readonly row: Readonly<Record<string, unknown>> }[];
};
export type M03ReconciliationInput = {
  /** O retrato que a carga montou para este lote. Suas tabelas dizem quais linhas têm de aparecer. */
  readonly base: LegacyReconciliationSnapshot;
  /** Lidas da cópia capturada do legado. */
  readonly source: readonly M03MoneyRow[];
  /** As mesmas linhas como o lote as guardou no acervo. */
  readonly target: readonly M03MoneyRow[];
  readonly mirrors: readonly M03MirrorRow[];
  readonly bills?: M03BillsInput;
};

type HoldReason =
  | "amount_invalid" | "currency_unknown" | "obligation_unknown" | "settlement_unknown" | "state_unknown" | "group_incomplete"
  | "row_missing" | "history_changed" | "row_not_loaded" | "row_repeated" | "mirror_unlinked" | "mirror_amount_mismatch";
type M04Motive = Extract<ReturnType<typeof prepareM04Money>, { kind: "hold" }>["motive"];
/** Linha em espera. A chave é privada: não sai na tela. */
export type M03ReconciliationHold = { readonly side: "source" | "target"; readonly table: string; readonly key: string; readonly reason: HoldReason | M04Motive };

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

function assemble({ base, source, target, mirrors, bills }: M03ReconciliationInput) {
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
  if (bills) {
    const read = readBills(base, bills, holds);
    sides.source.push(...read.source);
    sides.target.push(...read.target);
  } else {
    // A dimensão opcional só pode faltar quando a carga não contém contas a conferir.
    for (const table of base.tables) {
      if (table.sourceTable !== "contas" && table.sourceTable !== m04PrivateSourceTable("contas")) continue;
      for (const key of table.sourceKeys) holds.push({ side: "source", table: "contas", key, reason: "row_missing" });
    }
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

/** Colunas de `contas` que a régua da carga lê para decidir a obrigação e o pagamento. */
export const M03_BILL_COLUMNS = [
  "ct_id", "ct_receber_pagar", "ct_docto", "ct_cliente_forn", "ct_banco", "ct_emissao", "ct_vencto", "ct_valor",
  "ct_pagto", "ct_valorpago", "ct_taxa", "ct_quitado", "ct_baixado_por",
  "ct_canc", "ct_apagado", "ct_status_nome",
] as const;
type Bill = { readonly archiveKey: string; readonly row: Readonly<Record<string, unknown>>; readonly proof?: M04SourceProof };

/** A decisão é a da própria carga, com a mesma prova nos dois lados. A conta que ela manda ao histórico não vira valor vivo. */
function readBills(base: LegacyReconciliationSnapshot, { inventory, source, target }: M03BillsInput, holds: M03ReconciliationHold[]) {
  const plan = compileLegacyM04ColumnPlan(inventory);
  const facts = { source: [] as M03ReconciliationMoneyFact[], target: [] as M03ReconciliationMoneyFact[] };
  const hold = (side: "source" | "target", key: string, reason: M03ReconciliationHold["reason"]) => holds.push({ side, table: "contas", key, reason });
  const index = (side: "source" | "target", rows: readonly Bill[]) => {
    const byKey = new Map<string, Bill>();
    for (const bill of rows) {
      const key = String(bill.row.ct_id ?? "").trim();
      if (byKey.has(key)) hold(side, key, "row_repeated");
      else byKey.set(key, bill);
    }
    return byKey;
  };
  // O retrato cita a conta pela tabela do legado ou pela do acervo, e a linha pela chave, pelo resumo dela ou pela chave do acervo.
  const loaded = new Set(base.tables.filter(({ sourceTable }) => sourceTable === "contas" || sourceTable === m04PrivateSourceTable("contas")).flatMap(({ sourceKeys }) => sourceKeys));
  const wanted = index("source", source.map((bill) => ({ ...bill, archiveKey: "" })));
  const stored = index("target", target);
  for (const key of stored.keys()) if (!wanted.has(key)) hold("target", key, "row_not_loaded");
  for (const [key, bill] of wanted) {
    const listed = [key, legacyIssueKeyRef("patio_legacy", "contas", key), stored.get(key)?.archiveKey ?? key].filter((name) => loaded.delete(name));
    if (!listed.length) hold("source", key, "row_not_loaded");
    const kept = stored.get(key);
    const pair = [["source", bill], ["target", kept && { ...kept, proof: bill.proof }]] as const;
    const kinds = pair.map(([side, item]) => {
      if (!item) return hold(side, key, "row_missing"), undefined;
      const money = prepareM04Money(plan, { table: "contas", sourceKey: key }, item.row, item.proof ?? {});
      if (money.kind === "hold") hold(side, key, money.motive);
      else if (money.kind === "ready") facts[side].push(...billFacts(key, money, side === "target" ? item.archiveKey : undefined));
      return money.kind;
    });
    if (kinds.every((kind) => kind === "history") && M03_BILL_COLUMNS.some((column) => text(bill.row[column]) !== text(kept!.row[column]))) {
      hold("target", key, "history_changed");
    }
  }
  for (const key of loaded) hold("source", key, "row_missing");
  return facts;
}

const text = (value: unknown) => value == null ? null : String(value);

/** Os mesmos dois efeitos da carga, cada um no seu mês: a obrigação deve o valor da conta e a baixa desconta o que entrou. */
function billFacts(
  key: string, money: Extract<ReturnType<typeof prepareM04Money>, { kind: "ready" }>, archiveKey: string | undefined,
): M03ReconciliationMoneyFact[] {
  const { projection, settlement } = money;
  const fact = (settlementKey: "obligation" | "settlement", day: string, sourceColumn: string, amounts: Partial<Record<LegacyReconciliationMoneyField, bigint>>, balanceColumn = sourceColumn): M03ReconciliationMoneyFact => ({
    obligationKey: key, settlementKey, currency: LEGACY_CURRENCY, process: projection.document ?? "sem documento",
    account: projection.accountSourceKey, month: day.slice(0, 7), beneficiary: projection.partySourceKey,
    state: `${projection.direction}:${m04MoneyStatus(money)}`,
    amounts: { ...NO_MONEY, ...Object.fromEntries(Object.entries(amounts).map(([field, cents]) => [`${field}Cents`, cents.toString()])) },
    ...(archiveKey === undefined ? {} : {
      cells: Object.fromEntries(LEGACY_RECONCILIATION_MONEY_FIELDS.map((field) => [field, amounts[field] === undefined ? [] : [{
        sourceTable: m04PrivateSourceTable("contas"), sourceColumn: field === "balance" ? balanceColumn : sourceColumn, sourceKey: archiveKey, ...(amounts[field]! < 0n ? { negative: true } : {}),
      }]])) as unknown as Record<LegacyReconciliationMoneyField, LegacyMoneyCell[]>,
    }),
  });
  const { cents } = projection;
  // D-DONO-3012: a quitada a menor zera o saldo pelo valor da conta; pago é só o que entrou, e a diferença não vira recebimento.
  const settled = settlement?.differenceCents ? { balance: -cents, column: "ct_valor" } : { balance: -(settlement?.cents ?? 0n), column: "ct_valorpago" };
  return [
    fact("obligation", projection.issueDate, "ct_valor", { calculated: cents, charged: cents, balance: cents }),
    ...(settlement ? [fact("settlement", settlement.paidOn, "ct_valorpago", { paid: settlement.cents, net: settlement.cents, balance: settled.balance }, settled.column)] : []),
  ];
}
