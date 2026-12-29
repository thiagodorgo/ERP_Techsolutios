// B-LEG-M02-15b-fix (PR-2) — Postgres 16, papel efêmero NOSUPERUSER NOBYPASSRLS: a 13ª rota de
// contadores por origem aplica o recorte de pátio e de organização no `where` (nunca depois), com RLS
// FORCE por tenant. T-R5-P1/P2/P3/P5. O portão de chaves/identidade (T-R5-P4) roda na memória.

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "legacy-synthetic";
const SOURCE_TABLE = "veiculos_fotos";
const COUNTER_COLUMN = "vef_nome_foto_adicional";

type CounterSeed = {
  readonly sourceKey: string;
  readonly declared: number;
  readonly found: number;
  readonly counterColumn?: string;
  readonly historicalRecordId?: string;
};

const queryFor = (sourceKey: string) =>
  ({ sourceSystem: SOURCE_SYSTEM, sourceTable: SOURCE_TABLE, sourceKey }) as const;

const actor = (tenantId: string, userId: string): AuthenticatedActor =>
  ({ tenantId, userId, roles: ["manager"], permissions: ["legacy_archive:read", "legacy_archive:read_yard"], explicitPermissions: false }) as const;

async function errorShape(run: () => Promise<unknown>): Promise<{ statusCode: number; code: string; reason: string }> {
  try {
    await run();
  } catch (error) {
    if (error && typeof error === "object" && "statusCode" in error && "code" in error && "reason" in error) {
      return {
        statusCode: (error as { statusCode: number }).statusCode,
        code: (error as { code: string }).code,
        reason: (error as { reason: string }).reason,
      };
    }
    throw error;
  }
  throw new Error("esperava erro, mas a chamada resolveu");
}

if (!connectionString) {
  test("B-LEG-M02-15b-fix · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.LOG_LEVEL = "silent";

  type World = {
    readonly tenantA: string;
    readonly tenantB: string;
    readonly yardA1: string;
    readonly yardA2: string;
    readonly branchA1: string;
    readonly userOrgA: string;
    readonly userOrgB: string;
    readonly userYardA1: string;
    readonly userBranchA1: string;
    readonly keyNobody: string;
    readonly keyA1: string;
    readonly keyA2: string;
    readonly linkedRecordId: string;
    readonly unlinkedRecordId: string;
    readonly linkedOrigin: string;
  };

  let admin: PrismaClient | undefined;
  let role: EphemeralRole | undefined;
  let worldPromise: Promise<World> | undefined;
  const world = (): Promise<World> => (worldPromise ??= build());

  after(async () => {
    if (!admin) return;
    const w = await worldPromise;
    for (const tenantId of [w.tenantA, w.tenantB]) {
      await admin.legacyM02MediaCounter.deleteMany({ where: { tenant_id: tenantId } });
      await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.user.deleteMany({ where: { tenant_id: tenantId } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
      await admin.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
      await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      await admin.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
      await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
      await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    }
    await role?.drop();
    await admin.$disconnect();
  });

  async function build(): Promise<World> {
    admin = createPrismaClient(connectionString!);
    role = await createEphemeralRole(admin, connectionString!);
    const [posture] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role.roleName}'`,
    );
    assert.equal(posture?.rolsuper, false, "papel de aplicação não pode ser superuser");
    assert.equal(posture?.rolbypassrls, false, "papel de aplicação não pode ter BYPASSRLS");

    const tag = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenantA = (await admin.tenant.create({ data: { name: `Contador A ${tag}`, slug: `cont-a-${tag}` } })).id;
    const tenantB = (await admin.tenant.create({ data: { name: `Contador B ${tag}`, slug: `cont-b-${tag}` } })).id;

    const seed = async (tenantId: string, label: string) => {
      const user = await withTenantRls(admin!, tenantId, (tx) =>
        tx.user.create({ data: { tenant_id: tenantId, name: `Ator ${label}`, email: `contadores-${label}-${tag}@example.test` } }),
      );
      const batch = await withTenantRls(admin!, tenantId, (tx) =>
        tx.legacyImportBatch.create({
          data: {
            tenant_id: tenantId,
            source_snapshot: `synthetic-snapshot-${label}-${tag}`,
            extractor_version: "extractor-v1",
            transformer_version: "transformer-v1",
            dictionary_version: "dictionary-v1",
            scope: "archive",
          },
        }),
      );
      return { user, batch };
    };

    const { user: userOrgA, batch: batchA } = await seed(tenantA, "org-a");
    const { user: userOrgB } = await seed(tenantB, "org-b");
    const { user: userYardA1 } = await seed(tenantA, "yard-a1");
    const { user: userBranchA1 } = await seed(tenantA, "branch-a1");

    const branchA1 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.branch.create({ data: { tenant_id: tenantA, name: "Filial A1 sintética", code: `FA1-${tag}` } }),
    ).then((row) => row.id);
    const yardA1 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.yard.create({ data: { tenant_id: tenantA, name: "Pátio A1 sintético", address: "Rua Sintética, 1", branch_id: branchA1 } }),
    ).then((row) => row.id);
    const branchA2 = await insertFilialSql(admin!, tenantA);
    const yardA2 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.yard.create({ data: { tenant_id: tenantA, name: "Pátio A2 sintético", address: "Rua Sintética, 2", branch_id: branchA2 } }),
    ).then((row) => row.id);

    const seedProcess = async (yardId: string | null, label: string): Promise<string> =>
      withTenantRls(admin!, tenantA, async (tx) => {
        const service = await tx.serviceCatalog.create({ data: { tenant_id: tenantA, name: `Diaria ${label} ${tag}` } });
        const profile = await tx.jurisdictionProfile.create({
          data: {
            tenant_id: tenantA,
            name: `Perfil ${label} ${tag}`,
            scope: "PUBLIC_AGREEMENT",
            daily_model: "ROLLING_24H",
            daily_cap: "SIX_MONTHS",
            daily_service_catalog_id: service.id,
          },
        });
        const process = await tx.impoundProcess.create({
          data: {
            tenant_id: tenantA,
            profile_id: profile.id,
            branch_id: yardId === yardA1 ? branchA1 : null,
            yard_id: yardId,
            origin_authority: "Autoridade sintética",
            vehicle_unidentified: true,
            unidentified_reason: "Em identificacao",
            status: "LOTTED",
            entered_at: new Date("2023-04-01T00:00:00.000Z"),
            custody_seq_head: 0,
            regime_scope: "PUBLIC_AGREEMENT",
            regime_owner_notif_days: 10,
            regime_notice_edict_day: 30,
            regime_auction_eligible_day: 60,
            regime_auction_edict_business_days: 15,
            regime_daily_model: "ROLLING_24H",
            regime_daily_cap: "SIX_MONTHS",
            regime_daily_service_catalog_id: service.id,
            regime_release_requirements: [],
          },
        });
        return process.id;
      });

    const processA1 = await seedProcess(yardA1, "a1");
    const processA2 = await seedProcess(yardA2, "a2");

    const seedCounter = async (seedEntry: CounterSeed, processId: string | null): Promise<void> => {
      await withTenantRls(admin!, tenantA, (tx) =>
        tx.legacyM02MediaCounter.create({
          data: {
            tenant_id: tenantA,
            source_system: SOURCE_SYSTEM,
            source_table: SOURCE_TABLE,
            source_key: seedEntry.sourceKey,
            counter_column: seedEntry.counterColumn ?? COUNTER_COLUMN,
            declared_count: seedEntry.declared,
            found_count: seedEntry.found,
            process_id: processId,
            historical_record_id: seedEntry.historicalRecordId ?? null,
            import_batch_id: batchA.id,
            created_by: null,
            updated_by: null,
          },
        }),
      );
    };

    const keyNobody = "key-nobody";
    const keyA1 = "key-a1";
    const keyA2 = "key-a2";
    await seedCounter({ sourceKey: keyNobody, declared: 3, found: 0 }, null);
    await seedCounter({ sourceKey: keyA1, declared: 5, found: 5 }, processA1);
    await seedCounter({ sourceKey: keyA2, declared: 7, found: 7 }, processA2);

    const createRecord = (sourceKey: string, inspectionId: number) => withTenantRls(admin!, tenantA, (tx) =>
      tx.historicalRecord.create({
        data: {
          tenant_id: tenantA, source_system: SOURCE_SYSTEM, source_table: "vistoriacarro", source_key: sourceKey,
          record_class: "historical", period_state: "closed", branch_id: branchA1,
          payload: { vi_id: inspectionId }, payload_schema_version: "vistoriacarro@1",
        },
      }),
    );
    const linkedOrigin = "vehicle-media-key";
    const linkedRecord = await createRecord("different-inspection-key", 1);
    const unlinkedRecord = await createRecord(linkedOrigin, 2);
    await seedCounter({ sourceKey: linkedOrigin, declared: 3, found: 0, historicalRecordId: linkedRecord.id }, null);
    await seedCounter({ sourceKey: linkedOrigin, counterColumn: "vef_nome_foto_saida", declared: 2, found: 0 }, processA2);

    const seedScope = async (tenantId: string, userId: string, scopeType: string, resource: { branch?: string; yard?: string }): Promise<void> => {
      await withTenantRls(admin!, tenantId, (tx) =>
        tx.userAccessScope.create({
          data: {
            tenant_id: tenantId,
            user_id: userId,
            scope_type: scopeType,
            branch_id: resource.branch ?? null,
            yard_id: resource.yard ?? null,
            created_by: userId,
            updated_by: userId,
          },
        }),
      );
    };

    await seedScope(tenantA, userOrgA.id, "ORGANIZATION", {});
    await seedScope(tenantB, userOrgB.id, "ORGANIZATION", {});
    await seedScope(tenantA, userYardA1.id, "YARD", { yard: yardA1 });
    await seedScope(tenantA, userBranchA1.id, "BRANCH", { branch: branchA1 });

    return {
      tenantA, tenantB, yardA1, yardA2, branchA1,
      userOrgA: userOrgA.id, userOrgB: userOrgB.id, userYardA1: userYardA1.id, userBranchA1: userBranchA1.id,
      keyNobody, keyA1, keyA2,
      linkedRecordId: linkedRecord.id, unlinkedRecordId: unlinkedRecord.id, linkedOrigin,
    };
  }

  async function service(): Promise<LegacyArchiveService> {
    const w = await world();
    void w;
    const runtime = role!.client;
    return new LegacyArchiveService(
      new PrismaLegacyArchiveReadRepository(runtime),
      async () => { throw new Error("approval não é usado na 13ª rota"); },
      undefined,
      undefined,
      new RlsUserAccessScopeRepository(runtime),
    );
  }

  test("B-LEG-M02-15b-fix T-R5-P1: organization reads the piece-free counter (3×0)", async () => {
    const w = await world();
    const data = await (await service()).mediaCounters(actor(w.tenantA, w.userOrgA), queryFor(w.keyNobody));
    assert.deepEqual(data, [{
      source_system: SOURCE_SYSTEM,
      source_table: SOURCE_TABLE,
      source_key: w.keyNobody,
      counter_column: COUNTER_COLUMN,
      declared: 3,
      found: 0,
      difference: 3,
    }]);
  });

  test("15c-b: detail and exact origin return the same scoped counts without origin fields", async () => {
    const w = await world();
    const svc = await service();
    const input = { screen: "yard", sourceTable: "vistoriacarro", includeMediaCounters: true } as const;
    for (const [userId, expectedCount] of [[w.userOrgA, 2], [w.userBranchA1, 1]] as const) {
      const reader = actor(w.tenantA, userId);
      const plain = await svc.get(reader, w.linkedRecordId, { ...input, includeMediaCounters: false });
      const exact = await svc.mediaCounters(reader, queryFor(w.linkedOrigin));
      assert.equal(exact.length, expectedCount);
      assert.deepEqual(exact.map(({ counter_column, declared, found }) => [counter_column, declared, found]), [
        [COUNTER_COLUMN, 3, 0],
        ...(expectedCount === 2 ? [["vef_nome_foto_saida", 2, 0]] : []),
      ]);
      assert.deepEqual(await svc.get(reader, w.linkedRecordId, input), {
        ...plain,
        media_counters: exact.map(({ counter_column, declared, found, difference }) => ({
          counter_column, declared, found, difference,
        })),
      });
      assert.equal(Object.hasOwn(await svc.get(reader, w.unlinkedRecordId, input), "media_counters"), false);
    }
  });

  test("B-LEG-M02-15b-fix T-R5-P2: yard and branch actors read the counter of their own process", async () => {
    const w = await world();
    const svc = await service();
    const yardRead = await svc.mediaCounters(actor(w.tenantA, w.userYardA1), queryFor(w.keyA1));
    assert.equal(yardRead.length, 1, "ator de pátio lê o próprio");
    assert.equal(yardRead[0]!.declared, 5);
    assert.equal(yardRead[0]!.found, 5);
    assert.equal(yardRead[0]!.difference, 0);

    const branchRead = await svc.mediaCounters(actor(w.tenantA, w.userBranchA1), queryFor(w.keyA1));
    assert.equal(branchRead.length, 1, "ator de filial lê o processo da própria filial");
    assert.equal(branchRead[0]!.source_key, w.keyA1);
  });

  test("B-LEG-M02-15b-fix T-R5-P3: yard actor gets 404 for another yard counter and for an ownerless counter", async () => {
    const w = await world();
    const svc = await service();
    const otherYard = await errorShape(() => svc.mediaCounters(actor(w.tenantA, w.userYardA1), queryFor(w.keyA2)));
    assert.deepEqual(otherYard, { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" });

    const ownerless = await errorShape(() => svc.mediaCounters(actor(w.tenantA, w.userYardA1), queryFor(w.keyNobody)));
    assert.deepEqual(ownerless, { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" });
  });

  test("B-LEG-M02-15b-fix T-R5-P5: other organization and random origin get the same 404", async () => {
    const w = await world();
    const svc = await service();
    const otherOrg = await errorShape(() => svc.mediaCounters(actor(w.tenantB, w.userOrgB), queryFor(w.keyNobody)));
    const randomOrigin = await errorShape(() => svc.mediaCounters(actor(w.tenantA, w.userOrgA), queryFor("key-inexistente")));
    assert.deepEqual(otherOrg, { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" });
    assert.deepEqual(randomOrigin, otherOrg, "corpos idênticos para organização alheia e origem aleatória");
  });
}