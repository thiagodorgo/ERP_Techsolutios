import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import type { FinancialYardStampPrismaRepository } from "../src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.js";
import { FinancialYardStampService } from "../src/modules/financial-yard-stamps/financial-yard-stamp.service.js";
import { stampRecordKey, type StampFamily, type StoredStampBatch, type StoredStampItem } from "../src/modules/financial-yard-stamps/financial-yard-stamp.types.js";

const actor = { tenantId: "org", userId: "a", permissions: [] };
const yardId = "yard";
const title = { type: "title", recordId: "title-id" } as const;
const payment = { type: "entry", recordId: "payment-id" } as const;

function fixture() {
  const history = new Map<string, StoredStampBatch>();
  const records = [title, payment].map((record) => ({ ...record, yard_id: null as string | null, linked: true }));
  const references = () => records.filter((record) => record.linked);
  const tx = {
    userAccessScope: { findMany: async () => [{ id: "scope", scope_type: "ORGANIZATION" }] },
    financialTitleChange: { create: async () => ({}) },
    $queryRaw: async (input: Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => {
      const sql = "sql" in input ? input.sql : input.join("?");
      if (sql.includes("WITH RECURSIVE")) {
        return (values[0] as string[]).map((id, index) => ({
          seed_index: index + 1,
          members: (references().some((row) => row.recordId === id) ? references() : records.filter((row) => row.recordId === id))
            .map((row) => ({ type: row.type, recordId: row.recordId, yardId: row.yard_id, decided: false })),
        }));
      }
      if (sql.includes("COUNT(*)") || sql.includes("ORDER BY pending.type")) {
        const decided = [...history.values()].flatMap((batch) => batch.items).filter((item) =>
          item.proposedYardId === null && (item.status === "applied" || item.status === "kept"));
        const pending = records.filter((row) => row.yard_id === null && !(sql.includes("proposed_yard_id IS NULL") &&
          decided.some((item) => stampRecordKey(item) === stampRecordKey(row))));
        if (sql.includes("ORDER BY pending.type")) return pending.map((row) => ({ type: row.type, recordId: row.recordId }));
        return ["title", "entry", "cheque"].map((type) => ({
          origin: type, count: pending.filter((row) => row.type === type).length,
          amount_cents: pending.filter((row) => row.type === type).length * 100,
        }));
      }
      if (sql.includes("SELECT account_id FROM financial_entries")) return [{ account_id: "account" }];
      if (sql.includes("FROM financial_account_yards")) return [{ yard_id: yardId }];
      if (sql.includes("AS amount_cents")) return records.map((row) => ({
        ...row, record_id: row.recordId, title_id: row.linked ? title.recordId : null, amount_cents: 100,
      }));
      throw new Error(`Consulta inesperada no teste: ${sql}`);
    },
  };
  const setStatus = (id: string, status: StoredStampBatch["status"]) => {
    history.set(id, { ...history.get(id)!, status });
  };
  const repository = {
    withBudget: async (_tenant: string, work: (client: typeof tx) => Promise<unknown>) => work(tx),
    saveDraft: async (_actor: typeof actor, families: StampFamily[]) => {
      const id = String(history.size + 1);
      history.set(id, {
        id, status: "draft", mode: "manual", createdAt: new Date(0), appliedAt: null,
        items: families.flatMap((family) => family.items.map((item) => ({
          id: stampRecordKey(item), batchId: id, familyId: family.familyId, type: item.type, recordId: item.recordId,
          proposedYardId: family.yardId, origin: family.origin, status: "proposed",
          proof: { recordState: item.state ?? "", recordLinks: item.links ?? "" },
        }))),
      });
      return id;
    },
    lockBatch: async (_tx: unknown, _tenant: string, id: string) => history.get(id),
    getBatch: async (_tenant: string, id: string) => history.get(id),
    lockFamilyRecords: async () => {},
    usedAfter: async () => null,
    readApplyTime: async () => new Date(0),
    applyRecords: async (_tx: unknown, _tenant: string, type: string, items: Array<{ recordId: string; yardId: string | null }>) => {
      const writes = items.filter((item) => item.yardId !== null);
      for (const item of writes) records.find((row) => row.type === type && row.recordId === item.recordId)!.yard_id = item.yardId;
      return writes.length;
    },
    undoRecords: async () => 0,
    updateItemsStatus: async (_tx: unknown, _tenant: string, id: string, status: StoredStampItem["status"], families: string[]) => {
      const batch = history.get(id)!;
      history.set(id, { ...batch, items: batch.items.map((item) => families.includes(item.familyId) ? { ...item, status } : item) });
    },
    setBatchApplied: async (_tx: unknown, _tenant: string, id: string) => setStatus(id, "applied"),
    setBatchUndone: async (_tx: unknown, _tenant: string, id: string) => setStatus(id, "undone"),
  } as unknown as FinancialYardStampPrismaRepository;
  const service = new FinancialYardStampService(repository);
  return { service, records, history, anotherReader: new FinancialYardStampService(repository) };
}

test("G1 · a seleção manual do título completa e grava o pagamento vinculado", async () => {
  const { service, records } = fixture();
  const draft = await service.createBatch(actor, { mode: "manual", records: [{ ...title, yardId }] });
  assert.deepEqual(draft.families.map((family) => family.items.map(stampRecordKey).sort()), [["entry:payment-id", "title:title-id"]]);
  await service.apply(actor, draft.batchId, {});
  assert.deepEqual(records.map((row) => row.yard_id), [yardId, yardId]);
});

test("G2 · geral da empresa sai da fila de outra sessão e o lote pode desfazer", async () => {
  const { service, anotherReader } = fixture();
  const otherActor = { ...actor, userId: "b" };
  const draft = await service.createBatch(actor, { mode: "manual", records: [title, payment] });
  await service.apply(actor, draft.batchId, {});
  const count = async () => (await anotherReader.listPending(otherActor)).reduce((sum, row) => sum + row.count, 0);
  assert.equal(await count(), 0);
  assert.deepEqual(await anotherReader.listPendingRecords(otherActor, {}), { records: [], nextOffset: null });
  assert.equal((await anotherReader.getBatch(otherActor, draft.batchId)).status, "applied");
  await anotherReader.undo(otherActor, draft.batchId, { reason: "rever decisão manual" });
  assert.equal(await count(), 2);
  const pending = await anotherReader.listPendingRecords(otherActor, {});
  assert.deepEqual(pending.records.map(stampRecordKey).sort(), ["entry:payment-id", "title:title-id"]);
});

test("G1 · aplicar recusa o vínculo ausente do rascunho e mantém todas as linhas sem pátio", async () => {
  const { service, records, history } = fixture();
  records[1]!.linked = false;
  const draft = await service.createBatch(actor, { mode: "manual", records: [{ ...title, yardId }] });
  records[1]!.linked = true;

  await assert.rejects(service.apply(actor, draft.batchId, {}), {
    reason: "manual_family_incomplete",
    details: { families: [{ familyId: title.recordId, missing: [payment] }] },
  });
  assert.deepEqual(records.map((row) => row.yard_id), [null, null]);
  assert.equal(history.get(draft.batchId)?.status, "draft");
});
