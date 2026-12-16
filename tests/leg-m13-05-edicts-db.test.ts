import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaNotificationEdictRepository } from "../src/modules/reports/notification-edict.repository.js";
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
};

async function seedVivo(db: any, seed: VivoSeed): Promise<{ processId: string; notificationId: string }> {
  const [proc] = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (
      tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
      status, entered_at, custody_seq_head, custody_hash_head,
      removal_document_number, owner_name, vehicle_plate, vehicle_chassis,
      vehicle_brand, vehicle_model, vehicle_color, financial_institution_id, service_order_id
    )
    VALUES (
      ${seed.tenantId}::uuid, ${seed.profileId}::uuid, 'Autoridade', false, NULL,
      'ACTIVE_CUSTODY', now(), 1, ${CUSTODY_HASH},
      ${seed.drv ?? null}, ${seed.ownerName ?? null}, ${seed.plate}, ${seed.chassis ?? null},
      ${seed.brand ?? null}, ${seed.model ?? null}, ${seed.color ?? null},
      ${seed.financialInstitutionId ?? null}::uuid, ${seed.serviceOrderId ?? null}::uuid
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

async function seedAuthorityUnit(db: any, tenantId: string, kind: string, name: string, parentId?: string | null): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id)
    VALUES (${tenantId}::uuid, ${kind}, ${name}, ${parentId ?? null}::uuid) RETURNING id::text
  `;
  return rows[0]!.id;
}

async function seedWorkOrder(db: any, tenantId: string, code: string, title: string, unitId: string): Promise<string> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
    VALUES (${tenantId}::uuid, ${code}, ${title}, ${unitId}::uuid) RETURNING id::text
  `;
  return rows[0]!.id;
}

if (!connectionString) {
  test("T-ED-db-01..03 · repositório Prisma do edital mensal exige DATABASE_URL e CREATE DATABASE", {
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
}
