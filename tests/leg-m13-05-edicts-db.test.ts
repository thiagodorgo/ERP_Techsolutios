import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import type { Prisma } from "@prisma/client";

import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaNoticeEdictRepository } from "../src/modules/impound/impound.notification-edict.repository.js";
import { DEFAULT_ROLES, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import { buildNoticeEdictPreview } from "../src/modules/impound/impound.notification-edict.service.js";
import { PrismaNotificationEdictRepository } from "../src/modules/reports/notification-edict.repository.js";
import { NotificationEdictService } from "../src/modules/reports/notification-edict.service.js";
import type { NotificationEdictQuery } from "../src/modules/reports/notification-edict.types.js";
import { NOTIFICATION_EDICT_KIND } from "../src/modules/reports/notification-edict.types.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import {
  createEphemeralRole,
  type EphemeralRole,
  withRoleCatalogLock,
} from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M13-05a — testes -db do edital mensal (leitura pura). Executam o repositório Prisma de
// PRODUÇÃO (`PrismaNotificationEdictRepository`) contra um Postgres PRÓPRIO (CREATE DATABASE +
// `prisma migrate deploy`, molde de `tests/impound-document-prisma-repository-db.test.ts` e
// `tests/san3-07-paridade-papel-sem-bypass-db.test.ts`), com um papel efêmero NOSUPERUSER/NOBYPASSRLS
// (o ÚNICO arranjo em que o RLS FORCE realmente filtra). Prende:
//   T-ED-db-01 — RLS isola três organizações (probe cru sem GUC enxerga 0; list(A) devolve só A);
//   T-ED-db-02 — vivo + histórico legítimo = 2; histórico promovido a processo vivo e record_class
//                fora das classes do edital ficam de fora (anti-duplicação);
//   T-ED-db-03 — unitIds restringe à subárvore autorizada, ignorando pátio/irmã, o braço histórico
//                não participa e a ordem estável é due_at DESC + id ASC (M-ED-04); total é pré-LIMIT.
// B-GRV-TESTES-914 (histórico pré-virada no escopo):
//   T-914-DB-01..03 — console: pátio pelo de-para único do `ve_patio`, fail-closed nas formas ruins e o
//                     promovido no pátio do processo vivo;
//   T-914-DB-04..06 — portal: o registro antigo entra só pela unidade (`ve_uop` → AuthorityUnit único) e o
//                     promovido pela unidade da OS do processo;
//   T-914-DB-07..09 — as três sondas da ERR-A: pátio compartilhado, unidade de outro órgão no mesmo pátio e
//                     pátio exclusivo sem unidade ficam fora (sem fonte de pátio de um órgão só; nunca default_yard_id).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const MONTH = "2026-11";
const FROM = new Date("2026-11-01T03:00:00.000Z");
const TO_EXCLUSIVE = new Date("2026-12-01T03:00:00.000Z");
const KIND = NOTIFICATION_EDICT_KIND;
const CUSTODY_HASH = "a".repeat(64);

function query(tenantId: string, extra: Partial<NotificationEdictQuery> = {}): NotificationEdictQuery {
  return { tenantId, month: MONTH, kind: KIND, from: FROM, toExclusive: TO_EXCLUSIVE, limit: 100, offset: 0, ...extra };
}

function slugUnique(label: string): string {
  return `leg-edict-${label}-${Date.now()}-${randomUUID().replaceAll("-", "").slice(0, 6)}`;
}

async function seedTenant(db: any, label: string): Promise<string> {
  const slug = slugUnique(label);
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO tenants (name, slug) VALUES (${slug}, ${slug}) RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedProfile(db: any, tenantId: string, name: string): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
    VALUES (${tenantId}::uuid, ${name}, 'PUBLIC_AGREEMENT') RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedFinancialInstitution(db: any, tenantId: string, name: string): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO financial_institutions (tenant_id, name) VALUES (${tenantId}::uuid, ${name}) RETURNING id::text
  `;
  return rows[0]!.id;
}

type VivoSeed = {
  readonly tenantId: string;
  readonly profileId: string;
  readonly plate: string;
  readonly drv?: string | null;
  readonly ownerName?: string | null;
  readonly chassis?: string | null;
  readonly brand?: string | null;
  readonly model?: string | null;
  readonly color?: string | null;
  readonly financialInstitutionId?: string | null;
  readonly serviceOrderId?: string | null;
  readonly dueAt: Date;
  readonly status?: string;
  readonly notificationId?: string;
  readonly yardId?: string | null;
  readonly branchId?: string | null;
};

async function seedVivo(db: any, seed: VivoSeed): Promise<{ processId: string; notificationId: string }> {
  const [proc] = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (
      tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
      status, entered_at, custody_seq_head, custody_hash_head,
      removal_document_number, owner_name, vehicle_plate, vehicle_chassis,
      vehicle_brand, vehicle_model, vehicle_color, financial_institution_id, service_order_id,
      yard_id, branch_id
    )
    VALUES (
      ${seed.tenantId}::uuid, ${seed.profileId}::uuid, 'Autoridade', false, NULL,
      'ACTIVE_CUSTODY', now(), 1, ${CUSTODY_HASH},
      ${seed.drv ?? null}, ${seed.ownerName ?? null}, ${seed.plate}, ${seed.chassis ?? null},
      ${seed.brand ?? null}, ${seed.model ?? null}, ${seed.color ?? null},
      ${seed.financialInstitutionId ?? null}::uuid, ${seed.serviceOrderId ?? null}::uuid,
      ${seed.yardId ?? null}::uuid, ${seed.branchId ?? null}::uuid
    )
    RETURNING id::text
  `;
  const notificationId = seed.notificationId ?? randomUUID();
  const [notification] = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, id)
    VALUES (${seed.tenantId}::uuid, ${proc.id}::uuid, ${KIND}, ${seed.status ?? "DUE"}, ${seed.dueAt.toISOString()}::timestamptz, ${notificationId}::uuid)
    RETURNING id::text
  `;
  return { processId: proc.id, notificationId: notification.id };
}

type HistoricoSeed = {
  readonly tenantId: string;
  readonly sourceKey: string;
  readonly recordClass: string;
  readonly businessDate: Date;
  readonly plate: string;
  readonly drv?: string | null;
  readonly branchId?: string | null;
  // B-GRV-TESTES-914: campos crus do payload antigo (`ve_patio`, `ve_uop`), inclusive número JSON.
  readonly extra?: Record<string, unknown>;
};

async function seedHistorico(db: any, seed: HistoricoSeed): Promise<string> {
  const payload = {
    ve_drv: seed.drv ?? null,
    ve_prop_nome: `PROPRIETARIO ${seed.sourceKey}`,
    ve_veic_placa: seed.plate,
    ve_veic_chassi: null,
    ve_veic_marca: "MARCA",
    ve_veic_modelo: "MODELO",
    ve_veic_cor: "COR",
    ve_apagado: "N",
    ...(seed.extra ?? {}),
  };
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO historical_records (
      tenant_id, source_system, source_table, source_key, record_class, period_state,
      branch_id, business_date, payload, payload_schema_version
    )
    VALUES (
      ${seed.tenantId}::uuid, 'legado', 'veiculos', ${seed.sourceKey}, ${seed.recordClass}, 'closed',
      ${seed.branchId ?? null}::uuid, ${seed.businessDate.toISOString()}::timestamptz,
      ${JSON.stringify(payload)}::jsonb, 'veiculos@1'
    )
    RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedPromotionLink(db: any, seed: { tenantId: string; historicalRecordId: string; targetProcessId: string }): Promise<void> {
  await db.$executeRaw`
    INSERT INTO historical_links (tenant_id, historical_record_id, target_entity_type, target_entity_id, relation, match_confidence)
    VALUES (
      ${seed.tenantId}::uuid, ${seed.historicalRecordId}::uuid,
      ${PROMOTION_TARGET_ENTITY_TYPE}, ${seed.targetProcessId}::uuid, ${PROMOTION_LINK_RELATION}, 'exact'
    )
  `;
}

async function seedAuthorityUnit(db: any, tenantId: string, kind: string, name: string, parentId?: string | null, defaultYardId?: string | null): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, default_yard_id)
    VALUES (${tenantId}::uuid, ${kind}, ${name}, ${parentId ?? null}::uuid, ${defaultYardId ?? null}::uuid) RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedWorkOrder(db: any, tenantId: string, code: string, title: string, unitId: string | null): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
    VALUES (${tenantId}::uuid, ${code}, ${title}, ${unitId}::uuid) RETURNING id::text
  `;
  return rows[0]!.id;
}

// B-GRV-TESTES-914 — semente do vínculo do registro antigo: filial, pátio, lote de carga e de-para
// (`legacy_record_maps`, origem `patio_legacy`, chave normalizada como o importador grava).
async function seedBranch(db: any, tenantId: string, name: string): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO branches (tenant_id, name, code) VALUES (${tenantId}::uuid, ${name}, ${slugUnique("br")}) RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedYard(db: any, tenantId: string, name: string, branchId: string | null): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO yards (tenant_id, name, address, branch_id) VALUES (${tenantId}::uuid, ${name}, 'Rua de teste', ${branchId}::uuid) RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedImportBatch(db: any, tenantId: string): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
    VALUES (${tenantId}::uuid, 'snap-t914', 'x1', 't1', 'd1', 'archive') RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedMap(
  db: any,
  seed: { tenantId: string; batchId: string; sourceTable: "patios" | "uop"; sourceKey: string; targetModel: string; targetId: string; sourceSystem?: string },
): Promise<void> {
  const normalized = /^\d+$/.test(seed.sourceKey.trim()) ? seed.sourceKey.trim().replace(/^0+(?=\d)/, "") : seed.sourceKey.trim().toUpperCase();
  await db.$executeRaw`
    INSERT INTO legacy_record_maps (tenant_id, source_system, source_table, source_key, source_key_normalized, target_model, target_id, relation_type, import_batch_id)
    VALUES (${seed.tenantId}::uuid, ${seed.sourceSystem ?? "patio_legacy"}, ${seed.sourceTable}, ${seed.sourceKey}, ${normalized},
            ${seed.targetModel}, ${seed.targetId}::uuid, '1:1', ${seed.batchId}::uuid)
  `;
}

const IN_MONTH = new Date("2026-11-12T12:00:00.000Z");

function plates(result: { rows: ReadonlyArray<{ plate: string | null }> }): string[] {
  return result.rows.map((row) => row.plate ?? "").sort();
}

if (!connectionString) {
  test("T-ED-db-01..03 e T-914-DB-01..09 · repositório Prisma do edital mensal exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar os testes -db do edital mensal (PrismaNotificationEdictRepository).",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let admin: any;
  let db: any;
  let databaseName: string | undefined;
  let drillUrl: string | undefined;
  let role: EphemeralRole | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_edict_prisma_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();

    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });

    db = createPrismaClient(drillUrl);
    // Arnês: o papel efêmero precisa dos grants NA base própria (o cliente admin dela é o que roda os
    // GRANTs), mas a trava de catálogo é tomada na base COMPARTILHADA (`admin`) — molde san3-07.
    await withRoleCatalogLock(admin, async () => {
      role = await createEphemeralRole(db, drillUrl!);
    });
  });

  after(async () => {
    if (role && admin) {
      await withRoleCatalogLock(admin, async () => {
        await role!.drop();
      });
    }
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("T-02b T-02c edital mensal usa vencimento e estados elegiveis", async () => {
    assert.ok(db && role);
    const tenant = await seedTenant(db, "m0507");
    const other = await seedTenant(db, "m0507-outro");
    const profile = await seedProfile(db, tenant, "Perfil mensal");
    const otherProfile = await seedProfile(db, other, "Perfil outro");
    const manausBranch = await seedBranch(db, tenant, "Filial Manaus");
    const manausYard = await seedYard(db, tenant, "Pátio Manaus", manausBranch);
    await db.$executeRaw`UPDATE yards SET timezone = 'America/Manaus' WHERE id = ${manausYard}::uuid`;
    const dueAt = new Date("2026-11-15T12:00:00.000Z");
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0001", dueAt });
    const issued = await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0002", dueAt });
    await db.$executeRaw`UPDATE process_notifications SET status = 'ISSUED', issued_at = '2026-12-02'::timestamptz, channel = 'EDICT' WHERE id = ${issued.notificationId}::uuid`;
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0003", dueAt, status: "WAIVED" });
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0004", dueAt, status: "FAILED" });
    const outside = await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0005", dueAt: new Date("2026-12-15T12:00:00.000Z") });
    await db.$executeRaw`UPDATE process_notifications SET status = 'ISSUED', issued_at = '2026-11-15'::timestamptz, channel = 'EDICT' WHERE id = ${outside.notificationId}::uuid`;
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0006", dueAt: new Date("2026-11-01T02:59:59Z") });
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0007", dueAt: new Date("2026-12-01T02:59:59Z") });
    await seedVivo(db, {
      tenantId: tenant, profileId: profile, plate: "AAA0008", yardId: manausYard,
      dueAt: new Date("2026-12-01T03:30:00Z"),
    });
    await seedVivo(db, { tenantId: other, profileId: otherProfile, plate: "AAA0001", drv: "DRV-OUTRO", dueAt });
    const repository = new PrismaNoticeEdictRepository(role!.client);
    const rows = await repository.list({ tenantId: tenant, month: "2026-11" });
    assert.deepEqual(rows.map((row) => row.plate), ["AAA0001", "AAA0002", "AAA0007", "AAA0008"]);
    const otherRows = await repository.list({ tenantId: other, month: "2026-11" });
    assert.deepEqual(otherRows.map((row) => row.occurrenceNumber), ["DRV-OUTRO"]);
  });

  test("T-ED-db-04 ERP aplica o mês semiaberto ao fuso de cada processo", async () => {
    assert.ok(db && role);
    const tenantId = await seedTenant(db, "ed-mes-local");
    const profileId = await seedProfile(db, tenantId, "Perfil edital");
    const branchId = await seedBranch(db, tenantId, "Filial edital");
    const yardId = await seedYard(db, tenantId, "Pátio Manaus", branchId);
    await db.$executeRaw`UPDATE yards SET timezone = 'America/Manaus' WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid`;

    const boundaries = [
      ["MAN0001", "2026-11-01T03:59:59.999Z", yardId],
      ["MAN0002", "2026-11-01T04:00:00.000Z", yardId],
      ["MAN0003", "2026-12-01T03:59:59.999Z", yardId],
      ["MAN0004", "2026-12-01T04:00:00.000Z", yardId],
      ["SPO0001", "2026-11-01T03:00:00.000Z", null],
      ["SPO0002", "2026-12-01T03:00:00.000Z", null],
    ] as const;
    for (const [plate, dueAt, processYardId] of boundaries) {
      await seedVivo(db, { tenantId, profileId, plate, dueAt: new Date(dueAt), yardId: processYardId });
    }

    const repository = new PrismaNotificationEdictRepository(role.client);
    const result = await repository.list(query(tenantId, { useProcessTimezone: true }));
    assert.equal(result.total, 3);
    assert.deepEqual(result.rows.map((row) => row.plate), ["MAN0003", "MAN0002", "SPO0001"]);
  });

  test("T-ED-G1-db ficha promovida não volta em novembro após o edital de outubro", async () => {
    assert.ok(db && role);
    const tenantId = await seedTenant(db, "ed-promocao-virada");
    const profileId = await seedProfile(db, tenantId, "Perfil edital");
    const branchId = await seedBranch(db, tenantId, "Filial edital");
    const yardId = await seedYard(db, tenantId, "Pátio Manaus", branchId);
    await db.$executeRaw`UPDATE yards SET timezone = 'America/Manaus'
      WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid`;
    const dueAt = new Date("2026-11-01T03:30:00Z");
    const { processId } = await seedVivo(db, { tenantId, profileId, yardId, plate: "MAN0005", dueAt });
    const historicalRecordId = await seedHistorico(db, {
      tenantId, sourceKey: "ed-virada", recordClass: "work", businessDate: dueAt, plate: "MAN0005",
    });
    await seedPromotionLink(db, { tenantId, historicalRecordId, targetProcessId: processId });

    const repository = new PrismaNotificationEdictRepository(role.client);
    const common = { allowedYardIds: [yardId], useProcessTimezone: true } as const;
    const october = await repository.list(query(tenantId, {
      ...common, month: "2026-10", from: new Date("2026-10-01T03:00:00Z"), toExclusive: FROM,
    }));
    assert.deepEqual(october.rows.map((row) => row.arm), ["vivo"]);
    assert.deepEqual((await repository.list(query(tenantId, common))).rows, []);
  });

  test("T-03 T-12c prévia usa o DRV e preserva linhas incompletas", async () => {
    assert.ok(db && role);
    const tenant = await seedTenant(db, "m0507-drv");
    const profileId = await seedProfile(db, tenant, "Perfil mensal");
    const dueAt = new Date("2026-11-15T12:00:00Z");
    const fields = { tenantId: tenant, profileId, dueAt, ownerName: "Proprietário", brand: "Marca", model: "Modelo", color: "Azul" };
    const complete = await seedVivo(db, { ...fields, plate: "AAA0001", drv: "DRV-100", chassis: "CHASSI-100" });
    await seedVivo(db, { ...fields, plate: "AAA0002", drv: "DRV-200" });
    await db.$executeRaw`UPDATE impound_processes SET incident_report_number = 'BO-700'
      WHERE id = ${complete.processId}::uuid`;
    await db.$executeRaw`INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at)
      VALUES (${tenant}::uuid, ${complete.processId}::uuid, 'OWNER_INITIAL', 'DUE', ${dueAt})`;

    const rows = await new PrismaNoticeEdictRepository(role.client).list({ tenantId: tenant, month: MONTH });
    const preview = buildNoticeEdictPreview(MONTH, rows);
    assert.equal(preview.totalRecords, 2);
    assert.equal(preview.incompleteRows, 1);
    assert.equal(preview.hasIncompleteRequiredFields, true);
    assert.deepEqual(preview.items.map(({ occurrenceNumber, missingFields }) => ({ occurrenceNumber, missingFields })), [
      { occurrenceNumber: "DRV-100", missingFields: [] },
      { occurrenceNumber: "DRV-200", missingFields: ["chassi"] },
    ]);
  });

  test("credor distingue financiamento ativo, encerrado e inexistente", async () => {
    assert.ok(db && role);
    const tenant = await seedTenant(db, "m0507-credor");
    const profile = await seedProfile(db, tenant, "Perfil credor");
    const institution = await seedFinancialInstitution(db, tenant, "Credor");
    const dueAt = new Date("2026-11-15T12:00:00Z");
    const missing = await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0011", dueAt });
    const named = await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0012", dueAt, financialInstitutionId: institution });
    const closed = await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0013", dueAt });
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0014", dueAt });
    for (const processId of [missing.processId, named.processId]) {
      await db.$executeRaw`INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from) VALUES (${tenant}::uuid, ${processId}::uuid, 'FINANCING', 'Financiamento', 'MANUAL', '2020-01-01'::timestamptz)`;
    }
    await db.$executeRaw`INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason) VALUES (${tenant}::uuid, ${closed.processId}::uuid, 'FINANCING', 'Financiamento', 'MANUAL', '2020-01-01'::timestamptz, '2021-01-01'::timestamptz, 'Encerrada')`;
    const rows = await new PrismaNoticeEdictRepository(role!.client).list({ tenantId: tenant, month: MONTH });
    const items = buildNoticeEdictPreview(MONTH, rows).items;
    assert.equal(items[0]!.creditor, null);
    assert.ok(items[0]!.missingFields.includes('creditor'));
    assert.equal(items[1]!.creditor, 'Credor');
    assert.equal(items[2]!.creditor, 'não se aplica');
    assert.equal(items[3]!.creditor, 'não se aplica');
    assert.ok(!items[2]!.missingFields.includes('creditor'));
    assert.ok(!items[3]!.missingFields.includes('creditor'));
  });

  test("T-06 T-08 T-09 edital mensal respeita pátio e unidade", async () => {
    assert.ok(db && role);
    const tenant = await seedTenant(db, "m0507-escopo");
    const profile = await seedProfile(db, tenant, "Perfil mensal");
    const branch = await seedBranch(db, tenant, "Filial do edital");
    const yardA = await seedYard(db, tenant, "Pátio A", branch);
    const yardB = await seedYard(db, tenant, "Pátio B", branch);
    const unitA = await seedAuthorityUnit(db, tenant, "ORGAO", "Unidade A");
    const unitB = await seedAuthorityUnit(db, tenant, "ORGAO", "Unidade B");
    const child = await seedAuthorityUnit(db, tenant, "UOP", "Unidade filha", unitA);
    const osA = await seedWorkOrder(db, tenant, "M0507-A", "OS A", unitA);
    const osB = await seedWorkOrder(db, tenant, "M0507-B", "OS B", unitB);
    const osChild = await seedWorkOrder(db, tenant, "M0507-C", "OS filha", child);
    const other = await seedTenant(db, "m0507-outra-unidade");
    const otherProfile = await seedProfile(db, other, "Perfil outro");
    const otherUnit = await seedAuthorityUnit(db, other, "ORGAO", "Outra organização");
    const otherOrder = await seedWorkOrder(db, other, "M0507-A", "Outra OS A", otherUnit);
    const dueAt = new Date("2026-11-15T12:00:00Z");
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "AAA0001", dueAt, yardId: yardA, serviceOrderId: osA });
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "BBB0002", dueAt, yardId: yardB, serviceOrderId: osB });
    await seedVivo(db, { tenantId: tenant, profileId: profile, plate: "CCC0003", dueAt, yardId: yardB, serviceOrderId: osChild });
    await seedVivo(db, { tenantId: other, profileId: otherProfile, plate: "DDD0004", dueAt, serviceOrderId: otherOrder });
    const repository = new PrismaNoticeEdictRepository(role.client);
    const units = new PrismaAuthorityUnitRepository(role.client);
    const yardRows = await repository.list({ tenantId: tenant, month: "2026-11", yardIds: [yardA], branchIds: [] });
    assert.deepEqual(yardRows.map((row) => row.plate), ["AAA0001"]);
    const unitIds = await units.descendantUnitIds(tenant, unitA);
    assert.deepEqual([...unitIds].sort(), [unitA, child].sort());
    const unitRows = await repository.list({ tenantId: tenant, month: "2026-11", unitIds });
    assert.deepEqual(unitRows.map((row) => row.plate), ["AAA0001", "CCC0003"]);
    assert.deepEqual(await repository.list({ tenantId: tenant, month: "2026-11", unitIds: [] }), []);
  });

  test("T-10 migração do edital concede apenas administrador e gestor e reverte o drill", async () => {
    assert.ok(db);
    const tenant = await seedTenant(db, "m0507-migration");
    const permission = "impound:notice_edict";
    const expectedRoles = ["manager", "tenant_admin"];
    assert.deepEqual(DEFAULT_ROLES.filter((key) => resolvePermissionsForRoles([key]).includes(permission)).sort(), expectedRoles);
    for (const key of [...expectedRoles, "operator", "auditor"]) {
      await db.role.create({ data: { tenant_id: tenant, key, name: key, scope: "tenant" } });
    }

    const sql = readFileSync(path.join(ROOT, "prisma/migrations/20261230140000_add_impound_notice_edict_permission/migration.sql"), "utf8");
    const statements = sql.split(";").map((statement) => statement.trim()).filter(Boolean);
    assert.equal(statements.shift(), "BEGIN");
    assert.equal(statements.pop(), "COMMIT");
    assert.equal(statements.length, 2);

    async function snapshot(client: Pick<Prisma.TransactionClient, "$queryRaw" | "permission">) {
      const grants = await client.$queryRaw<Array<{ key: string }>>`
        SELECT r.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
        JOIN permissions p ON p.id = rp.permission_id
        WHERE r.tenant_id = ${tenant}::uuid AND p.key = ${permission} ORDER BY r.key`;
      const permissions = await client.permission.findMany({ where: { key: permission }, select: { id: true } });
      return { roles: grants.map((row) => row.key), permissions };
    }

    const before = await snapshot(db);
    assert.deepEqual(before.roles, []);
    const rollback = new Error("Reverter o drill do edital");
    assert.equal(before.permissions.length, 1);
    await assert.rejects(db.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.permission.update({ where: { key: permission }, data: { key: 'impound:notice_edict_drill_saved' } });
      assert.deepEqual(await snapshot(tx), { roles: [], permissions: [] });
      await tx.$executeRawUnsafe(statements[0]!);
      const afterInsert = await snapshot(tx);
      assert.deepEqual(afterInsert.roles, []);
      assert.equal(afterInsert.permissions.length, 1);
      await tx.$executeRawUnsafe(statements[1]!);
      const applied = await snapshot(tx);
      assert.deepEqual(applied.roles, expectedRoles);
      assert.equal(applied.permissions.length, 1);
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      assert.deepEqual(await snapshot(tx), applied);
      throw rollback;
    }), (error) => error === rollback);
    assert.deepEqual(await snapshot(db), before);
  });

  test("T-ED-db-01 RLS isola três organizações (probe cru sem GUC enxerga 0; list(A) devolve só A)", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);

    const tenantA = await seedTenant(db, "a");
    const tenantB = await seedTenant(db, "b");
    const tenantC = await seedTenant(db, "c");

    const profileA = await seedProfile(db, tenantA, "Perfil A");
    const profileB = await seedProfile(db, tenantB, "Perfil B");
    const profileC = await seedProfile(db, tenantC, "Perfil C");

    const fiA = await seedFinancialInstitution(db, tenantA, `Fin. A ${randomUUID()}`);
    const dueAt = new Date("2026-11-15T12:00:00.000Z");

    await seedVivo(db, {
      tenantId: tenantA, profileId: profileA, plate: "AAA1A01", drv: "DRV-A-1",
      ownerName: "DONO A", financialInstitutionId: fiA, dueAt,
    });
    await seedVivo(db, { tenantId: tenantB, profileId: profileB, plate: "BBB2B02", drv: "DRV-B-1", dueAt });
    await seedVivo(db, { tenantId: tenantC, profileId: profileC, plate: "CCC3C03", drv: "DRV-C-1", dueAt });

    // A política é FORCE RLS e o papel NÃO tem BYPASSRLS: sem o GUC de inquilino, até o SELECT nu enxerga 0.
    const processes = await role!.client.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM impound_processes`;
    assert.equal(processes[0]!.n, 0, "papel sem BYPASSRLS e sem GUC não pode enxergar impound_processes (RLS FORCE)");
    const notifications = await role!.client.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM process_notifications`;
    assert.equal(notifications[0]!.n, 0, "papel sem BYPASSRLS e sem GUC não pode enxergar process_notifications (RLS FORCE)");

    const resultA = await repo.list(query(tenantA));
    assert.equal(resultA.total, 1, "lista da organização A tem exatamente a linha viva de A");
    assert.equal(resultA.rows.length, 1);
    assert.equal(resultA.rows[0]!.arm, "vivo");
    assert.equal(resultA.rows[0]!.plate, "AAA1A01");
    assert.ok(resultA.rows[0]!.creditorName!.startsWith("Fin. A "), "credor deriva do LEFT JOIN financial_institutions");

    const resultB = await repo.list(query(tenantB));
    assert.equal(resultB.total, 1, "lista da organização B tem exatamente a linha viva de B");
    assert.equal(resultB.rows[0]!.plate, "BBB2B02");

    const resultC = await repo.list(query(tenantC));
    assert.equal(resultC.total, 1, "lista da organização C tem exatamente a linha viva de C");
    assert.equal(resultC.rows[0]!.plate, "CCC3C03");
  });

  test("T-ED-db-02 vivo + histórico legítimo não duplicam com o promovido (anti-join promoted_to_work)", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);

    const tenantA = await seedTenant(db, "dedup");
    const tenantB = await seedTenant(db, "dedup-out");
    const profileA = await seedProfile(db, tenantA, "Perfil dedup");
    const profileB = await seedProfile(db, tenantB, "Perfil dedup-out");

    // Vivo legítimo.
    const vivo = await seedVivo(db, {
      tenantId: tenantA, profileId: profileA, plate: "QWE1Q11", drv: "DRV-VIVO",
      dueAt: new Date("2026-11-10T12:00:00.000Z"),
    });

    // Histórico legítimo (record_class 'work', dentro do mês, org-wide sem branch).
    const h1 = await seedHistorico(db, {
      tenantId: tenantA, sourceKey: "h1", recordClass: "work",
      businessDate: new Date("2026-11-09T12:00:00.000Z"), plate: "HIS1H11", drv: "DRV-H1",
    });

    // Histórico promovido ao processo vivo P1: tem de sair pelo anti-join.
    const h2 = await seedHistorico(db, {
      tenantId: tenantA, sourceKey: "h2", recordClass: "work",
      businessDate: new Date("2026-11-08T12:00:00.000Z"), plate: "HIS2H22", drv: "DRV-H2",
    });
    await seedPromotionLink(db, { tenantId: tenantA, historicalRecordId: h2, targetProcessId: vivo.processId });

    // Histórico com record_class fora das classes do edital: sai pelo recorte de classes.
    await seedHistorico(db, {
      tenantId: tenantA, sourceKey: "h3", recordClass: "test",
      businessDate: new Date("2026-11-07T12:00:00.000Z"), plate: "HIS3H33",
    });

    // Fora do escopo: outra organização com vivo + histórico legítimo.
    await seedVivo(db, {
      tenantId: tenantB, profileId: profileB, plate: "OUT4O44", drv: "DRV-OUT",
      dueAt: new Date("2026-11-16T12:00:00.000Z"),
    });
    await seedHistorico(db, {
      tenantId: tenantB, sourceKey: "h4", recordClass: "work",
      businessDate: new Date("2026-11-17T12:00:00.000Z"), plate: "HIS4H44",
    });

    const result = await repo.list(query(tenantA));
    assert.equal(result.total, 2, "exatamente duas linhas legítimas: a viva e a histórica não-promovida");
    assert.deepEqual(
      result.rows.map((r) => r.plate),
      ["QWE1Q11", "HIS1H11"],
      "vivo primeiro (ordem do braço), histórico legítimo depois; promovido/fora-da-classe/outra-org ficam de fora",
    );
    assert.equal(result.rows[0]!.arm, "vivo");
    assert.equal(result.rows[1]!.arm, "historico");
    assert.equal(result.rows[1]!.processId, null);
  });

  test("T-ED-db-03 unitIds restringe à subárvore autorizada e a ordem estável é due_at DESC + id ASC (total pré-LIMIT)", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);

    const tenantT = await seedTenant(db, "units");
    const profile = await seedProfile(db, tenantT, "Perfil units");

    const unitX = await seedAuthorityUnit(db, tenantT, "ORGAO", "unidade X");
    const unitY = await seedAuthorityUnit(db, tenantT, "DELEGACIA", "unidade Y", unitX);
    const unitZ = await seedAuthorityUnit(db, tenantT, "DELEGACIA", "unidade Z", unitX);

    const woX1 = await seedWorkOrder(db, tenantT, slugUnique("wox1"), "OS X1", unitX);
    const woX2 = await seedWorkOrder(db, tenantT, slugUnique("wox2"), "OS X2", unitX);
    const woY = await seedWorkOrder(db, tenantT, slugUnique("woy"), "OS Y", unitY);
    const woZ = await seedWorkOrder(db, tenantT, slugUnique("woz"), "OS Z", unitZ);

    const sameDueAt = new Date("2026-11-20T12:00:00.000Z");
    // Dois processos vivos sob a MESMA unidade X com o MESMO due_at: (tenant_id, service_order_id) é
    // único (um serviço → um processo), então cada um usa a SUA ordem de serviço; o `pn.id ASC` desempata.
    const vivas: Array<{ plate: string; notificationId: string }> = [];
    // Insere o empate FORA da ordem do id esperado: sem `pn.id ASC`, a ordem física a2→a1 faria
    // M-ED-04 sobreviver. A consulta precisa devolver a1→a2 independentemente da inserção.
    const plan: Array<{ plate: string; serviceOrderId: string; dueAt: Date; notificationId?: string }> = [
      { plate: "XB", serviceOrderId: woX2, dueAt: sameDueAt, notificationId: "00000000-0000-4000-8000-0000000000a2" },
      { plate: "XA", serviceOrderId: woX1, dueAt: sameDueAt, notificationId: "00000000-0000-4000-8000-0000000000a1" },
      { plate: "YA", serviceOrderId: woY, dueAt: new Date("2026-11-25T12:00:00.000Z") },
    ];
    for (const v of plan) {
      const seeded = await seedVivo(db, {
        tenantId: tenantT, profileId: profile, plate: v.plate,
        serviceOrderId: v.serviceOrderId, dueAt: v.dueAt,
        notificationId: v.notificationId,
      });
      vivas.push({ plate: v.plate, notificationId: seeded.notificationId });
    }
    // Irmã Z: mesma subárvore, mas fora do escopo autorizado.
    await seedVivo(db, {
      tenantId: tenantT, profileId: profile, plate: "ZA", serviceOrderId: woZ,
      dueAt: new Date("2026-11-18T12:00:00.000Z"),
    });

    // Histórico dentro do mês: sob unitIds o braço histórico NÃO participa (fail-closed documentado).
    await seedHistorico(db, {
      tenantId: tenantT, sourceKey: "hz", recordClass: "work",
      businessDate: new Date("2026-11-15T12:00:00.000Z"), plate: "HZA",
    });

    // Empate de due_at em X: a ordem estável desempata por id ASC (âncora da M-ED-04).
    const byIdAsc = vivas.filter((v) => v.plate.startsWith("X")).sort((a, b) => a.notificationId.localeCompare(b.notificationId));
    const expectedPlates = ["YA", ...byIdAsc.map((v) => v.plate)];

    const result = await repo.list(query(tenantT, { unitIds: [unitX, unitY], limit: 1, offset: 0 }));
    assert.equal(result.total, 3, "total é a contagem do conjunto FUNDIDO antes do LIMIT (repo não pagina)");
    assert.equal(result.rows.length, 3);
    assert.deepEqual(
      result.rows.map((r) => r.plate),
      expectedPlates,
      "due_at DESC e, no empate, id ASC; sem irmã Z e sem braço histórico",
    );
    assert.ok(result.rows.every((r) => r.arm === "vivo"), "sob unitIds só o braço vivo contribui");

    // Vetor vazio = conjunto vazio (fail-closed), nunca "organização inteira".
    const empty = await repo.list(query(tenantT, { unitIds: [] }));
    assert.equal(empty.total, 0, "unitIds vazio é conjunto vazio");
  });

  // ── B-GRV-TESTES-914 — histórico pré-virada no escopo de pátio (console) e de unidade (portal) ──────────────
  // Organização A: filial F com pátios A1 e A2; de-para `patios/7`→A1, `patios/8`→A2, `patios/9`→A1 e A2
  // (ambíguo). Organização B: `patios/7`→B1 e `patios/12`→B1 (a chave 12 não existe em A).
  type ConsoleWorld = { tenantA: string; tenantB: string; branchF: string; yardA1: string; yardA2: string; profileA: string };

  async function consoleWorld(label: string): Promise<ConsoleWorld> {
    const tenantA = await seedTenant(db, `${label}-a`);
    const tenantB = await seedTenant(db, `${label}-b`);
    const branchF = await seedBranch(db, tenantA, "Filial F");
    const yardA1 = await seedYard(db, tenantA, "Pátio A1", branchF);
    const yardA2 = await seedYard(db, tenantA, "Pátio A2", branchF);
    const branchB = await seedBranch(db, tenantB, "Filial B");
    const yardB1 = await seedYard(db, tenantB, "Pátio B1", branchB);
    const batchA = await seedImportBatch(db, tenantA);
    const batchB = await seedImportBatch(db, tenantB);
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "patios", sourceKey: "7", targetModel: "Yard", targetId: yardA1 });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "patios", sourceKey: "8", targetModel: "Yard", targetId: yardA2 });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "patios", sourceKey: "9", targetModel: "Yard", targetId: yardA1 });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "patios", sourceKey: "9", targetModel: "Yard", targetId: yardA2 });
    await seedMap(db, { tenantId: tenantB, batchId: batchB, sourceTable: "patios", sourceKey: "7", targetModel: "Yard", targetId: yardB1 });
    await seedMap(db, { tenantId: tenantB, batchId: batchB, sourceTable: "patios", sourceKey: "12", targetModel: "Yard", targetId: yardB1 });
    const profileA = await seedProfile(db, tenantA, `Perfil ${label}`);
    return { tenantA, tenantB, branchF, yardA1, yardA2, profileA };
  }

  async function oldVehicle(tenantId: string, plate: string, extra: Record<string, unknown>, branchId: string | null = null): Promise<string> {
    return seedHistorico(db, { tenantId, sourceKey: `${plate}-${randomUUID().slice(0, 6)}`, recordClass: "historical", businessDate: IN_MONTH, plate, branchId, extra });
  }

  test("T-914-DB-01 pátio só vê registro antigo com de-para único para o próprio pátio", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await consoleWorld("t914-01");
    await oldVehicle(w.tenantA, "P7A1", { ve_patio: "7" });
    await oldVehicle(w.tenantA, "P07A1", { ve_patio: "07" });
    await oldVehicle(w.tenantA, "P8A2", { ve_patio: "8" });
    await oldVehicle(w.tenantB, "P7B1", { ve_patio: "7" });

    const a1 = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA1] }));
    assert.deepEqual(plates(a1), ["P07A1", "P7A1"], "A1 vê só os antigos cujo ve_patio tem de-para único para A1");
    assert.ok(a1.rows.every((row) => row.arm === "historico" && row.processId === null));

    const a2 = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA2] }));
    assert.deepEqual(plates(a2), ["P8A2"], "A2, na mesma filial, não vê os de A1");

    const none = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [] }));
    assert.equal(none.total, 0, "escopo presente e vazio continua vazio");
  });

  test("T-914-DB-02 vínculo ausente, zero, não numérico, ambíguo ou de outra organização fica fora", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await consoleWorld("t914-02");
    await oldVehicle(w.tenantA, "OK-STR", { ve_patio: "7" });
    await oldVehicle(w.tenantA, "OK-SPACE", { ve_patio: " 7 " });
    await oldVehicle(w.tenantA, "OK-NUM", { ve_patio: 7 });
    const outside = ["NO-KEY", "ZERO", "ZEROS", "ALPHA", "DECIMAL", "AMBIG", "OTHER-ORG", "NULL", "EMPTY", "NEG"];
    await oldVehicle(w.tenantA, "NO-KEY", {});
    await oldVehicle(w.tenantA, "ZERO", { ve_patio: "0" });
    await oldVehicle(w.tenantA, "ZEROS", { ve_patio: "000" });
    await oldVehicle(w.tenantA, "ALPHA", { ve_patio: "x7" });
    await oldVehicle(w.tenantA, "DECIMAL", { ve_patio: 7.5 });
    await oldVehicle(w.tenantA, "AMBIG", { ve_patio: "9" });
    await oldVehicle(w.tenantA, "OTHER-ORG", { ve_patio: "12" });
    await oldVehicle(w.tenantA, "NULL", { ve_patio: null });
    await oldVehicle(w.tenantA, "EMPTY", { ve_patio: "" });
    await oldVehicle(w.tenantA, "NEG", { ve_patio: "-7" });

    const a1 = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA1] }));
    assert.deepEqual(plates(a1), ["OK-NUM", "OK-SPACE", "OK-STR"], "só a chave numérica com destino único em A1 entra");
    const a2 = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA2] }));
    assert.deepEqual(plates(a2), [], "a chave ambígua 9 não entra em A2");
    const both = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA1, w.yardA2] }));
    assert.deepEqual(plates(both), ["OK-NUM", "OK-SPACE", "OK-STR"], "nem com os dois pátios a ambígua entra");

    const wide = await repo.list(query(w.tenantA));
    assert.deepEqual(plates(wide), [...outside, "OK-NUM", "OK-SPACE", "OK-STR"].sort(), "na organização inteira todos aparecem, como antes");
  });

  test("T-914-DB-03 promovido segue o pátio do processo vivo", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await consoleWorld("t914-03");
    // O velho diz A1 (chave 7); o processo vivo foi para A2 e tem edital no mês.
    const promovidoComEdital = await oldVehicle(w.tenantA, "PROMO-A2", { ve_patio: "7" });
    const vivoA2 = await seedVivo(db, { tenantId: w.tenantA, profileId: w.profileA, plate: "VIVO-A2", dueAt: IN_MONTH, yardId: w.yardA2 });
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: promovidoComEdital, targetProcessId: vivoA2.processId });
    // O velho diz A1; o processo vivo está em A2 e não tem edital no mês.
    const promovidoSemEdital = await seedHistorico(db, { tenantId: w.tenantA, sourceKey: "promo-sem", recordClass: "work", businessDate: IN_MONTH, plate: "PROMO-SEM", extra: { ve_patio: "7" } });
    const [semEdital] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, status, entered_at, custody_seq_head, custody_hash_head, vehicle_plate, yard_id)
      VALUES (${w.tenantA}::uuid, ${w.profileA}::uuid, 'Autoridade', false, 'ACTIVE_CUSTODY', now(), 1, ${CUSTODY_HASH}, 'SEM-EDITAL', ${w.yardA2}::uuid)
      RETURNING id::text
    `;
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: promovidoSemEdital, targetProcessId: semEdital.id });
    // Dois elos de promoção = sem escopo (fail-closed).
    const doisElos = await oldVehicle(w.tenantA, "PROMO-2X", { ve_patio: "7" });
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: doisElos, targetProcessId: vivoA2.processId });
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: doisElos, targetProcessId: semEdital.id });
    // Elo para processo que não existe = sem escopo.
    const eloMorto = await oldVehicle(w.tenantA, "PROMO-MORTO", { ve_patio: "7" });
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: eloMorto, targetProcessId: randomUUID() });
    // Controle: não promovido com a chave 7 continua em A1.
    await oldVehicle(w.tenantA, "NAO-PROMO", { ve_patio: "7" });

    const a1 = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA1] }));
    assert.deepEqual(plates(a1), ["NAO-PROMO"], "A1 não vê o promovido cujo processo está em A2");

    const a2 = await repo.list(query(w.tenantA, { allowedBranchIds: [], allowedYardIds: [w.yardA2] }));
    assert.deepEqual(plates(a2), ["PROMO-SEM", "VIVO-A2"], "A2 vê o vivo uma vez só e o promovido sem edital pelo pátio do processo");
    assert.equal(a2.rows.filter((row) => row.plate === "VIVO-A2").length, 1);

    const filial = await repo.list(query(w.tenantA, { allowedBranchIds: [w.branchF], allowedYardIds: [] }));
    assert.ok(filial.rows.some((row) => row.plate === "PROMO-SEM"), "a filial do processo vivo (pelo pátio) também vê o promovido");
    assert.ok(!filial.rows.some((row) => row.plate === "PROMO-A2"), "o promovido com edital não aparece em dobro");
  });

  // Portal (F2, D-DONO-1812-EDITAL-HISTORICO-2 com as erratas da crítica): a UNIDADE manda (ve_uop → AuthorityUnit);
  // sem unidade, o registro antigo fica FORA (não há fonte de pátio servido por um só órgão; nunca default_yard_id).
  type PortalWorld = { tenantA: string; u1: string; u2: string; u3: string; yardShared: string; yardExclusive: string; profileA: string; batchA: string };

  async function portalWorld(label: string): Promise<PortalWorld> {
    const tenantA = await seedTenant(db, `${label}-a`);
    const tenantB = await seedTenant(db, `${label}-b`);
    const branch = await seedBranch(db, tenantA, "Filial P");
    const yardShared = await seedYard(db, tenantA, "Pátio compartilhado", branch);
    const yardExclusive = await seedYard(db, tenantA, "Pátio exclusivo", branch);
    // U1 (órgão) > U2; U3 é outro órgão. U2 tem o pátio exclusivo como padrão (preferência, nunca escopo).
    const u1 = await seedAuthorityUnit(db, tenantA, "ORGAO", "Órgão 1");
    const u2 = await seedAuthorityUnit(db, tenantA, "UOP", "UOP 2", u1, yardExclusive);
    const u3 = await seedAuthorityUnit(db, tenantA, "ORGAO", "Órgão 3", null, yardShared);
    const uB = await seedAuthorityUnit(db, tenantB, "ORGAO", "Órgão B");
    const batchA = await seedImportBatch(db, tenantA);
    const batchB = await seedImportBatch(db, tenantB);
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "uop", sourceKey: "5", targetModel: "AuthorityUnit", targetId: u2 });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "uop", sourceKey: "6", targetModel: "AuthorityUnit", targetId: u3 });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "uop", sourceKey: "4", targetModel: "AuthorityUnit", targetId: u2 });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "uop", sourceKey: "4", targetModel: "AuthorityUnit", targetId: u3 });
    await seedMap(db, { tenantId: tenantB, batchId: batchB, sourceTable: "uop", sourceKey: "15", targetModel: "AuthorityUnit", targetId: uB });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "patios", sourceKey: "30", targetModel: "Yard", targetId: yardShared });
    await seedMap(db, { tenantId: tenantA, batchId: batchA, sourceTable: "patios", sourceKey: "31", targetModel: "Yard", targetId: yardExclusive });
    const profileA = await seedProfile(db, tenantA, `Perfil ${label}`);
    return { tenantA, u1, u2, u3, yardShared, yardExclusive, profileA, batchA };
  }

  test("T-914-DB-04 portal só traz antigo pela unidade; vetor vazio segue vazio", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await portalWorld("t914-04");
    await oldVehicle(w.tenantA, "U-COM", { ve_uop: "5", ve_patio: "31" });
    await oldVehicle(w.tenantA, "U-SEM", { ve_patio: "31" });

    const sub = await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2] }));
    assert.deepEqual(plates(sub), ["U-COM"], "só o antigo com unidade da subárvore entra");
    const empty = await repo.list(query(w.tenantA, { unitIds: [] }));
    assert.equal(empty.total, 0, "unitIds vazio é conjunto vazio");
    const issued = await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2], status: "ISSUED" }));
    assert.equal(issued.total, 0, "o histórico é sempre DUE: ISSUED não traz antigo");
  });

  test("T-914-DB-05 portal vê antigo da UOP da subárvore e só ele", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await portalWorld("t914-05");
    await oldVehicle(w.tenantA, "UOP5", { ve_uop: "5" });
    await oldVehicle(w.tenantA, "UOP05", { ve_uop: "05" });
    await oldVehicle(w.tenantA, "UOP5-NUM", { ve_uop: 5 });
    await oldVehicle(w.tenantA, "UOP6", { ve_uop: "6" });
    await oldVehicle(w.tenantA, "UOP4-AMBIG", { ve_uop: "4" });
    await oldVehicle(w.tenantA, "UOP0", { ve_uop: "0" });
    await oldVehicle(w.tenantA, "UOP-X", { ve_uop: "x5" });
    await oldVehicle(w.tenantA, "UOP-SEM-MAPA", { ve_uop: "77" });
    await oldVehicle(w.tenantA, "UOP-OUTRA-ORG", { ve_uop: "15" });
    await oldVehicle(w.tenantA, "UOP-NENHUMA", {});

    const sub = await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2] }));
    assert.deepEqual(plates(sub), ["UOP05", "UOP5", "UOP5-NUM"], "subárvore de U1 vê só a UOP 5 (U2)");
    const only2 = await repo.list(query(w.tenantA, { unitIds: [w.u2] }));
    assert.deepEqual(plates(only2), ["UOP05", "UOP5", "UOP5-NUM"]);
    const root = await repo.list(query(w.tenantA, { unitIds: [w.u1] }));
    assert.deepEqual(plates(root), [], "a raiz sem a filha na lista não vê o antigo da filha");
    const other = await repo.list(query(w.tenantA, { unitIds: [w.u3] }));
    assert.deepEqual(plates(other), ["UOP6"], "o outro órgão vê só a própria UOP; a ambígua fica fora");
  });

  test("T-914-DB-06 portal usa a unidade da OS do promovido", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await portalWorld("t914-06");
    // O velho diz UOP 5 (U2); a OS do processo vivo é de U3 e não há edital no mês.
    const promovido = await oldVehicle(w.tenantA, "PROMO-U3", { ve_uop: "5" });
    const woU3 = await seedWorkOrder(db, w.tenantA, slugUnique("wo-u3"), "OS U3", w.u3);
    const [proc] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, status, entered_at, custody_seq_head, custody_hash_head, vehicle_plate, service_order_id)
      VALUES (${w.tenantA}::uuid, ${w.profileA}::uuid, 'Autoridade', false, 'ACTIVE_CUSTODY', now(), 1, ${CUSTODY_HASH}, 'SEM-EDITAL-U3', ${woU3}::uuid)
      RETURNING id::text
    `;
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: promovido, targetProcessId: proc.id });
    // O velho diz UOP 5; a OS do processo não tem unidade → fora.
    const semUnidade = await oldVehicle(w.tenantA, "PROMO-OS-SEM-UNIDADE", { ve_uop: "5" });
    const woNone = await seedWorkOrder(db, w.tenantA, slugUnique("wo-none"), "OS sem unidade", null);
    const [procNone] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, status, entered_at, custody_seq_head, custody_hash_head, vehicle_plate, service_order_id)
      VALUES (${w.tenantA}::uuid, ${w.profileA}::uuid, 'Autoridade', false, 'ACTIVE_CUSTODY', now(), 1, ${CUSTODY_HASH}, 'SEM-UNIDADE', ${woNone}::uuid)
      RETURNING id::text
    `;
    await seedPromotionLink(db, { tenantId: w.tenantA, historicalRecordId: semUnidade, targetProcessId: procNone.id });
    await oldVehicle(w.tenantA, "NAO-PROMO-U2", { ve_uop: "5" });

    const u2 = await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2] }));
    assert.deepEqual(plates(u2), ["NAO-PROMO-U2"], "U2 não vê o promovido cuja OS é de U3, nem o da OS sem unidade");
    const u3 = await repo.list(query(w.tenantA, { unitIds: [w.u3] }));
    assert.deepEqual(plates(u3), ["PROMO-U3"], "U3 vê o promovido pela unidade da OS do processo");
  });

  // ERR-A da crítica crit-t914-qc3-1345: as três sondas do pátio. Cada uma traz um controle positivo (UOP 5 → U2)
  // para o teste ser vermelho na base, onde o portal não tinha histórico nenhum.
  test("T-914-DB-07 pátio compartilhado por dois órgãos não leva o antigo sem unidade a nenhum deles", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await portalWorld("t914-07");
    await oldVehicle(w.tenantA, "CTRL-U2", { ve_uop: "5", ve_patio: "30" });
    await oldVehicle(w.tenantA, "CTRL-U3", { ve_uop: "6", ve_patio: "30" });
    await oldVehicle(w.tenantA, "SEM-UNIDADE-COMP", { ve_patio: "30" });

    assert.deepEqual(plates(await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2] }))), ["CTRL-U2"]);
    assert.deepEqual(plates(await repo.list(query(w.tenantA, { unitIds: [w.u3] }))), ["CTRL-U3"]);
  });

  test("T-914-DB-08 antigo com unidade de outro órgão no mesmo pátio fica fora", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await portalWorld("t914-08");
    await oldVehicle(w.tenantA, "CTRL-U2", { ve_uop: "5", ve_patio: "31" });
    await oldVehicle(w.tenantA, "U3-NO-PATIO-DE-U2", { ve_uop: "6", ve_patio: "31" });

    assert.deepEqual(plates(await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2] }))), ["CTRL-U2"], "a unidade manda, o pátio não");
  });

  test("T-914-DB-09 antigo sem unidade em pátio exclusivo fica fora (sem fonte de pátio de um órgão só)", async () => {
    assert.ok(db && role, "depende do setup");
    const repo = new PrismaNotificationEdictRepository(role!.client);
    const w = await portalWorld("t914-09");
    await oldVehicle(w.tenantA, "CTRL-U2", { ve_uop: "5" });
    // O pátio 31 é o default_yard_id de U2 e só U2 tem antigo nele: mesmo assim fica fora.
    await oldVehicle(w.tenantA, "SEM-UNIDADE-EXCL", { ve_patio: "31" });
    await oldVehicle(w.tenantA, "UOP-ZERO-EXCL", { ve_uop: "0", ve_patio: "31" });

    assert.deepEqual(plates(await repo.list(query(w.tenantA, { unitIds: [w.u1, w.u2] }))), ["CTRL-U2"]);
    assert.deepEqual(plates(await repo.list(query(w.tenantA, { unitIds: [w.u2] }))), ["CTRL-U2"]);
  });

  test("G2: lista e impresso admitem histórico sem unidade somente pelo vínculo a órgão único", async () => {
    assert.ok(db && role, "depende do setup");
    const w = await portalWorld("t914-g2");
    await db.$executeRaw`
      INSERT INTO authority_unit_yards (tenant_id, unit_id, yard_id)
      VALUES
        (${w.tenantA}::uuid, ${w.u2}::uuid, ${w.yardExclusive}::uuid),
        (${w.tenantA}::uuid, ${w.u2}::uuid, ${w.yardShared}::uuid),
        (${w.tenantA}::uuid, ${w.u3}::uuid, ${w.yardShared}::uuid)
    `;
    await oldVehicle(w.tenantA, "G2-EXCLUSIVO", { ve_patio: "31" });
    await oldVehicle(w.tenantA, "G2-COMPARTILHADO", { ve_patio: "30" });
    await oldVehicle(w.tenantA, "G2-OUTRO-ORGAO", { ve_uop: "6", ve_patio: "31" });
    await oldVehicle(w.tenantA, "G2-UNIDADE-SEM-MAPA", { ve_uop: "77", ve_patio: "31" });

    const service = new NotificationEdictService(new PrismaNotificationEdictRepository(role!.client));
    const input = query(w.tenantA, { unitIds: [w.u1, w.u2], status: "DUE" });
    const result = await service.listFromQuery(input);
    const document = await service.documentFromQuery(input);
    assert.deepEqual(result.items.map(({ plate }) => plate), ["G2-EXCLUSIVO"]);
    assert.equal(document.rowCount, 1);
    const html = document.body.toString("utf8");
    assert.match(html, /<td>G2-EXCLUSIVO<\/td>/);
    assert.doesNotMatch(html, /G2-(?:COMPARTILHADO|OUTRO-ORGAO|UNIDADE-SEM-MAPA)/);
  });
}
