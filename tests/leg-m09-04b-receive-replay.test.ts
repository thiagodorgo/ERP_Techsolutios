import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { AuthorityRemovalTriageService } from "../src/modules/authority/authority-removal-triage.service.js";

// T-C04-db (gate G2) em memória: o aceite do chamado é idempotente por (ator + chave + versão).
// Reenvio do MESMO aceite (mesma chave, MESMA versão) devolve a MESMA OS sem gravar de novo;
// a MESMA chave com versão divergente devolve 409 sem gravar de novo (P-CHAMADO-ACEITE-CHAVE-DIVERGENTE).
// A sonda de regressão é a do j3em0906bbb (E:/ERP/tmp/j3em0906bbb-2812/replay.mjs), que já media
// vermelho no HEAD anterior: a comparação de versão ficava DEPOIS do retorno do replay.

function memoryTx(actor: { tenantId: string; userId: string }, call: string, yard: string) {
  const initialVersion = new Date("2026-12-30T00:00:00.000Z");
  const receivedAt = new Date("2026-12-30T00:01:00.000Z");
  const row: Record<string, unknown> = {
    id: call, plate: null, yardId: yard, status: "OPEN", mergedIntoId: null,
    workOrderId: randomUUID(), updatedAt: initialVersion,
    receivedAt: null, receivedBy: null, receiveClientActionId: null, receiveExpectedUpdatedAt: null,
  };
  let writes = 0;
  let audits = 0;
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async (sql: TemplateStringsArray, ...args: unknown[]) => {
      const query = sql.join("?").trim();
      if (/^SELECT id, plate, updated_at|^SELECT id FROM authority_removal_requests|^SELECT r.id, r.photo_target_ref/.test(query)) return [{ ...row }];
      if (query.startsWith("SELECT yard_id FROM impound_processes")) return [];
      if (query.startsWith("SELECT id FROM yards")) return [{ id: yard }];
      if (query.startsWith("SELECT id FROM users")) return [{ id: actor.userId }];
      if (query.startsWith("UPDATE authority_removal_requests")) {
        writes += 1;
        Object.assign(row, {
          status: "RECEIVED", receivedAt, updatedAt: receivedAt,
          receivedBy: args[0], workOrderId: args[1], receiveClientActionId: args[2], receiveExpectedUpdatedAt: args[3],
        });
        return [{ received_at: receivedAt }];
      }
      throw new Error(`unexpected query: ${query}`);
    },
    userAccessScope: { findMany: async () => [] },
    user: { findFirst: async () => null },
    userRoleAssignment: { count: async () => 1 },
    auditLog: { create: async () => { audits += 1; } },
  };
  const service = new AuthorityRemovalTriageService({ $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) });
  return { service, row, initialVersion, receivedAt, writes: () => writes, audits: () => audits };
}

test("T-C04-db · aceite replay: mesma chave+versão devolve a mesma OS; chave divergente e versão divergente dão 409", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const call = randomUUID();
  const key = randomUUID();
  const yard = randomUUID();
  const { service, initialVersion, receivedAt, writes, audits } = memoryTx(actor, call, yard);

  const first = await service.receive(actor, call, initialVersion, key);
  // Reenvio legítimo: mesma chave e mesma versão.
  const replay = await service.receive(actor, call, initialVersion, key);
  assert.deepEqual(replay, first, "reenvio idêntico devolve o mesmo aceite");

  // Outra chave.
  await assert.rejects(service.receive(actor, call, initialVersion, randomUUID()), { statusCode: 409, reason: "call_already_received" });
  // Mesma chave com versão divergente (o "dado divergente").
  const altered = await service.receive(actor, call, new Date(receivedAt.getTime() + 1000), key)
    .then((result) => ({ result }), (error: { statusCode?: number; reason?: string }) => ({ statusCode: error.statusCode, reason: error.reason }));
  assert.equal(altered.statusCode, 409, "mesma chave com versão divergente devolve 409");
  assert.equal((altered as { reason?: string }).reason, "call_already_received");

  // Não grava de novo: um UPDATE e uma auditoria no total.
  assert.equal(writes(), 1);
  assert.equal(audits(), 1);
});

test("T-C04-db · reenvio com a mesma chave SEM versão declarada não é aceito como replay", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const call = randomUUID();
  const key = randomUUID();
  const yard = randomUUID();
  const { service, initialVersion, writes, audits } = memoryTx(actor, call, yard);

  await service.receive(actor, call, initialVersion, key);
  await assert.rejects(service.receive(actor, call, undefined, key), { statusCode: 409, reason: "call_already_received" });
  assert.equal(writes(), 1);
  assert.equal(audits(), 1);
});

test("T-C04-db · aceite anterior à coluna de versão: mesma chave e mesmo ator devolvem a mesma OS", async () => {
  const actor = { tenantId: randomUUID(), userId: randomUUID() };
  const call = randomUUID();
  const key = randomUUID();
  const { service, row, initialVersion, writes, audits } = memoryTx(actor, call, randomUUID());

  const first = await service.receive(actor, call, initialVersion, key);
  row.receiveExpectedUpdatedAt = null; // como ficou o pedido aceito antes da migração

  assert.deepEqual(await service.receive(actor, call, initialVersion, key), first);
  await assert.rejects(service.receive(actor, call, initialVersion, randomUUID()), { statusCode: 409, reason: "call_already_received" });
  row.receivedBy = randomUUID(); // aceito por outra pessoa
  await assert.rejects(service.receive(actor, call, initialVersion, key), { statusCode: 409, reason: "call_already_received" });
  assert.equal(writes(), 1);
  assert.equal(audits(), 1);
});
