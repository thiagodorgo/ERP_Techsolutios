import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../src/config/env.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { PrismaAttachmentRepository } from "../src/modules/attachments/attachment-prisma.repository.js";
import { AttachmentError, FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE } from "../src/modules/attachments/attachment.types.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { PrismaFiscalManualDocumentRepository } from "../src/modules/fiscal/fiscal-manual-document-prisma.repository.js";
import { PrismaFiscalYardAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import { closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { PDF_BYTES } from "./helpers/upload-fixtures.js";

const url = process.env.DATABASE_URL;
const permissions = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"] as const;
const entityType = FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE;
const txOptions = { maxWait: 10_000, timeout: 20_000 };
type Tx = Prisma.TransactionClient;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((release) => { resolve = release; });
  return { promise, resolve };
}

async function backendPid(tx: Tx) {
  const [row] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
  return row.pid;
}

function watchCount(tx: Tx, observe: (count: number) => Promise<void>): Tx {
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property === "attachment") {
        return {
          create: target.attachment.create.bind(target.attachment),
          async count(args: Prisma.AttachmentCountArgs) {
            const count = await target.attachment.count(args);
            await observe(count);
            return count;
          },
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function observeCountOrLock(
  db: PrismaClient, waiter: number, blocker: number, readCount: () => number | undefined,
) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const count = readCount();
    if (count !== undefined) return { count };
    const [row] = await db.$queryRaw<[{ blocked: boolean }]>`
      SELECT ${blocker}::int = ANY(pg_blocking_pids(${waiter}::int)) AS blocked
    `;
    if (row.blocked) return { blocked: true };
  }
  assert.fail("A segunda transação não contou os anexos nem esperou a nota.");
}

function outcome(result: PromiseSettledResult<unknown>): string {
  if (result.status === "fulfilled") {
    assert.ok(result.value);
    return "gravado";
  }
  if (result.reason instanceof AttachmentError) return result.reason.reason;
  throw result.reason;
}

test("N9 parte 3 -db: alcance no app e escrita serializada na nota fiscal", {
  skip: url ? false : "backend-postgres", timeout: 90_000,
}, async (t) => {
  const db = createPrismaClient(url);
  const runtime = await createEphemeralRole(db, url!);
  const prismaGlobal = globalThis as { prisma?: PrismaClient };
  const previousPrisma = prismaGlobal.prisma;
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  prismaGlobal.prisma = runtime.client;
  env.CORE_SAAS_PERSISTENCE = "prisma";

  const tenantId = randomUUID();
  const userId = randomUUID();
  const sessionId = randomUUID();
  const roleId = randomUUID();
  const yard = randomUUID();
  const otherYard = randomUUID();
  const processId = randomUUID();
  const otherProcess = randomUUID();
  const profileId = randomUUID();
  const email = `emissor-${userId}@example.invalid`;
  const actor = { tenantId, userId, email, authType: "jwt", roles: ["finance"], permissions } as const;
  const notes = new PrismaFiscalManualDocumentRepository(runtime.client);
  const fiscalYards = new PrismaFiscalYardAuthorizer(runtime.client);
  const context = {
    authorize: async ({ yardId }: { yardId: string | null }, tx?: Tx) => {
      assert.ok(yardId);
      await fiscalYards.assertAccess(actor, yardId, tx);
    },
  };
  const action = () => ({ tenantId, processId, actorId: userId, now: new Date(), clientActionId: randomUUID() });
  const fileInput = (documentId: string) => ({
    tenantId, entityType, entityId: documentId, actor, fileUrl: "fixture", uploadedBy: userId,
  });
  const fileWhere = (documentId: string) => ({ tenant_id: tenantId, entity_type: entityType, entity_id: documentId, deleted_at: null });
  const countFiles = (documentId: string) => withTenantRls(db, tenantId, (tx) => tx.attachment.count({ where: fileWhere(documentId) }));
  const register = async (documentNumber: string) => (await notes.register({
    ...action(), documentType: "NFSE", documentNumber, issueDate: "2026-01-01",
    documentUrl: "https://notas.exemplo.gov.br/consulta", justification: "Recebida do prestador",
  }, context)).document;
  const scopedTx = <T>(work: (tx: Tx) => Promise<T>) =>
    runtime.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      return work(tx);
    }, txOptions);

  try {
    await db.tenant.create({ data: { id: tenantId, name: "Fiscal de teste", slug: `fiscal-${tenantId}`, modules: ["patios"] } });
    await withTenantRls(db, tenantId, async (tx) => {
      await tx.user.create({ data: { id: userId, tenant_id: tenantId, name: "Emissor de teste", email, status: "active" } });
      await tx.authSession.create({ data: {
        id: sessionId, tenant_id: tenantId, user_id: userId, refresh_token_hash: randomUUID(),
        expires_at: new Date(Date.now() + 3_600_000),
      } });
      for (const id of [yard, otherYard]) {
        await tx.yard.create({ data: { id, tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio de teste", address: "Rua de teste" } });
      }
      await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
        VALUES (${profileId}::uuid, ${tenantId}::uuid, 'Perfil fiscal', 'PUBLIC_AGREEMENT')`;
      for (const [id, currentYard] of [[processId, yard], [otherProcess, otherYard]]) {
        await tx.$executeRaw`INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority,
          vehicle_unidentified, unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
          VALUES (${id}::uuid, ${tenantId}::uuid, ${profileId}::uuid, 'Autoridade de teste', true,
          'Sem identificação', 'CLOSED', now(), ${currentYard}::uuid, ${id}, 0)`;
      }
      await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
        VALUES (${tenantId}::uuid, ${userId}::uuid, 'YARD', ${yard}::uuid, ${userId}::uuid, ${userId}::uuid)`;
      await tx.$executeRaw`INSERT INTO roles (id, tenant_id, key, name, scope)
        VALUES (${roleId}::uuid, ${tenantId}::uuid, 'finance', 'Financeiro de teste', 'tenant')`;
      await tx.$executeRaw`INSERT INTO user_role_assignments (tenant_id, user_id, role_id)
        VALUES (${tenantId}::uuid, ${userId}::uuid, ${roleId}::uuid)`;
    });
    for (const key of permissions) {
      await db.$executeRaw`INSERT INTO permissions (key, description) VALUES (${key}, 'Chave fiscal')
        ON CONFLICT (key) DO NOTHING`;
      await db.$executeRaw`INSERT INTO role_permissions (role_id, permission_id)
        SELECT ${roleId}::uuid, id FROM permissions WHERE key = ${key}`;
    }

    await t.test("A3: envio, lista e download no app completo usam o pátio atual", async () => {
      const document = await register("1");
      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      ]);
      const server = createApp(new PrismaCoreSaasService(
        new PrismaCoreSaasStore(runtime.client), runtime.client,
      )).listen(0, "127.0.0.1");
      try {
        const origin = await getBaseUrl(server);
        const token = await signAccessToken({
          user_id: userId, tenant_id: tenantId, email, roles: ["finance"], session_id: sessionId,
        });
        const path = (id: string) => `/api/v1/impound-processes/${id}/manual-fiscal-documents/${document.id}/files`;
        const call = (target: string, method = "GET") => {
          const body = new FormData();
          body.set("file", new Blob([Uint8Array.from(PDF_BYTES)], { type: "application/pdf" }), "nota.pdf");
          return fetch(origin + target, {
            method, body: method === "POST" ? body : undefined,
            headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
          });
        };
        await db.$executeRaw`DELETE FROM role_permissions WHERE role_id = ${roleId}::uuid
          AND permission_id IN (SELECT id FROM permissions WHERE key = ${permissions[2]})`;
        assert.equal((await call(path(processId), "POST")).status, 403);
        assert.equal(await countFiles(document.id), 0);
        await db.$executeRaw`INSERT INTO role_permissions (role_id, permission_id)
          SELECT ${roleId}::uuid, id FROM permissions WHERE key = ${permissions[2]}`;

        const created = await call(path(processId), "POST");
        assert.equal(created.status, 201, await created.clone().text());
        const { data: file } = await created.json();
        const listed = await call(path(processId));
        assert.equal(listed.status, 200);
        assert.deepEqual((await listed.json()).data, [file]);
        const download = await call(path(processId) + "/" + file.id);
        assert.equal(download.status, 200);
        assert.deepEqual(Buffer.from(await download.arrayBuffer()), PDF_BYTES);
        assert.equal((await call(path(otherProcess), "POST")).status, 404);
        await withTenantRls(db, tenantId, (tx) => tx.impoundProcess.update({
          where: { tenant_id: tenantId, id: processId }, data: { yard_id: otherYard },
        }));
        try {
          assert.equal((await call(path(processId), "POST")).status, 404);
          assert.equal((await call(path(processId))).status, 404);
          assert.equal((await call(path(processId) + "/" + file.id)).status, 404);
          assert.equal(await countFiles(document.id), 1);
        } finally {
          await withTenantRls(db, tenantId, (tx) => tx.impoundProcess.update({
            where: { tenant_id: tenantId, id: processId }, data: { yard_id: yard },
          }));
        }
      } finally {
        await closeServer(server);
      }
    });

    await t.test("A7 NM7: os dois candidatos ao quarto arquivo passam pelo ponto de contagem", async () => {
      const document = await register("2");
      await scopedTx(async (tx) => {
        const repo = new PrismaAttachmentRepository(tx, fiscalYards);
        for (let index = 0; index < 3; index++) assert.ok(await repo.createAttachment(fileInput(document.id)));
      });
      const firstCount = deferred<{ pid: number; count: number }>();
      const secondPid = deferred<number>();
      const release = deferred<void>();
      let secondCount: number | undefined;
      const first = scopedTx(async (tx) => {
        const pid = await backendPid(tx);
        return new PrismaAttachmentRepository(watchCount(tx, async (count) => {
          firstCount.resolve({ pid, count });
          await release.promise;
        }), fiscalYards).createAttachment(fileInput(document.id));
      });
      let second: Promise<unknown> | undefined;
      let measurement: Awaited<ReturnType<typeof observeCountOrLock>> | undefined;
      try {
        const holder = await Promise.race([firstCount.promise, first.then(() => { throw new Error("Faltou a primeira contagem."); })]);
        assert.equal(holder.count, 3);
        second = scopedTx(async (tx) => {
          secondPid.resolve(await backendPid(tx));
          return new PrismaAttachmentRepository(watchCount(tx, async (count) => {
            secondCount = count;
            await release.promise;
          }), fiscalYards).createAttachment(fileInput(document.id));
        });
        void second.catch(() => undefined);
        const waiter = await Promise.race([
          secondPid.promise, second.then(() => { throw new Error("Faltou iniciar a segunda conexão."); }),
        ]);
        measurement = await observeCountOrLock(db, waiter, holder.pid, () => secondCount);
      } finally {
        release.resolve();
        const results = await Promise.allSettled(second ? [first, second] : [first]);
        if (measurement) {
          assert.deepEqual(results.map(outcome), ["gravado", "attachment_limit_reached"], JSON.stringify(measurement));
          assert.equal(secondCount, 4);
          assert.equal(await countFiles(document.id), 4);
        }
      }
    });

    await t.test("A7: anulação que detém a linha recusa o anexo concorrente", async () => {
      const document = await register("3");
      const voided = deferred<number>();
      const release = deferred<void>();
      const waiting = deferred<number>();
      let readCount: number | undefined;
      // A pausa ocorre depois da escrita real e antes do commit da anulação.
      const controlledClient = { $transaction: <T>(work: (tx: Tx) => Promise<T>) =>
        scopedTx(async (tx) => {
          const result = await work(tx);
          voided.resolve(await backendPid(tx));
          await release.promise;
          return result;
        }),
      } as unknown as PrismaClient;
      const cancelling = new PrismaFiscalManualDocumentRepository(controlledClient).void({
        ...action(), documentId: document.id, reason: "Arquivo incorreto",
      }, context);
      let uploading: Promise<unknown> | undefined;
      let measurement: Awaited<ReturnType<typeof observeCountOrLock>> | undefined;
      try {
        const pid = await Promise.race([voided.promise, cancelling.then(() => { throw new Error("A anulação não gravou."); })]);
        uploading = scopedTx(async (tx) => {
          waiting.resolve(await backendPid(tx));
          return new PrismaAttachmentRepository(watchCount(tx, async (count) => {
            readCount = count;
            await release.promise;
          }), fiscalYards).createAttachment(fileInput(document.id));
        });
        void uploading.catch(() => undefined);
        const waiter = await Promise.race([
          waiting.promise, uploading.then(() => { throw new Error("Faltou iniciar a conexão do anexo."); }),
        ]);
        measurement = await observeCountOrLock(db, waiter, pid, () => readCount);
      } finally {
        release.resolve();
        const results = await Promise.allSettled(uploading ? [cancelling, uploading] : [cancelling]);
        if (measurement) {
          assert.deepEqual(results.map(outcome), ["gravado", "entity_voided"], JSON.stringify(measurement));
          assert.equal(await countFiles(document.id), 0);
          assert.equal((await notes.findById(tenantId, processId, document.id))?.status, "VOIDED");
        }
      }
    });
  } finally {
    env.CORE_SAAS_PERSISTENCE = previousPersistence;
    prismaGlobal.prisma = previousPrisma;
    try {
      await withTenantRls(db, tenantId, async (tx) => {
        const where = { tenant_id: tenantId };
        await tx.attachment.deleteMany({ where });
        await tx.auditLog.deleteMany({ where });
        await tx.fiscalManualDocument.deleteMany({ where });
        await tx.impoundProcess.deleteMany({ where });
        await tx.userAccessScope.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.authSession.deleteMany({ where });
        await tx.$executeRaw`DELETE FROM role_permissions WHERE role_id IN
          (SELECT id FROM roles WHERE tenant_id = ${tenantId}::uuid AND id = ${roleId}::uuid)`;
        await tx.role.deleteMany({ where: { tenant_id: tenantId, id: roleId } });
        await tx.yard.deleteMany({ where });
        await tx.user.deleteMany({ where });
        await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid AND id = ${profileId}::uuid`;
      });
      await db.branch.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      try { await runtime.drop(); } finally { await db.$disconnect(); }
    }
  }
});
