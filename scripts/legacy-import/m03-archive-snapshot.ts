import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildM03ReconciliationSnapshot, listM03ReconciliationHolds,
  type M03BillsInput, type M03MoneyRow, type M03ReconciliationInput,
} from "../../src/modules/legacy-import/importers/m03.reconciliation.js";
import { readM03Archive, type M03Archive } from "../../src/modules/legacy-import/m03-archive-reader.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { readRollbackActor } from "../../src/modules/legacy-import/rollback-authority-prisma.js";
import { readStrict } from "./cutover-transition.js";
import { isTenantId } from "./load-fingerprint.js";
import { readLocalDatabase, readOnlyTenant, resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

export type M03ArchiveRequest = {
  readonly tenantId: string;
  /** Quem pede. O papel é lido do banco no ato, nunca do pedido. */
  readonly actorUserId: string;
  /** O retrato que a carga montou; o lote lido é o dele. */
  readonly base: M03ReconciliationInput["base"];
  /** Linhas da cópia capturada do legado, com moeda, obrigação, liquidação e estado que a origem provou. */
  readonly source: readonly M03MoneyRow[];
  /** As contas a pagar e a receber da cópia capturada, com a prova que a carga recebeu para cada uma. */
  readonly bills: M03BillsInput["source"];
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const sourceId = ({ table, payload }: M03MoneyRow) => JSON.stringify([table, String(payload[table === "m10_pagamentos" ? "pag_id" : "est_id"] ?? "").trim()]);
/** O mesmo inventário de colunas que a carga das contas usa. */
const billInventory = (): M03BillsInput["inventory"] =>
  readFileSync(new URL("../../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage, module] = line.split(";");
    return { itemId: itemId!, description: description!, origin: origin!, usage: usage!, module: module! };
  });

/** O acervo não guarda moeda, obrigação, liquidação nem estado: vêm da mesma linha da origem. O que ela não provou fica em espera. */
export function composeM03ArchiveSnapshot({ base, source, bills }: M03ArchiveRequest, archive: M03Archive) {
  if (!archive.money.length && !archive.bills.length) refuse("evidence_archive_empty");
  const proofs = new Map(source.map((row) => {
    const { payload: _payload, table: _table, ...proof } = row;
    return [sourceId(row), proof];
  }));
  const input: M03ReconciliationInput = {
    base, source,
    target: archive.money.map((row) => ({ ...row, ...proofs.get(sourceId(row)) })),
    mirrors: [],
    bills: { inventory: billInventory(), source: bills, target: archive.bills },
  };
  return { snapshot: buildM03ReconciliationSnapshot(input), holds: listM03ReconciliationHolds(input) };
}

function readRequest(value: unknown): M03ArchiveRequest {
  const fields = value as Partial<M03ArchiveRequest> | null;
  if (!fields || typeof fields !== "object" || Object.keys(fields).length !== 5 || !isTenantId(fields.tenantId) || !isTenantId(fields.actorUserId) ||
      !isTenantId(fields.base?.batchId) || !Array.isArray(fields.base?.tables) || !Array.isArray(fields.source) || !Array.isArray(fields.bills) ||
      fields.source.some((row) => !row?.payload || typeof row.payload !== "object") ||
      fields.bills.some((bill) => !bill?.row || typeof bill.row !== "object" || (bill.proof !== undefined && (!bill.proof || typeof bill.proof !== "object")))) return refuse("evidence_request_invalid");
  return fields as M03ArchiveRequest;
}

const countBy = (values: readonly string[]) => {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
};

/** Só lê o banco, em qualquer modo; `--record` guarda o retrato num arquivo privado novo. Só banco desta máquina e nunca produção. */
export async function main(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const record = args[0] === "--record";
  const [path, output, ...rest] = record ? args.slice(1) : args;
  if (!path || path.startsWith("-") || rest.length || record !== !!output || output?.startsWith("-")) refuse("m03_archive_usage");
  if (env.NODE_ENV === "production") refuse("evidence_production_forbidden");
  const url = readLocalDatabase(env.DATABASE_URL, "source");
  const request = readRequest(await readStrict(path!));
  const destination = record ? await resolveReceiptDestination(output!) : undefined;
  const { tenantId, actorUserId, base } = request;
  const archive = await readOnlyTenant(url, tenantId, async (tx) => {
    const actor = await readRollbackActor(tx, tenantId, actorUserId, new Date());
    return actor.platformOperator ? readM03Archive(tx, { tenantId, batchId: base.batchId }) : refuse("evidence_actor_refused");
  });
  const { snapshot, holds } = composeM03ArchiveSnapshot(request, archive);
  if (destination) await writeReceipt(destination, { snapshot, holds });
  // A tela mostra só quantidades; chave e valor ficam no arquivo privado.
  return {
    recorded: record, status: holds.length ? "held" : "complete",
    archived: countBy([...archive.money.map(({ table }) => table), ...archive.bills.map(() => "contas")]),
    facts: { source: snapshot.m03Money!.source.length, target: snapshot.m03Money!.target.length },
    holds: countBy(holds.map(({ reason }) => reason)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "complete" ? 0 : 1;
  } catch (error) {
    const reason = error instanceof Error && /^(evidence|json|legacy|m03)_[a-z0-9_]+$/.test(error.message) ? error.message : "m03_archive_failed";
    console.error(reason === "m03_archive_usage" ? "Uso: m03-archive-snapshot.ts <pedido.json> | --record <pedido.json> <saida-nova.json>" : reason);
    process.exitCode = 2;
  }
}
