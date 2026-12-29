import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFiscalManualDocumentRepository } from "../src/modules/fiscal/fiscal-manual-document-prisma.repository.js";
import type { RegisterFiscalManualDocumentInput } from "../src/modules/fiscal/fiscal-manual-document.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const MIGRATION = "20270104100000_fiscal_manual_documents";
const TABLE = "fiscal_manual_documents";

const accessKey = "1".repeat(43) + "2";
const now = new Date("2026-12-26T12:00:00Z");
const authorization = { authorize: async () => {} };

if (!connectionString) {
  test("n9-notamao1-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  const admin = createPrismaClient(connectionString);
  let runtime: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  const createdTenants: string[] = [];

  async function seed() {
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Organização de teste", slug: `n9-${suffix}` } });
    createdTenants.push(tenant.id);
    return withTenantRls(admin, tenant.id, async (tx) => {
      const [profile] = await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id
      `;
      const [actor] = await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO users (tenant_id, name, email, status)
        VALUES (${tenant.id}::uuid, 'Emissor de teste', ${`n9-${suffix}@example.invalid`}, 'active') RETURNING id
      `;
      const fixtureBranchId = await insertFilialSql(tx, tenant.id);
      const [yard] = await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO yards (tenant_id, name, address, city_ibge_code, branch_id)
        VALUES (${tenant.id}::uuid, 'Pátio de teste', 'Rua de Teste, 1', '3550308', ${fixtureBranchId}::uuid) RETURNING id
      `;
      const [process] = await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
          unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
        VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade de teste', true, 'Sem identificação',
          'CLOSED', now(), ${yard.id}::uuid, ${`RM-${suffix}`}, 0) RETURNING id
      `;
      return { tenantId: tenant.id, actorId: actor.id, processId: process.id, yardId: yard.id, profileId: profile.id };
    });
  }

  async function cleanup(tenant: Awaited<ReturnType<typeof seed>>) {
    await withTenantRls(admin, tenant.tenantId, async (tx) => {
      const where = { tenant_id: tenant.tenantId };
      await tx.auditLog.deleteMany({ where });
      await tx.fiscalManualDocument.deleteMany({ where });
      await tx.impoundProcess.deleteMany({ where });
      await tx.yard.deleteMany({ where });
      await tx.user.deleteMany({ where });
      await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${tenant.tenantId}::uuid AND id = ${tenant.profileId}::uuid`;
    });
    await admin.branch.deleteMany({ where: { tenant_id: tenant.tenantId } });
    await admin.tenant.delete({ where: { id: tenant.tenantId } });
  }

  const fixtures: Awaited<ReturnType<typeof seed>>[] = [];
  before(async () => { runtime = await createEphemeralRole(admin, connectionString); });
  after(async () => {
    try {
      for (const fixture of fixtures) await cleanup(fixture);
      for (const id of createdTenants.filter((id) => !fixtures.some((fixture) => fixture.tenantId === id))) {
        await admin.branch.deleteMany({ where: { tenant_id: id } });
        await admin.tenant.delete({ where: { id } });
      }
    } finally {
      try { await runtime?.drop(); } finally { await admin.$disconnect(); }
    }
  });

  async function createFixture() {
    const fixture = await seed();
    fixtures.push(fixture);
    const input: RegisterFiscalManualDocumentInput = {
      tenantId: fixture.tenantId, processId: fixture.processId, actorId: fixture.actorId, now,
      documentType: "NFSE", documentNumber: "91", issueDate: "2026-12-26",
      accessKey, justification: "Nota recebida do prestador", clientActionId: "register-manual",
    };
    return { ...fixture, input };
  }

  function repository() {
    return new PrismaFiscalManualDocumentRepository(runtime!.client);
  }

  test("catálogo: migração aplicada, índices por nome e definição, ENABLE e FORCE", async () => {
    const applied = await admin.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name FROM "_prisma_migrations"
      WHERE migration_name = ${MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    `;
    assert.deepEqual(applied, [{ migration_name: MIGRATION }]);
    const rls = await admin.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE oid = to_regclass(${`public.${TABLE}`})
    `;
    assert.deepEqual(rls, [{ enabled: true, forced: true }]);
    const indexes = await admin.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ${TABLE}
      ORDER BY indexname
    `;
    assert.deepEqual(Object.fromEntries(indexes.map(({ indexname, indexdef }) =>
      [indexname, indexdef.replace(/\s+/g, " ")])), {
      fiscal_manual_documents_pkey:
        "CREATE UNIQUE INDEX fiscal_manual_documents_pkey ON public.fiscal_manual_documents USING btree (id)",
      fiscal_manual_documents_active_access_key:
        "CREATE UNIQUE INDEX fiscal_manual_documents_active_access_key ON public.fiscal_manual_documents USING btree (tenant_id, access_key) WHERE ((access_key IS NOT NULL) AND (status = 'REGISTERED'::text))",
      fiscal_manual_documents_active_number:
        "CREATE UNIQUE INDEX fiscal_manual_documents_active_number ON public.fiscal_manual_documents USING btree (tenant_id, process_id, document_type, document_number, issue_date) WHERE (status = 'REGISTERED'::text)",
      fiscal_manual_documents_tenant_actor_action_key:
        "CREATE UNIQUE INDEX fiscal_manual_documents_tenant_actor_action_key ON public.fiscal_manual_documents USING btree (tenant_id, actor_id, client_action_id)",
      fiscal_manual_documents_tenant_id_id_key:
        "CREATE UNIQUE INDEX fiscal_manual_documents_tenant_id_id_key ON public.fiscal_manual_documents USING btree (tenant_id, id)",
      fiscal_manual_documents_tenant_process_created_idx:
        "CREATE INDEX fiscal_manual_documents_tenant_process_created_idx ON public.fiscal_manual_documents USING btree (tenant_id, process_id, created_at)",
    });
  });

  test("RLS: sessões comuns veem apenas notas da organização ativa", async () => {
    const [role] = await runtime!.client.$queryRaw<Array<{ superuser: boolean; bypass: boolean }>>`
      SELECT rolsuper AS superuser, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(role, { superuser: false, bypass: false });
    const organizationA = await createFixture();
    const organizationB = await createFixture();
    const repo = repository();
    const first = await repo.register(organizationA.input, authorization);
    const second = await repo.register(organizationB.input, authorization);
    for (const [fixture, note] of [[organizationA, first], [organizationB, second]] as const) {
      const visible = await withTenantRls(runtime!.client, fixture.tenantId, (tx) =>
        tx.$queryRaw<Array<{ id: string; tenant_id: string }>>`SELECT id, tenant_id FROM fiscal_manual_documents`);
      assert.deepEqual(visible, [{ id: note.document.id, tenant_id: fixture.tenantId }]);
    }
    assert.equal(await repo.findById(organizationA.tenantId, organizationB.processId, second.document.id), undefined);
    const removed = await withTenantRls(runtime!.client, organizationA.tenantId, (tx) =>
      tx.fiscalManualDocument.deleteMany({ where: { tenant_id: organizationA.tenantId, id: first.document.id } }));
    assert.equal(removed.count, 0);
    assert.ok(await repo.findById(organizationA.tenantId, organizationA.processId, first.document.id));
  });

  test("CHECKs: justificativa, chave ou link e os quatro campos da anulação", async () => {
    const fixture = await createFixture();
    const { document } = await repository().register(fixture.input, authorization);
    const cases = [
      [Prisma.sql`document_type = 'OUTRO'`, "fiscal_manual_documents_type_chk"],
      [Prisma.sql`document_number = ''`, "fiscal_manual_documents_number_chk"],
      [Prisma.sql`issue_date = DATE '1999-12-31'`, "fiscal_manual_documents_date_chk"],
      [Prisma.sql`access_key = '123'`, "fiscal_manual_documents_access_key_chk"],
      [Prisma.sql`access_key = NULL, document_url = 'http://fiscal.gov.br/nota'`, "fiscal_manual_documents_url_chk"],
      [Prisma.sql`notes = repeat('x', 201)`, "fiscal_manual_documents_notes_chk"],
      [Prisma.sql`origin = 'SYSTEM'`, "fiscal_manual_documents_origin_chk"],
      [Prisma.sql`status = 'UNKNOWN'`, "fiscal_manual_documents_status_chk"],
      [Prisma.sql`status = 'VOIDED', voided_at = now(), voided_by = ${fixture.actorId}::uuid,
        void_reason = 'curt', void_client_action_id = 'void-action'`, "fiscal_manual_documents_void_reason_chk"],
      [Prisma.sql`justification = '  curta  '`, "fiscal_manual_documents_justification_chk"],
      [Prisma.sql`access_key = NULL`, "fiscal_manual_documents_key_or_url_chk"],
      [Prisma.sql`document_url = 'https://fiscal.gov.br/nota'`, "fiscal_manual_documents_key_or_url_chk"],
      [Prisma.sql`voided_at = now()`, "fiscal_manual_documents_void_state_chk"],
      [Prisma.sql`voided_by = ${fixture.actorId}::uuid`, "fiscal_manual_documents_void_state_chk"],
      [Prisma.sql`void_reason = 'Motivo válido'`, "fiscal_manual_documents_void_state_chk"],
      [Prisma.sql`void_client_action_id = 'void-action'`, "fiscal_manual_documents_void_state_chk"],
      [Prisma.sql`status = 'VOIDED', voided_at = now(), voided_by = ${fixture.actorId}::uuid, void_reason = 'Motivo válido'`,
        "fiscal_manual_documents_void_state_chk"],
    ] as const;
    for (const [assignment, check] of cases) {
      await assert.rejects(withTenantRls(runtime!.client, fixture.tenantId, (tx) => tx.$executeRaw`
        UPDATE fiscal_manual_documents SET ${assignment}
        WHERE tenant_id = ${fixture.tenantId}::uuid AND id = ${document.id}::uuid
      `), (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2010" &&
        (error.meta?.driverAdapterError as { cause?: { originalCode?: string; originalMessage?: string } } | undefined)?.cause?.originalCode === "23514" &&
        (error.meta?.driverAdapterError as { cause?: { originalMessage?: string } } | undefined)?.cause?.originalMessage?.includes(`"${check}"`) === true);
    }
    const result = await repository().void({
      ...fixture.input, documentId: document.id, clientActionId: "void-action", reason: "Motivo válido",
    }, authorization);
    assert.equal(result.document.status, "VOIDED");
    assert.equal(result.document.voidClientActionId, "void-action");
  });

  test("T-15 · a nota manual retém o processo antes e depois da anulação", async () => {
    const constraint = "fiscal_manual_documents_process_fkey";
    const definitions = await admin.$queryRaw<Array<{ definition: string }>>`
      SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'public.fiscal_manual_documents'::regclass AND conname = ${constraint}
    `;
    assert.deepEqual(definitions.map(({ definition }) => definition.replace(/\s+/g, " ")), [
      "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    ]);

    const { input, tenantId, processId } = await createFixture();
    const repo = repository();
    const { document } = await repo.register(input, authorization);
    const deleteProcess = () => withTenantRls(admin, tenantId, (tx) => tx.$executeRaw`
      DELETE FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    `);
    const isProcessForeignKeyViolation = (error: unknown) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2010") return false;
      const adapter = error.meta?.driverAdapterError as
        { cause?: { originalCode?: string; originalMessage?: string } } | undefined;
      return adapter?.cause?.originalCode === "23503" &&
        adapter.cause.originalMessage?.includes(`"${constraint}"`) === true;
    };

    await assert.rejects(deleteProcess, isProcessForeignKeyViolation);
    await repo.void({
      ...input, documentId: document.id, clientActionId: "void-for-retention", reason: "Nota duplicada",
    }, authorization);
    await assert.rejects(deleteProcess, isProcessForeignKeyViolation);
    const retained = await repo.findById(tenantId, processId, document.id);
    assert.equal(retained?.id, document.id);
    assert.equal(retained?.status, "VOIDED");
  });

  function simultaneousAuthorization() {
    let waiting = 0;
    let release!: () => void;
    const bothAuthorized = new Promise<void>((resolve) => { release = resolve; });
    return {
      async authorize() {
        waiting += 1;
        if (waiting === 2) release();
        await bothAuthorized;
      },
    };
  }

  test("corrida pela chave de acesso: um lançamento e um conflito de chave", async () => {
    const { input } = await createFixture();
    const repo = repository();
    const authorize = simultaneousAuthorization();
    const results = await Promise.allSettled([
      repo.register(input, authorize),
      repo.register({ ...input, clientActionId: "second-register", documentNumber: "92" }, authorize),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejection = results.find((result) => result.status === "rejected");
    assert.equal(rejection?.reason?.reason, "duplicate_access_key");
    assert.equal((await repo.listByProcess(input.tenantId, input.processId)).length, 1);
  });

  test("corrida pela chave de ação: mesmo pedido ganha um id e uma trilha", async () => {
    const { input } = await createFixture();
    const repo = repository();
    const authorize = simultaneousAuthorization();
    const results = await Promise.all([repo.register(input, authorize), repo.register(input, authorize)]);
    assert.equal(results[0].document.id, results[1].document.id);
    assert.deepEqual(results.map((result) => result.replayed).sort(), [false, true]);
    const trail = await withTenantRls(runtime!.client, input.tenantId, (tx) => tx.auditLog.findMany({
      where: { tenant_id: input.tenantId, entity_id: results[0].document.id },
      select: { action: true, metadata: true },
    }));
    assert.deepEqual(trail, [{
      action: "fiscal.manual_document.registered",
      metadata: { status: "REGISTERED", documentType: "NFSE", justification: input.justification },
    }]);
  });

  test("trilha falha pela FK do autor: nota e evento são revertidos", async () => {
    const { input } = await createFixture();
    const repo = repository();
    const missingActor = randomUUID();
    await assert.rejects(repo.register({ ...input, actorId: missingActor }, authorization), { code: "P2003" });
    assert.deepEqual(await repo.listByProcess(input.tenantId, input.processId), []);
    const trail = await withTenantRls(runtime!.client, input.tenantId, (tx) =>
      tx.auditLog.count({ where: { tenant_id: input.tenantId, action: "fiscal.manual_document.registered" } }));
    assert.equal(trail, 0);
  });
}
