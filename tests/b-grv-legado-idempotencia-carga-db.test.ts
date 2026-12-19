// B-GRV-LEGADO-IDEMPOTENCIA — Arquivo da CARGA (Postgres 16, porta de produção): lease
// tenant-scoped com papel efêmero NOSUPERUSER NOBYPASSRLS. Chama o repositório DIRETO (não o
// runner) para que cada cerca seja o alvo EXATO da mutação correspondente.
// T-01, T-02, T-03, T-04, T-05, T-06.

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  lockHistoricalAttachmentByOrigin,
  type HistoricalAttachmentOrigin,
  type HistoricalAttachmentSeed,
} from "../src/modules/legacy-archive/historical-attachment-origin.js";
import {
  LegacyImportInProgressError,
  LegacyImportLeaseLostError,
} from "../src/modules/legacy-import/legacy-import-lease.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import {
  type CreateLegacyImportBatchInput,
  type LegacyImportLeaseIdentity,
  type ProjectLegacyM02InspectionsInput,
  type ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRV-IDEMP · DB tests exigem DATABASE_URL", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());
  // `prepare` só existe DENTRO de bootstrap(); os subtestes leem o alias no escopo do bloco `else`.
  const prepare = async (tag: string): Promise<TestContext> => (await harness()).prepare(tag);

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    const all = h.tenantIds();
    // A lease (FK RESTRICT → lote/tenant) sai ANTES do lote — teardown disciplinado.
    await h.admin.legacyImportTenantLease.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyInspectionMap.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: all } } });
    for (const role of h.roles) await role.drop();
    await h.admin.$disconnect();
  });

  const batchInput = (): CreateLegacyImportBatchInput => ({
    sourceSnapshot: "grv-snapshot",
    extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1",
    dictionaryVersion: "dictionary-v1",
    scope: "archive",
  });

  const doneInput = (): ResumeLegacyImportBatchInput => ({
    ...batchInput(),
    checkpoint: {},
    counters: { rowsRead: 0n, rowsWritten: 0n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
    state: "done",
  });

  const m02Input = (tenantId: string, batchId: string): ProjectLegacyM02InspectionsInput => ({
    sourceSystem: "legacy-synthetic",
    importBatchId: batchId,
    snapshotDate: "2026-12-01",
    tables: [],
  });

  /** Expira a lease contornando o CHECK `heartbeat_at < expires_at` (o conjunto anda junto). */
  async function forceExpireLease(admin: PrismaClient, tenantId: string): Promise<void> {
    await admin.$executeRaw`
      UPDATE legacy_import_tenant_leases
         SET acquired_at   = clock_timestamp() - interval '3 seconds',
             heartbeat_at  = clock_timestamp() - interval '2 seconds',
             expires_at    = clock_timestamp() - interval '1 second',
             updated_at    = clock_timestamp()
       WHERE tenant_id = ${tenantId}::uuid
    `;
  }

  // ── T-01 — start cria lease e marca running no mesmo commit ──

  test("B-GRV-IDEMP T-01: start cria lease e marca running no mesmo commit", async () => {
    const ctx = await prepare("t01");
    const { batch, lease } = await ctx.repo.createBatchAndAcquireLease(ctx.tenantId, batchInput());

    assert.equal(lease.generation, 1n);
    assert.equal(lease.batchId, batch.id);
    // M-01 mira a atualização `state:"running"` DESTA transação de aquisição.
    assert.equal(batch.state, "running");
    assert.ok(batch.started_at, "started_at marcado no mesmo commit");

    const role2 = await ctx.newRole();
    const rows = await withTenantRls(role2.client, ctx.tenantId, (tx) =>
      tx.legacyImportTenantLease.findMany(),
    );
    assert.equal(rows.length, 1, "exatamente uma lease por organização");
    const row = rows[0]!;
    assert.equal(row.tenant_id, ctx.tenantId);
    assert.equal(row.import_batch_id, batch.id);
    assert.equal(row.owner_token, lease.ownerToken);
    assert.equal(row.generation, 1n);
    assert.ok(row.acquired_at! <= row.heartbeat_at!, "adquirida antes do primeiro heartbeat");
    assert.ok(row.heartbeat_at! < row.expires_at!, "heartbeat antes do prazo");
  });

  // ── T-02 — outra carga é recusada até depois dos projetores ──

  test("B-GRV-IDEMP T-02: outra carga é recusada até depois dos projetores", async () => {
    const ctx = await prepare("t02");
    const { batch, lease } = await ctx.repo.createBatchAndAcquireLease(ctx.tenantId, batchInput());
    assert.equal(lease.generation, 1n);

    // Lote DIFERENTE: recusado enquanto a lease vigora.
    await assert.rejects(
      ctx.repo.createBatchAndAcquireLease(ctx.tenantId, {
        ...batchInput(),
        sourceSnapshot: "grv-snapshot-outro",
      }),
      LegacyImportInProgressError,
    );
    // MESMO lote: retomada também recusada (M-02 troca o `AND expires_at <= clock_timestamp()` por `OR true`).
    await assert.rejects(ctx.repo.acquireLeaseForBatch(ctx.tenantId, batch.id), LegacyImportInProgressError);

    const role2 = await ctx.newRole();
    const rows = await withTenantRls(role2.client, ctx.tenantId, (tx) =>
      tx.legacyImportTenantLease.findMany(),
    );
    assert.equal(rows.length, 1, "nenhuma recusa criou nem tomou a lease");
    assert.equal(rows[0]!.generation, 1n);
    assert.equal(rows[0]!.owner_token, lease.ownerToken);
  });

  // ── T-03 — lease expirada retoma mesmo lote e cerca dono antigo ──

  test("B-GRV-IDEMP T-03: lease expirada retoma mesmo lote e cerca dono antigo", async () => {
    const ctx = await prepare("t03");
    const { batch, lease: staleLease } = await ctx.repo.createBatchAndAcquireLease(
      ctx.tenantId,
      batchInput(),
    );
    assert.equal(staleLease.generation, 1n);

    await forceExpireLease(ctx.admin, ctx.tenantId);

    // B toma o MESMO lote (logger geracional: 1 → 2), como uma retomada real pós-queda.
    const roleB = await ctx.newRole();
    const repoB = new PrismaLegacyImportRepository(roleB.client);
    const taken = await repoB.acquireLeaseForBatch(ctx.tenantId, batch.id);
    assert.equal(taken.generation, 2n, "retomada do mesmo lote sobe a geração");

    // A, dono antigo, tenta o projetor M02 — a fachada cerca ANTES de qualquer escrita.
    // M-03 apaga exatamente este bloqueio `lockAndAssertLegacyImportLease`.
    await assert.rejects(
      ctx.repo.projectM02Inspections(ctx.tenantId, m02Input(ctx.tenantId, batch.id), staleLease),
      LegacyImportLeaseLostError,
    );

    const records = await ctx.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId } });
    const maps = await ctx.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } });
    assert.equal(records, 0, "nenhum acervo escrito pelo dono antigo");
    assert.equal(maps, 0, "nenhum mapa escrito pelo dono antigo");
  });

  // ── T-04 — done e failed liberam atomicamente só pelo dono ──

  test("B-GRV-IDEMP T-04: done e failed liberam atomicamente só pelo dono", async () => {
    const ctx = await prepare("t04");
    const { batch, lease } = await ctx.repo.createBatchAndAcquireLease(ctx.tenantId, batchInput());
    assert.equal(lease.generation, 1n);

    const roleB = await ctx.newRole();
    const repoB = new PrismaLegacyImportRepository(roleB.client);
    const wrongLease: LegacyImportLeaseIdentity = {
      batchId: batch.id,
      ownerToken: randomUUID(),
      generation: 1n,
    };

    // `done` de NÃO-dono: cerca rejeita e a transaction aborta (nada é liberado).
    await assert.rejects(
      repoB.finishBatchAndReleaseLease(ctx.tenantId, batch.id, doneInput(), wrongLease),
      LegacyImportLeaseLostError,
    );

    // `failed` de NÃO-dono: NÃO lança (recolhe a perda), mas TAMBÉM não libera —
    // M-04 remove `owner_token` do predicado do `releaseLeaseOnTx` e o dono verdadeiro perderia a lease.
    const failedBatch = await repoB.failBatchAndReleaseLease(ctx.tenantId, batch.id, wrongLease);
    assert.equal(failedBatch.state, "running", "não-dono não conseguiu falhar o lote");

    const rows = await withTenantRls(ctx.role.client, ctx.tenantId, (tx) =>
      tx.legacyImportTenantLease.findMany(),
    );
    assert.equal(rows.length, 1, "lease do dono verdadeiro continua viva");
    assert.equal(rows[0]!.owner_token, lease.ownerToken);
    assert.equal(rows[0]!.generation, 1n);

    const ownedBatch = await ctx.admin.legacyImportBatch.findFirstOrThrow({
      where: { tenant_id: ctx.tenantId, id: batch.id },
    });
    assert.equal(ownedBatch.state, "running", "lote continua running após tentativa alheia");
  });

  // ── T-05 — organizações avançam e RLS isola leases ──

  test("B-GRV-IDEMP T-05: organizações avançam e RLS isola leases", async () => {
    const a = await prepare("t05-a");
    const b = await prepare("t05-b");

    const acquiredA = await a.repo.createBatchAndAcquireLease(a.tenantId, batchInput());
    // M-05 troca o `${tenantId}::uuid` da aquisição por uma chave FIXA de A: o INSERT de B
    // escreveria a linha com tenant de A sob RLS de B (WITH CHECK) e a carga de B abortaria.
    const acquiredB = await b.repo.createBatchAndAcquireLease(b.tenantId, batchInput());
    assert.equal(acquiredA.lease.generation, 1n);
    assert.equal(acquiredB.lease.generation, 1n);
    assert.equal(acquiredA.batch.state, "running");
    assert.equal(acquiredB.batch.state, "running");

    // Supervisor (bypassa RLS) vê as DUAS leases, uma por organização (escopo às duas, porque
    // os arquivos -db rodam em paralelo e outras organizações podem ter leases próprias).
    const adminRows = await a.admin.legacyImportTenantLease.findMany({
      where: { tenant_id: { in: [a.tenantId, b.tenantId] } },
      orderBy: [{ tenant_id: "asc" }],
    });
    const adminTenantIds = adminRows.map((row) => row.tenant_id).sort();
    assert.deepEqual(adminTenantIds, [a.tenantId, b.tenantId].sort());
    assert.equal(adminRows.length, 2);

    // Cada contexto de organização enxerga SÓ a própria lease.
    const aRows = await withTenantRls(a.role.client, a.tenantId, (tx) =>
      tx.legacyImportTenantLease.findMany(),
    );
    assert.equal(aRows.length, 1);
    assert.equal(aRows[0]!.tenant_id, a.tenantId);

    const bRows = await withTenantRls(b.role.client, b.tenantId, (tx) =>
      tx.legacyImportTenantLease.findMany(),
    );
    assert.equal(bRows.length, 1);
    assert.equal(bRows[0]!.tenant_id, b.tenantId);

    // Sem GUC (FORCE RLS) o papel enxerga ZERO leases.
    const noGuc = await a.role.client.legacyImportTenantLease.findMany();
    assert.equal(noGuc.length, 0);
  });

  // ── T-06 — primeira prova stored vence replay concorrente ──

  test("B-GRV-IDEMP T-06: primeira prova stored vence replay concorrente", async () => {
    const ctx = await prepare("t06");
    const origin: HistoricalAttachmentOrigin = {
      tenantId: ctx.tenantId,
      sourceSystem: "legacy-synthetic",
      sourceTable: "vistoriacarro",
      sourceKey: "t06-1",
      sourceColumn: "vi_assinatura",
      pieceRole: "signature",
      variant: null,
    };
    const seed: HistoricalAttachmentSeed = {
      historicalRecordId: null,
      processId: null,
      stage: null,
      position: null,
      status: "pending_ingestion",
      kind: "legacy_base64",
      manifestRef: null,
      importBatchId: null,
      actorUserId: null,
      contentType: null,
    };

    const [first, second] = await Promise.all([
      withTenantRls(ctx.role.client, ctx.tenantId, (tx) =>
        lockHistoricalAttachmentByOrigin(tx, origin, seed),
      ),
      withTenantRls(ctx.role.client, ctx.tenantId, (tx) =>
        lockHistoricalAttachmentByOrigin(tx, origin, seed),
      ),
    ]);

    const outcomes = [first.outcome, second.outcome].sort();
    // M-06 remove o `ON CONFLICT ... DO NOTHING`: o replay lançaria 23505 em vez de convergir.
    assert.deepEqual(outcomes, ["created", "existing"]);
    assert.equal(first.id, second.id, "a prova converge para a MESMA linha travada");

    const rows = await ctx.admin.historicalAttachment.findMany({
      where: { tenant_id: ctx.tenantId },
    });
    assert.equal(rows.length, 1, "exatamente UMA linha por origem");
  });

  type TestContext = {
    readonly tenantId: string;
    readonly repo: PrismaLegacyImportRepository;
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    newRole(): Promise<EphemeralRole>;
  };

  async function bootstrap(): Promise<{
    readonly admin: PrismaClient;
    readonly role: EphemeralRole;
    readonly roles: EphemeralRole[];
    readonly newRole: () => Promise<EphemeralRole>;
    prepare(tag: string): Promise<TestContext>;
    tenantIds(): string[];
  }> {
    const admin = createPrismaClient(connectionString!);
    const roles: EphemeralRole[] = [];
    const role = await createEphemeralRole(admin, connectionString!);
    roles.push(role);
    const created: string[] = [];

    async function newRole(): Promise<EphemeralRole> {
      const createdRole = await createEphemeralRole(admin, connectionString!);
      roles.push(createdRole);
      return createdRole;
    }

    async function prepare(tag: string): Promise<TestContext> {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({
        data: { name: `GRV idempot ${tag} ${suffix}`, slug: `grv-${tag}-${suffix}` },
      });
      created.push(tenant.id);
      const repo = new PrismaLegacyImportRepository(role.client);
      return { tenantId: tenant.id, repo, admin, role, newRole };
    }

    return { admin, role, roles, prepare, newRole, tenantIds: (): string[] => [...created] };
  }
}