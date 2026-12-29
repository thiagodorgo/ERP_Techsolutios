import assert from "node:assert/strict";
import test from "node:test";

import {
  consumePendingCutoverNotices,
  receiveCutoverNotice,
  type CutoverNotice,
  type CutoverNoticeMailboxStore,
  type StoredCutoverNotice,
} from "../src/modules/legacy-import/cutover-notice-mailbox.js";

const TENANT = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

function makeStore(initialMode: string | undefined): CutoverNoticeMailboxStore & {
  rows: StoredCutoverNotice[];
  mode: string | undefined;
  failOnceInsert: boolean;
} {
  const consumedIds = new Set<string>();
  const store = {
    rows: [] as StoredCutoverNotice[],
    mode: initialMode,
    failOnceInsert: false,
    async readMode() {
      return store.mode;
    },
    async find(tenantId, origin, externalId) {
      return store.rows.find((row) =>
        row.tenantId === tenantId && row.origin === origin && row.externalId === externalId);
    },
    async insert(notice: CutoverNotice) {
      if (store.failOnceInsert) {
        store.failOnceInsert = false;
        throw new Error("persist_failed");
      }
      const row: StoredCutoverNotice = { ...notice, id: `n${store.rows.length + 1}` };
      store.rows.push(row);
      return row;
    },
    async listPending(tenantId) {
      return store.rows.filter((row) => row.tenantId === tenantId && !consumedIds.has(row.id));
    },
    async markConsumed(tenantId, ids) {
      const set = new Set(ids);
      const marked: string[] = [];
      for (const row of store.rows) {
        if (row.tenantId === tenantId && set.has(row.id) && !consumedIds.has(row.id)) {
          consumedIds.add(row.id);
          marked.push(row.id);
        }
      }
      return marked;
    },
  };
  return store;
}

const notice = (overrides: Partial<Omit<CutoverNotice, "receivedAt">> = {}) => ({
  tenantId: TENANT,
  origin: "stripe",
  externalId: "evt_123",
  kind: "payment" as const,
  envelopeRef: "webhook_evt_123",
  ...overrides,
});

test("T-caixa recebe e deduplica por organização+origem+id externo, sem consumir", async () => {
  const store = makeStore("PREPARING");
  const first = await receiveCutoverNotice(store, notice(), new Date("2026-12-29T20:00:00Z"));
  assert.equal(first.status, "stored");
  const duplicate = await receiveCutoverNotice(store, notice(), new Date("2026-12-29T20:01:00Z"));
  assert.equal(duplicate.status, "duplicate");
  if (duplicate.status === "duplicate") assert.equal(duplicate.existing.externalId, "evt_123");
  assert.equal(store.rows.length, 1, "duplicata não pode reenfileirar");
});

test("T-caixa recusa origem/kind/referência fora da allowlist antes de gravar", async () => {
  const store = makeStore("PREPARING");
  for (const bad of [
    notice({ origin: "unknown" }),
    notice({ kind: "withdrawal" as never }),
    notice({ envelopeRef: "s3://bucket/key" }),
    notice({ externalId: "spaço inválido" }),
    notice({ tenantId: "not-a-uuid" }),
  ]) {
    const result = await receiveCutoverNotice(store, bad as never, new Date());
    assert.equal(result.status, "rejected", JSON.stringify(bad));
  }
  assert.equal(store.rows.length, 0, "validado errado não pode gravar");
});

test("T-caixa falha ao persistir não devolve ACK de recebimento", async () => {
  const store = makeStore("PREPARING");
  store.failOnceInsert = true;
  await assert.rejects(() => receiveCutoverNotice(store, notice(), new Date()), /persist_failed/);
  assert.equal(store.rows.length, 0);
});

test("T-caixa congelada guarda sem consumir e preserva o aviso de outra organização", async () => {
  const store = makeStore("FROZEN_FOR_LOAD");
  await receiveCutoverNotice(store, notice(), new Date());
  const blocked = await consumePendingCutoverNotices(store, TENANT);
  assert.equal(blocked.status, "blocked");
  if (blocked.status === "blocked") assert.equal(blocked.mode, "FROZEN_FOR_LOAD");
  assert.equal(store.rows.length, 1, "congelado não pode perder o aviso");
});

test("T-caixa aberta consome cada aviso uma única vez", async () => {
  const store = makeStore("OPEN");
  await receiveCutoverNotice(store, notice({ externalId: "a" }), new Date());
  await receiveCutoverNotice(store, notice({ externalId: "b" }), new Date());
  await receiveCutoverNotice(store, notice({ tenantId: OTHER, externalId: "c" }), new Date());
  const consumed = await consumePendingCutoverNotices(store, TENANT);
  assert.equal(consumed.status, "consumed");
  if (consumed.status === "consumed") assert.equal(consumed.notices.length, 2, "só os da organização");
  const again = await consumePendingCutoverNotices(store, TENANT);
  assert.equal(again.status, "consumed");
  if (again.status === "consumed") assert.equal(again.notices.length, 0, "consome uma vez só");
  const other = await consumePendingCutoverNotices(store, OTHER);
  if (other.status === "consumed") assert.equal(other.notices.length, 1, "outra organização preservada");
});

test("T-caixa preserva avisos que chegam durante a volta e consome após abrir", async () => {
  const store = makeStore("FROZEN_FOR_LOAD");
  await receiveCutoverNotice(store, notice({ externalId: "during" }), new Date());
  store.mode = "OPEN";
  const consumed = await consumePendingCutoverNotices(store, TENANT);
  assert.equal(consumed.status, "consumed");
  if (consumed.status === "consumed") assert.equal(consumed.notices.length, 1);
  if (consumed.status === "consumed") assert.equal(consumed.notices[0]!.externalId, "during");
});