import assert from "node:assert/strict";
import test from "node:test";
import { Prisma, type PrismaClient } from "@prisma/client";
import { InMemoryFiscalManualDocumentRepository } from "../src/modules/fiscal/fiscal-manual-document.repository.js";
import { PrismaFiscalManualDocumentRepository } from "../src/modules/fiscal/fiscal-manual-document-prisma.repository.js";
import type { RegisterFiscalManualDocumentInput } from "../src/modules/fiscal/fiscal-manual-document.types.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const processId = "10000000-0000-4000-8000-000000000002";
const yardId = "10000000-0000-4000-8000-000000000003";
const actorId = "10000000-0000-4000-8000-000000000004";
const accessKey = "1".repeat(43) + "2";
const now = new Date("2026-12-26T12:00:00Z");
const input: RegisterFiscalManualDocumentInput = {
  tenantId, processId, actorId, now,
  documentType: "NFSE", documentNumber: "91", issueDate: "2026-12-26",
  accessKey, justification: "Nota emitida pelo prestador", clientActionId: "manual-registration",
};
const process = { id: processId, tenantId, yardId, status: "CLOSED" };
const authorization = { authorize: async () => {} };

test("NM4 memória: falha na trilha reverte a nota e libera nova tentativa", async () => {
  let fail = true;
  const calls: unknown[] = [];
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes: [process],
    async writeAudit(entry) {
      if (fail) throw new Error("trilha indisponível");
      calls.push(entry);
    },
  });
  await assert.rejects(repository.register(input, authorization), /trilha indisponível/);
  assert.deepEqual(await repository.listByProcess(tenantId, processId), []);
  fail = false;
  const { document, replayed } = await repository.register(input, authorization);
  assert.equal(replayed, false);
  assert.deepEqual(await repository.register(input, authorization), { document, replayed: true });
  assert.deepEqual(calls, [{
    tenantId, actorId, entityId: document.id, action: "fiscal.manual_document.registered",
    metadata: { status: "REGISTERED", documentType: "NFSE", justification: input.justification },
  }]);
});

test("NM5 memória: chave de nota nossa não cancelada impede lançamento", async () => {
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes: [process],
    issuedDocuments: [{ tenantId, accessKey, status: "CONFIRMED" }],
  });
  await assert.rejects(repository.register(input, authorization), { statusCode: 409, reason: "duplicate_access_key" });
  assert.deepEqual(await repository.listByProcess(tenantId, processId), []);
});

function prismaFixture({ failAudit = false, issuedKey = false, collision = false } = {}) {
  const committed: unknown[] = [];
  const steps: string[] = [];
  const auditLog = {
    async create() {
      steps.push("audit");
      if (failAudit) throw new Error("trilha indisponível");
    },
  };
  const client = {
    auditLog,
    async $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
      const pending: unknown[] = [];
      const tx = {
        async $executeRaw() { steps.push("tenant"); },
        async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
          assert.match(strings.join("?"), /FROM impound_processes.*FOR SHARE/s);
          assert.deepEqual(values, [tenantId, processId]);
          steps.push("process");
          return [{ id: processId, yard_id: yardId, status: "CLOSED" }];
        },
        fiscalManualDocument: {
          async findFirst() { return null; },
          async create({ data }: { data: Record<string, unknown> }) {
            steps.push("insert");
            if (collision) throw new Prisma.PrismaClientKnownRequestError("unique", {
              code: "P2002", clientVersion: "7.8.0",
              meta: { driverAdapterError: { cause: { originalCode: "23505", originalMessage: 'duplicate key value violates unique constraint "fiscal_manual_documents_active_access_key"' } } },
            });
            const row = { id: "manual-id", status: "REGISTERED", origin: "MANUAL", ...data };
            pending.push(row);
            return row;
          },
        },
        fiscalDocument: {
          async findFirst({ where }: { where: Record<string, unknown> }) {
            steps.push("issued");
            assert.deepEqual(where, { tenant_id: tenantId, access_key: accessKey, status: { not: "CANCELLED" } });
            return issuedKey ? { id: "issued-id" } : null;
          },
        },
        auditLog,
      };
      const result = await work(tx as unknown as Prisma.TransactionClient);
      committed.push(...pending);
      return result;
    },
  };
  const repository = new PrismaFiscalManualDocumentRepository(client as unknown as PrismaClient);
  return {
    repository, committed, steps,
    authorization: {
      async authorize(context: { yardId: string | null }, tx?: Prisma.TransactionClient) {
        assert.equal(context.yardId, yardId);
        assert.ok(tx);
        steps.push("authorization");
      },
    },
  };
}

test("PrismaPg identifica conflito pela restrição na mensagem original", async () => {
  const fixture = prismaFixture({ collision: true });
  await assert.rejects(fixture.repository.register(input, fixture.authorization), { statusCode: 409, reason: "duplicate_access_key" });
  assert.deepEqual(fixture.committed, []);
});

test("NM4 Prisma: rejeição da trilha deixa a transação sem nota persistida", async () => {
  const fixture = prismaFixture({ failAudit: true });
  await assert.rejects(fixture.repository.register(input, fixture.authorization), /trilha indisponível/);
  assert.deepEqual(fixture.committed, []);
  assert.deepEqual(fixture.steps, ["tenant", "process", "authorization", "issued", "insert", "audit"]);
});

test("NM5 Prisma: chave emitida na própria organização recusa antes da gravação", async () => {
  const fixture = prismaFixture({ issuedKey: true });
  await assert.rejects(fixture.repository.register(input, fixture.authorization), { statusCode: 409, reason: "duplicate_access_key" });
  assert.deepEqual(fixture.committed, []);
  assert.deepEqual(fixture.steps, ["tenant", "process", "authorization", "issued"]);
});

test("registrar confere o pátio atual antes do replay e inclui justificativa no digest", async () => {
  const repository = new InMemoryFiscalManualDocumentRepository({ processes: [process] });
  const accepted = await repository.register(input, authorization);
  assert.equal(accepted.document.yardId, yardId);
  const denied = {
    async authorize() { throw new Error("pátio fora do alcance"); },
  };
  await assert.rejects(repository.register(input, denied), /pátio fora do alcance/);
  await assert.rejects(repository.register({
    ...input, justification: "Documento do outro prestador",
  }, authorization), { statusCode: 409, reason: "idempotency_conflict" });
  const replay = await repository.register({ ...input, justification: ` ${input.justification} ` }, authorization);
  assert.deepEqual(replay, { document: accepted.document, replayed: true });
});

test("anulação retém a nota, libera os índices parciais e só grava uma trilha", async () => {
  const audit: unknown[] = [];
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes: [process], async writeAudit(entry) { audit.push(entry); },
  });
  const { document } = await repository.register(input, authorization);
  await assert.rejects(repository.register({
    ...input, clientActionId: "other-registration", documentNumber: "92",
  }, authorization), { statusCode: 409, reason: "duplicate_access_key" });
  await assert.rejects(repository.register({
    ...input, clientActionId: "other-registration", accessKey: undefined, documentUrl: "https://fiscal.gov.br/nota",
  }, authorization), { statusCode: 409, reason: "duplicate_document_number" });
  const voidInput = {
    tenantId, processId, actorId, now, documentId: document.id,
    clientActionId: "manual-void", reason: "Emitida em duplicidade",
  };
  const voided = await repository.void(voidInput, authorization);
  assert.equal(voided.document.status, "VOIDED");
  assert.equal(voided.document.voidClientActionId, "manual-void");
  assert.deepEqual(await repository.void({ ...voidInput, clientActionId: "another-void" }, authorization),
    { document: voided.document, replayed: true });
  await assert.rejects(repository.void({ ...voidInput, reason: "Motivo diferente" }, authorization),
    { statusCode: 409, reason: "void_reason_conflict" });
  const next = await repository.register({ ...input, clientActionId: "other-registration" }, authorization);
  assert.notEqual(next.document.id, document.id);
  assert.equal((await repository.listByProcess(tenantId, processId)).length, 2);
  assert.deepEqual(await repository.findById(tenantId, processId, document.id), voided.document);
  assert.equal(await repository.findById(tenantId, actorId, document.id), undefined);
  assert.equal(await repository.findById(actorId, processId, document.id), undefined);
  assert.deepEqual(audit[1], {
    tenantId, actorId, entityId: document.id, action: "fiscal.manual_document.voided",
    metadata: { status: "VOIDED", justification: voidInput.reason },
  });
  assert.equal(audit.length, 3);
});

test("memória recusa processo ausente, em remoção e texto de trilha sensível", async () => {
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes: [{ ...process, status: "IN_REMOVAL" }],
  });
  await assert.rejects(repository.register({ ...input, processId: yardId }, authorization),
    { statusCode: 404, reason: "process_not_found" });
  await assert.rejects(repository.register(input, authorization),
    { statusCode: 409, reason: "process_not_eligible" });
  const eligible = new InMemoryFiscalManualDocumentRepository({ processes: [process] });
  for (const [justification, reason] of [
    [" curto ", "justification_required"],
    ["Documento fiscal 123.456.789-00", "justification_sensitive"],
    ["Documento fiscal 123\u00a0456\u00a0789-00", "justification_sensitive"],
    ["Recebido de exemplo@exemplo.invalid", "justification_sensitive"],
  ]) {
    await assert.rejects(eligible.register({ ...input, justification }, authorization), { statusCode: 422, reason });
  }
  assert.deepEqual(await eligible.listByProcess(tenantId, processId), []);
});

test("falha na trilha da anulação mantém nota ativa", async () => {
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes: [process],
    async writeAudit(entry) {
      if (entry.action === "fiscal.manual_document.voided") throw new Error("trilha indisponível");
    },
  });
  const { document } = await repository.register(input, authorization);
  await assert.rejects(repository.void({
    tenantId, processId, actorId, now, documentId: document.id,
    clientActionId: "manual-void", reason: "Cancelada pelo cliente",
  }, authorization), /trilha indisponível/);
  assert.deepEqual(await repository.findById(tenantId, processId, document.id), document);
});

test("nota nossa cancelada ou de outra organização não bloqueia a chave manual", async () => {
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes: [process],
    issuedDocuments: [
      { tenantId, accessKey, status: "CANCELLED" },
      { tenantId: yardId, accessKey, status: "CONFIRMED" },
    ],
  });
  const { document } = await repository.register(input, authorization);
  assert.equal(document.accessKey, accessKey);
});

test("pátio transferido: autorização recebe o pátio do processo e recusa anulação", async () => {
  const current = { ...process };
  const repository = new InMemoryFiscalManualDocumentRepository({ processes: [current] });
  const { document } = await repository.register(input, authorization);
  current.yardId = "10000000-0000-4000-8000-000000000005";
  await assert.rejects(repository.void({
    tenantId, processId, actorId, now, documentId: document.id,
    clientActionId: "manual-void", reason: "Pedido de correção",
  }, {
    async authorize(scope) {
      assert.equal(scope.yardId, current.yardId);
      throw Object.assign(new Error("pátio fora do alcance"), { statusCode: 403 });
    },
  }), { statusCode: 404, reason: "document_not_found" });
  assert.equal((await repository.findById(tenantId, processId, document.id))?.status, "REGISTERED");
});
