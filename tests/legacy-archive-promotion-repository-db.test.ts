// B-LEG-M14-03P — prova de execução da regra de uso único/conflito/idempotência no repositório Prisma REAL
// (`PrismaLegacyArchivePromotionRepository.executePromotion`). O achado A3-01 da conferência conf-pr720-a3-74
// mediu que todos os testes de promoção usavam `FakeLegacyArchivePromotionRepository` e que a mutação MU2
// (conflito → reuso silencioso) sobrevivia com 22/22 verdes. Esta suíte executa o repositório de produção
// contra um Postgres real, com papel NOSUPERUSER NOBYPASSRLS (arnês `createEphemeralRole`) e RLS forçado,
// e prende: (RD1) 1ª promoção cria o vínculo; (RD2) a mesma aprovação é idempotente; (RD3) outra promoção
// do mesmo registro com destino diferente é conflito e nada grava; (RD4) organização B não vê nem reusa o
// vínculo de A; (RD5) duas promoções concorrentes do mesmo registro — só uma vence.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  legacyArchivePromotionLockKey,
  PrismaLegacyArchivePromotionRepository,
  type PromotionExecutionInput,
} from "../src/modules/legacy-archive/legacy-archive-promotion.repository.js";
import {
  LegacyArchivePromotionConflictError,
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectAllFulfilled,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL;

type Harness = {
  readonly admin: PrismaClient;
  readonly roleA: EphemeralRole;
  readonly roleB: EphemeralRole;
  readonly tenantIds: string[];
};

if (!connectionString) {
  test("B-LEG-M14-03P · repositório Prisma da promoção exige DATABASE_URL e banco migrado", {
    skip: "Defina DATABASE_URL para exercitar o repositório real da promoção (executePromotion).",
  });
} else {
  const applicationName = buildApplicationName("legacy-archive-promotion-repository");
  const taggedConnection = withApplicationName(connectionString, applicationName);

  let harnessPromise: Promise<Harness> | undefined;
  const getHarness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      if (h.tenantIds.length > 0) {
        await h.admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
          await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM historical_links WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM historical_records WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, h.tenantIds);
        });
      }
    } finally {
      await h.roleB.drop();
      await h.roleA.drop();
      await h.admin.$disconnect();
    }
  });

  test("pátio de promoção existe somente na organização correta", async () => {
    const h = await getHarness();
    const a = await seedOrg(h, "yard-a");
    const b = await seedOrg(h, "yard-b");
    const yard = await h.admin.yard.create({ data: { tenant_id: b.tenantId, branch_id: await insertFilialSql(h.admin, b.tenantId), name: "Pátio sintético", address: "Endereço sintético" } });
    const repo = new PrismaLegacyArchivePromotionRepository(h.admin);
    assert.equal(await repo.yardExists(a.tenantId, randomUUID()), false);
    assert.equal(await repo.yardExists(a.tenantId, yard.id), false);
    assert.equal(await repo.yardExists(b.tenantId, yard.id), true);
  });

  test("B-LEG-M14-03P RD1: a 1ª promoção cria o vínculo histórico → processo", async () => {
    const h = await getHarness();
    const org = await seedOrg(h, "a");
    const repo = new PrismaLegacyArchivePromotionRepository(h.roleA.client);
    const approvalId = randomUUID();

    const result = await repo.executePromotion(
      org.tenantId,
      promotionInput({ tenantId: org.tenantId, userId: org.userId, recordId: org.recordId, profileId: org.profileId, approvalId }),
    );

    assert.equal(result.reused, false);
    assert.match(result.processId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    const links = await h.admin.historicalLink.findMany({ where: { tenant_id: org.tenantId } });
    assert.equal(links.length, 1);
    assert.equal(links[0]!.historical_record_id, org.recordId);
    assert.equal(links[0]!.target_entity_id, result.processId);
    assert.equal(links[0]!.target_entity_type, PROMOTION_TARGET_ENTITY_TYPE);
    assert.equal(links[0]!.relation, PROMOTION_LINK_RELATION);

    const process = await h.admin.impoundProcess.findUnique({ where: { id: result.processId } });
    assert.ok(process, "o processo novo existe no domínio vivo");
    assert.equal(process!.tenant_id, org.tenantId);
    assert.equal(process!.status, "IN_REMOVAL");

    const audits = await h.admin.auditLog.findMany({
      where: { tenant_id: org.tenantId, action: "legacy_archive.promotion.completed" },
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.entity_id, approvalId, "a auditoria guarda o id da aprovação");
  });

  test("B-LEG-M14-03P RD2: repetir a MESMA aprovação é idempotente (mesmo processo, sem segundo efeito)", async () => {
    const h = await getHarness();
    const org = await seedOrg(h, "b");
    const repo = new PrismaLegacyArchivePromotionRepository(h.roleA.client);
    const approvalId = randomUUID();
    const input = promotionInput({ tenantId: org.tenantId, userId: org.userId, recordId: org.recordId, profileId: org.profileId, approvalId });

    const first = await repo.executePromotion(org.tenantId, input);
    const before = await counts(h, org.tenantId);

    const second = await repo.executePromotion(org.tenantId, input);

    assert.deepEqual(second, { processId: first.processId, reused: true });
    assert.deepEqual(await counts(h, org.tenantId), before, "nenhum segundo efeito (processo/vínculo/auditoria)");
    assert.deepEqual(before, { processes: 1, links: 1, audits: 1 });
  });

  test("B-LEG-M14-03P RD3: outra promoção do mesmo registro com destino diferente é conflito e nada é gravado", async () => {
    const h = await getHarness();
    const org = await seedOrg(h, "c");
    const repo = new PrismaLegacyArchivePromotionRepository(h.roleA.client);
    const firstApproval = randomUUID();

    await repo.executePromotion(
      org.tenantId,
      promotionInput({ tenantId: org.tenantId, userId: org.userId, recordId: org.recordId, profileId: org.profileId, approvalId: firstApproval }),
    );
    const before = await counts(h, org.tenantId);
    const otherProfile = await addProfile(h, org.tenantId, "c");
    const otherApproval = randomUUID();

    await assert.rejects(
      repo.executePromotion(
        org.tenantId,
        promotionInput({
          tenantId: org.tenantId,
          userId: org.userId,
          recordId: org.recordId,
          profileId: otherProfile,
          approvalId: otherApproval,
          originAuthority: "Outra autoridade sintética",
        }),
      ),
      (error: unknown) => error instanceof LegacyArchivePromotionConflictError,
      "a segunda promoção do mesmo registro histórico é conflito, nunca cópia silenciosa",
    );

    assert.deepEqual(await counts(h, org.tenantId), before, "nada é gravado no caminho de conflito");
  });

  test("B-LEG-M14-03P RD4: organização B não vê nem reusa o vínculo de A", async () => {
    const h = await getHarness();
    const a = await seedOrg(h, "a2");
    const b = await seedOrg(h, "b2");
    const repo = new PrismaLegacyArchivePromotionRepository(h.roleA.client);
    const approvalA = randomUUID();

    const first = await repo.executePromotion(
      a.tenantId,
      promotionInput({ tenantId: a.tenantId, userId: a.userId, recordId: a.recordId, profileId: a.profileId, approvalId: approvalA }),
    );

    // Papel SEM BYPASSRLS: sem contexto não vê linha nenhuma; com contexto de B não vê o vínculo de A.
    assert.equal(await h.roleA.client.historicalLink.count(), 0, "sem contexto RLS o papel não vê vínculo");
    assert.equal(await withTenantRls(h.roleA.client, a.tenantId, (tx) => tx.historicalLink.count()), 1);
    assert.equal(await withTenantRls(h.roleA.client, b.tenantId, (tx) => tx.historicalLink.count()), 0, "B não vê o vínculo de A");

    const approvalB = randomUUID();
    const second = await repo.executePromotion(
      b.tenantId,
      promotionInput({ tenantId: b.tenantId, userId: b.userId, recordId: b.recordId, profileId: b.profileId, approvalId: approvalB }),
    );

    assert.equal(second.reused, false, "B cria o próprio processo em vez de reusar o de A");
    assert.notEqual(second.processId, first.processId, "o processo de B é distinto do de A");

    const linksB = await h.admin.historicalLink.findMany({ where: { tenant_id: b.tenantId } });
    assert.equal(linksB.length, 1);
    assert.equal(linksB[0]!.target_entity_id, second.processId);
    assert.equal(await h.admin.historicalLink.count({ where: { tenant_id: a.tenantId } }), 1);
  });

  test("B-LEG-M14-03P RD5: duas promoções concorrentes do mesmo registro — só uma vence", async () => {
    const h = await getHarness();
    const org = await seedOrg(h, "c2");
    const profileB = await addProfile(h, org.tenantId, "c2");
    const repoA = new PrismaLegacyArchivePromotionRepository(h.roleA.client);
    const repoB = new PrismaLegacyArchivePromotionRepository(h.roleB.client);

    await assertApplicationNamePropagated(h.roleA.client, applicationName);

    const lockKey = legacyArchivePromotionLockKey(org.tenantId, org.recordId);
    let releaseHolder: (() => void) | undefined;
    const holderMayCommit = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let signalHeld!: () => void;
    const holding = new Promise<void>((resolve) => {
      signalHeld = resolve;
    });

    // Segura a trava nomeada do par (organização, registro) em uma transação independente: os dois
    // executores enfileiram e a barreira é satisfeita por pg_stat_activity/pg_locks, nunca por sleep.
    const holder = captureSettled(
      h.admin.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
          signalHeld();
          await holderMayCommit;
        },
        { timeout: 30000, maxWait: 10000 },
      ),
    );
    await holding;

    const first = captureSettled(
      repoA.executePromotion(
        org.tenantId,
        promotionInput({ tenantId: org.tenantId, userId: org.userId, recordId: org.recordId, profileId: org.profileId, approvalId: randomUUID() }),
      ),
    );
    const second = captureSettled(
      repoB.executePromotion(
        org.tenantId,
        promotionInput({
          tenantId: org.tenantId,
          userId: org.userId,
          recordId: org.recordId,
          profileId: profileB,
          approvalId: randomUUID(),
          originAuthority: "Outra autoridade sintética",
        }),
      ),
    );

    try {
      await waitForOwnBlockedStatement(h.roleA.client, {
        applicationName,
        fragment: "pg_advisory_xact_lock",
        label: "os dois executores enfileirados na trava nomeada do registro",
        timeoutMs: 15000,
      });
    } finally {
      releaseHolder?.();
    }
    expectAllFulfilled([await holder], "holder da trava");

    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);
    const winners = [firstOutcome, secondOutcome].filter((outcome) => outcome.status === "fulfilled");
    const losers = [firstOutcome, secondOutcome].filter((outcome) => outcome.status === "rejected");
    assert.equal(winners.length, 1, "exatamente uma promoção concorrente vence");
    assert.equal(losers.length, 1, "e exatamente uma perde");
    assert.ok(losers[0]!.reason instanceof LegacyArchivePromotionConflictError, "a perdedora é conflito de uso único");

    assert.deepEqual(await counts(h, org.tenantId), { processes: 1, links: 1, audits: 1 });
  });

  async function bootstrap(): Promise<Harness> {
    const admin = createPrismaClient(connectionString);
    const doublePool = (url: string): PrismaClient => createPrismaClient(url, { max: 5 });
    const roleA = await createEphemeralRole(admin, taggedConnection, doublePool);
    const roleB = await createEphemeralRole(admin, taggedConnection, doublePool);
    return { admin, roleA, roleB, tenantIds: [] };
  }

  async function seedOrg(h: Harness, tag: string) {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await h.admin.tenant.create({
      data: { name: `Promoção ${tag}-${suffix}`, slug: `leg-promo-${tag}-${suffix}` },
    });
    h.tenantIds.push(tenant.id);
    const user = await h.admin.user.create({
      data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `promo-${tag}-${suffix}@example.test`, status: "active" },
    });
    const profile = await h.admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: `Perfil ${tag}-${suffix}`, scope: "PUBLIC_AGREEMENT" },
    });
    const id = randomUUID();
    await h.admin.historicalRecord.create({
      data: {
        id,
        tenant_id: tenant.id,
        source_system: "patio_legacy",
        source_table: "veiculos",
        source_key: `veic-${tag}-${suffix}`,
        record_class: "historical",
        period_state: "closed",
        payload: {},
        payload_schema_version: "veiculos@1",
      },
    });
    return { tenantId: tenant.id, userId: user.id, profileId: profile.id, recordId: id };
  }

  async function addProfile(h: Harness, tenantId: string, tag: string): Promise<string> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const profile = await h.admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: `Perfil alt ${tag}-${suffix}`, scope: "PUBLIC_AGREEMENT" },
    });
    return profile.id;
  }

  function promotionInput(params: {
    readonly tenantId: string;
    readonly userId: string;
    readonly recordId: string;
    readonly profileId: string;
    readonly approvalId: string;
    readonly originAuthority?: string;
  }): PromotionExecutionInput {
    return {
      approvalId: params.approvalId,
      actorUserId: params.userId,
      historicalRecordId: params.recordId,
      importBatchId: null,
      effectiveFrom: new Date("2026-12-04T12:00:00.000Z"),
      processInput: {
        tenantId: params.tenantId,
        vehiclePlate: "ABC1D23",
        vehicleUnidentified: false,
        profileId: params.profileId,
        originAuthority: params.originAuthority ?? "Autoridade sintética",
        createdBy: params.userId,
        updatedBy: params.userId,
        openingEvent: {
          type: "STATUS_CHANGE",
          payload: { from: null, to: "IN_REMOVAL", reason: "legacy_promotion" },
          occurredAt: new Date("2026-12-04T12:00:00.000Z"),
          actorId: params.userId,
        },
      },
      metadata: {
        historical_record_id: params.recordId,
        source_table: "veiculos",
        approval_id: params.approvalId,
      },
    };
  }

  async function counts(h: Harness, tenantId: string) {
    const [processes, links, audits] = await Promise.all([
      h.admin.impoundProcess.count({ where: { tenant_id: tenantId } }),
      h.admin.historicalLink.count({ where: { tenant_id: tenantId } }),
      h.admin.auditLog.count({ where: { tenant_id: tenantId, action: "legacy_archive.promotion.completed" } }),
    ]);
    return { processes, links, audits };
  }
}