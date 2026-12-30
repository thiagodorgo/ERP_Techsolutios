
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";
import type { Prisma, PrismaClient } from "@prisma/client";

import { env } from "../src/config/env.js";
import { JobQueue } from "../src/infra/jobs/job.queue.js";
import { InMemoryCteCancelRepository, type CteDocument } from "../src/modules/fiscal/cte-cancel.repository.js";
import { CteCancellationService } from "../src/modules/fiscal/cte-cancel.service.js";
import { ClosedCTeIssuer, type CTeIssuerPort } from "../src/modules/fiscal/cte-issuer.port.js";
import { FiscalDocumentController } from "../src/modules/fiscal/fiscal-document.controller.js";
import { FiscalDocumentService, memoryCteCancelRepository } from "../src/modules/fiscal/fiscal-document.service.js";
import { FiscalDocumentError } from "../src/modules/fiscal/fiscal-document.types.js";
import { assertMemoryFiscalRito } from "../src/modules/fiscal/fiscal-reversal.guard.js";

const reason = "Documento emitido em duplicidade";
const code = (status: number, reason: string) => (error: unknown) =>
  error instanceof FiscalDocumentError && error.statusCode === status && error.reason === reason;

function fixture(
  port: Partial<CTeIssuerPort> = {},
  status = "CONFIRMED",
  personalYard = true,
  scope?: { currentYard(): string; allows(yardId: string): boolean },
) {
  const repo = new InMemoryCteCancelRepository();
  const issuer = Object.assign(new ClosedCTeIssuer(), port);
  const document: CteDocument = {
    id: randomUUID(), tenant_id: randomUUID(), process_id: randomUUID(), yard_id: randomUUID(),
    status, number: 7, issuer_document: "00000000000000", environment: "TEST",
    access_key: "synthetic-test-access-key", cancelled_at: status === "CANCELLED" ? new Date() : null,
  };
  repo.seed(document);
  const actor = { tenantId: document.tenant_id, userId: randomUUID(), permissions: ["fiscal_documents:cancel"], roles: [] };
  const service = new FiscalDocumentService(
    {
      findById: async () => null,
      loadProcessContext: async (tenantId: string, processId: string) => tenantId === document.tenant_id
        && processId === document.process_id ? { yardId: scope?.currentYard() ?? document.yard_id } : undefined,
      listByProcessIds: async () => [],
    } as never, {} as never, {} as never,
    {
      assertAccess: async (_actor, yard) => {
        if (scope && !scope.allows(yard)) throw new Error("yard_scope_forbidden");
      },
      resolveAccessScope: async () => ({
        organizationWide: !scope, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set(),
      }),
      accessibleYardIds: scope && (async (_actor, yards) => new Set(yards.filter(scope.allows))),
    }, undefined, undefined,
    { canActInYard: async (_actor, yard) => personalYard && (scope?.allows(yard) ?? yard === document.yard_id) },
    undefined, new CteCancellationService(repo, issuer),
  );
  const controller = new FiscalDocumentController(async () => service);
  const request = (body: object, documentId = document.id) => ({
    body, params: { documentId }, tenantContext: actor, header: () => undefined,
  } as Request);
  const cancel = (value = reason, actionId = "action-01") => controller.cancel(request({ reason: value, client_action_id: actionId }));
  return { actor, cancel, controller, document, repo, request, service };
}

test("T-01 GET do processo lista o CT-e com a projeção pública", async () => {
  const f = fixture();
  assert.deepEqual(await f.service.listForProcess(f.actor, f.document.process_id), [{
    id: f.document.id, documentType: "CTE", status: "CONFIRMED", number: 7, canOpen: false,
    chargeId: null, issuedAt: null,
  }]);
});

test("T-01 consulta CT-e do processo oferece cancelamento só a quem tem a ação efetiva", async () => {
  const f = fixture();
  const read = (permissions: string[]) => f.controller.listCteForProcess({
    ...f.request({}),
    params: { processId: f.document.process_id },
    tenantContext: { ...f.actor, permissions },
  } as Request);
  assert.deepEqual(await read(["fiscal_documents:read", "fiscal_documents:cancel"]), {
    status: 200,
    data: [{
      id: f.document.id, documentType: "CTE", number: 7, status: "CONFIRMED",
      issuedAt: null, canCancel: true,
      details: {
        totalAmount: null, currency: null, recipientName: null, origin: null, destination: null,
        accessKey: f.document.access_key, yardName: null,
      },
    }],
  });
  const readOnly = await read(["fiscal_documents:read"]);
  assert.equal(readOnly.data[0]?.canCancel, false);
  const scoped = fixture({}, "CONFIRMED", false);
  const scopedRead = await scoped.controller.listCteForProcess({
    ...scoped.request({}),
    params: { processId: scoped.document.process_id },
    tenantContext: { ...scoped.actor, permissions: ["fiscal_documents:read", "fiscal_documents:cancel"] },
  } as Request);
  assert.equal(scopedRead.data[0]?.canCancel, false);

  const originalList = f.repo.listForProcess.bind(f.repo);
  const originalYard = randomUUID();
  f.repo.listForProcess = async (...args) => (await originalList(...args)).map((row) => ({ ...row, yardId: originalYard }));
  const transferred = await read(["fiscal_documents:read", "fiscal_documents:cancel"]);
  assert.equal(transferred.data[0]?.canCancel, false);
});

test("T-G1 transferência A→B e B→A: listagens e cancelamento respeitam o pátio gravado no CT-e", async () => {
  const yardA = randomUUID();
  const yardB = randomUUID();
  let currentYard = yardA;
  let allowedYards = new Set([yardA]);
  let issuerCalls = 0;
  const f = fixture({ cancel: async () => { issuerCalls += 1; return { kind: "accepted" }; } }, "CONFIRMED", true, {
    currentYard: () => currentYard,
    allows: (yardId) => allowedYards.has(yardId),
  });
  f.actor.permissions.push("fiscal_documents:read");
  const atA = { ...f.document, id: randomUUID(), yard_id: yardA, number: 17 };
  const atB = { ...f.document, id: randomUUID(), yard_id: yardB, number: 28 };
  f.repo.seed(atA);
  f.repo.seed(atB);

  // Reproduz o contrato da consulta Prisma: documentos de ambos os pátios continuam vinculados ao processo.
  const listAtYard = f.repo.listForProcess.bind(f.repo);
  f.repo.listForProcess = async (tenantId, processId, yardId) => {
    if (yardId !== currentYard) return [];
    const rows = await Promise.all([yardA, yardB].map((yard) => listAtYard(tenantId, processId, yard)));
    return rows.flat();
  };

  const listRequest = () => ({ ...f.request({}), params: { processId: f.document.process_id } }) as Request;
  const listDetails = () => f.controller.listCteForProcess(listRequest());
  const listSummary = async () => (await f.controller.listForProcess(listRequest())).data;
  const cancel = (document: CteDocument) => f.controller.cancel(f.request({
    reason, client_action_id: "transfer-cancel",
  }, document.id));

  for (const [previous, current] of [[atA, atB], [atB, atA]] as const) {
    currentYard = current.yard_id;
    allowedYards = new Set([current.yard_id]);
    await assert.rejects(cancel(previous), code(404, "not_found"));
    assert.equal(issuerCalls, 0);
    assert.deepEqual(await f.repo.findById(f.actor.tenantId, previous.id), previous);

    const details = await listDetails();
    assert.equal(details.status, 200);
    assert.deepEqual(details.data.map(({ id, number }) => ({ id, number })), [{ id: current.id, number: current.number }]);
    assert.equal(details.data[0]?.canCancel, true);

    const summary = await listSummary();
    assert.deepEqual(summary.map(({ id, number }) => ({ id, number })), [{ id: current.id, number: current.number }]);

    allowedYards = new Set([yardA, yardB]);
    const both = await listDetails();
    const historical = both.data.find(({ id }) => id === previous.id);
    assert.ok(historical?.details);
    assert.ok(historical.details.accessKey === previous.access_key);
    assert.equal(historical.canCancel, true);
    assert.deepEqual(new Set((await listSummary()).map(({ id }) => id)), new Set([atA.id, atB.id]));
  }
});

test("T04B-01 cancela o CT-e confirmado direto para CANCELLED", async () => {
  let calls = 0;
  const f = fixture({ cancel: async () => { calls += 1; return { kind: "accepted" }; } });
  f.actor.permissions.push("fiscal_documents:read");
  const result = await f.cancel();
  assert.equal(result.status, 200);
  assert.equal(result.data.status, "CANCELLED");
  assert.equal(result.data.number, 7);
  const after = await f.repo.findById(f.actor.tenantId, f.document.id);
  assert.equal(after?.access_key, f.document.access_key);
  assert.equal(after?.number, f.document.number);
  assert.ok(after?.cancelled_at instanceof Date);
  assert.equal(calls, 1);
});

test("T04B-02 motivo vazio recusa sem escrever", async () => {
  let calls = 0;
  const f = fixture({ cancel: async () => { calls += 1; return { kind: "accepted" }; } });
  await assert.rejects(f.cancel(" "), code(422, "cancel_reason_required"));
  assert.equal(calls, 0);
  assert.deepEqual(await f.repo.findById(f.actor.tenantId, f.document.id), f.document);
  assert.equal((await f.cancel()).status, 200);
});

test("T04B-03 só o CT-e confirmado cancela", async () => {
  for (const status of ["DRAFT", "PROCESSING", "UNKNOWN", "REJECTED", "CANCELLED"]) {
    let calls = 0;
    const f = fixture({ cancel: async () => { calls += 1; return { kind: "accepted" }; } }, status);
    await assert.rejects(f.cancel(), code(422, "cte_cancel_invalid_state"));
    assert.deepEqual(await f.repo.findById(f.actor.tenantId, f.document.id), f.document);
    assert.equal(calls, 0);
  }
});

test("T04B-04 erro do emissor não muda o CT-e", async () => {
  let calls = 0;
  const f = fixture({ cancel: async () => { calls += 1; return { kind: "rejected", code: "501" }; } });
  await assert.rejects(f.cancel(), { reason: "cte_cancel_refused", code: "501" });
  await assert.rejects(f.cancel(), { reason: "cte_cancel_refused", code: "501" });
  assert.equal(calls, 1);
  assert.deepEqual(await f.repo.findById(f.actor.tenantId, f.document.id), f.document);
});

test("T04B-05 queda depois do contato fica pendente e o replay consulta antes", async () => {
  const activity: string[] = [];
  let stableKey: string | undefined;
  const f = fixture({
    async cancel(request) {
      stableKey = request.stableKey;
      activity.push("cancel");
      throw new Error("conexão interrompida");
    },
    async lookupCancel(_issuer, key) {
      activity.push("lookup");
      assert.equal(key, stableKey);
      return { kind: "accepted" };
    },
  });
  f.actor.permissions.push("fiscal_documents:read");
  const pending = await f.cancel();
  assert.equal(pending.status, 202);
  assert.equal(pending.data.status, "CONFIRMED");
  assert.equal(pending.data.cancelPending, true);
  await assert.rejects(f.cancel(reason, "action-02"), code(409, "cte_cancel_in_flight"));
  const completed = await f.cancel();
  assert.equal(completed.status, 200);
  assert.equal(completed.data.replayed, true);
  assert.deepEqual(activity, ["cancel", "lookup"]);
});

test("T04B-06 replay, conflito de chave e intenção aberta", async () => {
  const f = fixture({ cancel: async () => ({ kind: "accepted" }) });
  assert.equal((await f.cancel()).status, 200);
  f.actor.permissions.push("fiscal_documents:read");
  assert.equal((await f.cancel()).data.replayed, true);
  await assert.rejects(f.cancel("Outro motivo de cancelamento"), code(409, "idempotency_conflict"));
  await assert.rejects(f.cancel(reason, "action-02"), code(422, "cte_cancel_invalid_state"));
});

test("T04B-08 recorte pessoal do pátio dá o mesmo 404 do identificador inexistente", async () => {
  let calls = 0;
  const f = fixture({ cancel: async () => { calls += 1; return { kind: "accepted" }; } });
  const otherYard = { ...f.document, id: randomUUID(), yard_id: randomUUID() };
  f.repo.seed(otherYard);
  const body = { reason, client_action_id: "action-01" };
  for (const id of [otherYard.id, randomUUID()]) {
    await assert.rejects(f.controller.cancel(f.request(body, id)), code(404, "not_found"));
  }
  assert.equal(calls, 0);
  assert.equal((await f.cancel()).status, 200);
});

test("T04B-11 D7 recusa estorno com CT-e vivo", async () => {
  const { document } = fixture();
  memoryCteCancelRepository.seed(document);
  try {
    await assert.rejects(assertMemoryFiscalRito(document.tenant_id, document.process_id), code(422, "fiscal_rito_required"));
    memoryCteCancelRepository.seed({ ...document, status: "CANCELLED", cancelled_at: new Date() });
    await assertMemoryFiscalRito(document.tenant_id, document.process_id);
  } finally {
    memoryCteCancelRepository.reset();
  }
});

test("T04B-13 resposta e auditoria sem chave nem motivo", async (t) => {
  const f = fixture({ cancel: async () => ({ kind: "accepted" }) });
  const uncertain = fixture({ cancel: async () => ({ kind: "unknown" }) });
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const records: Prisma.AuditLogUncheckedCreateInput[] = [];
  const writer = {
    $executeRaw: async () => 0,
    auditLog: {
      async create({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) {
        records.push(data);
        return { ...data, id: randomUUID(), created_at: new Date() };
      },
    },
  };
  const storage = { $transaction: (run: (tx: typeof writer) => Promise<unknown>) => run(writer) };
  const globalPrisma = globalThis as { prisma?: PrismaClient };
  const previousPrisma = globalPrisma.prisma;
  globalPrisma.prisma = storage as unknown as PrismaClient;
  t.mock.method(JobQueue.prototype, "enqueue", async () => ({ id: randomUUID() }));

  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  try {
    const { prisma } = await import("../src/database/prisma.js");
    assert.equal(prisma, storage);
    const pending = await uncertain.cancel();
    assert.equal(pending.status, 202);
    assert.deepEqual(pending.data, { id: uncertain.document.id, status: "CONFIRMED" });

    const receipt = await f.cancel();
    assert.deepEqual(receipt.data, { id: f.document.id, status: "CANCELLED" });
    f.actor.permissions.push("fiscal_documents:read");
    const { data } = await f.cancel();
    assert.deepEqual(Object.keys(data).sort(), ["cancelPending", "cancelledAt", "documentType", "id", "number", "replayed", "status"]);
  } finally {
    env.CORE_SAAS_PERSISTENCE = previousPersistence;
    globalPrisma.prisma = previousPrisma;
  }

  assert.deepEqual(records.map(({ action, entity, entity_id, metadata }) => {
    assert.ok(metadata && typeof metadata === "object" && !Array.isArray(metadata));
    assert.deepEqual(Object.keys(metadata).sort(), [
      "actorType", "correlationId", "outcome", "replayed", "resourceId", "resourceType", "severity", "status",
    ]);
    const fiscal = metadata as Prisma.InputJsonObject;
    assert.equal(fiscal.resourceId, entity_id);
    assert.equal(fiscal.resourceType, entity);
    return [action, entity_id, fiscal.status, fiscal.replayed];
  }), [
    ["fiscal.cte.cancel_pending", uncertain.document.id, "CONFIRMED", false],
    ["fiscal.cte.cancelled", f.document.id, "CANCELLED", false],
    ["fiscal.cte.cancelled", f.document.id, "CANCELLED", true],
  ]);
});

test("T04B-14 tamanho do motivo", async () => {
  let calls = 0;
  const f = fixture({ cancel: async () => { calls += 1; return { kind: "accepted" }; } });
  for (const size of [14, 256, 501]) await assert.rejects(f.cancel("á".repeat(size)), code(422, "cte_cancel_reason_length"));
  assert.equal(calls, 0);
  assert.equal((await f.cancel("á".repeat(255))).status, 200);
});

test("Porta de produção fechada conserva CT-e confirmado e responde 503 no replay", async () => {
  const f = fixture();
  await assert.rejects(f.cancel(), code(503, "cte_dispatch_closed"));
  await assert.rejects(f.cancel(), code(503, "cte_dispatch_closed"));
  assert.deepEqual(await f.repo.findById(f.actor.tenantId, f.document.id), f.document);
});

test("O resolvedor consulta uma intenção incerta sem reenviar quando o emissor já recebeu", async () => {
  let lookups = 0;
  let calls = 0;
  const f = fixture({
    cancel: async () => { calls += 1; return { kind: "unknown" }; },
    lookupCancel: async () => { lookups += 1; return { kind: "accepted" }; },
  });
  assert.equal((await f.cancel()).status, 202);
  assert.deepEqual(await f.service.resolveStalledCteCancel(f.actor.tenantId, new Date(Date.now() + 31_000)), { processed: 1, pending: 0 });
  assert.equal((await f.repo.findById(f.actor.tenantId, f.document.id))?.status, "CANCELLED");
  assert.equal(calls, 1);
  assert.equal(lookups, 1);
});
