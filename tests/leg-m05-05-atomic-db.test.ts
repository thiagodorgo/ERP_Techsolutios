import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { legacyM05TaxReader } from "../src/modules/legacy-import/legacy-import-m05-tax-reader.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M05-05 F2a — T-08: acervo, mapa, pendência e DRAFT decidem e gravam numa transação só. Recarga é idempotente
// (uma DRAFT por versão de perfil, acervo e pendências iguais); erro depois do acervo e antes da DRAFT devolve o banco
// ao retrato de antes, sem DRAFT órfã. Papel NOSUPERUSER NOBYPASSRLS; relógio fixo.
const NOW = new Date("2026-12-18T15:00:00.000Z");
const clock = () => NOW;

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M05-05 -db exige DATABASE_URL em Postgres próprio ou no CI");

let admin: PrismaClient;
let role: EphemeralRole;

before(async () => {
  admin = createPrismaClient(connectionString);
  role = await createEphemeralRole(admin, connectionString);
  const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName,
  );
  assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
});

after(async () => {
  await role?.drop();
  await admin?.$disconnect();
});

async function organization() {
  const suffix = randomUUID().slice(0, 8);
  const group = randomUUID();
  const source = randomUUID();
  const tenant = randomUUID();
  const user = randomUUID();
  const yards = [randomUUID(), randomUUID()];
  await admin.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo m0505 atômico ${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6)",
    source, "Fonte m0505 atômico", `m0505af-${suffix}`, tenant, "Organização m0505 atômico", `m0505a-${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Usuária atômica',$3)", user, tenant, `m0505a-${suffix}@example.test`);
  await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenant, user);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenant, userId: user, actorUserId: user, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await admin.$executeRawUnsafe("INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$3::uuid,'2026-01-01'),($2::uuid,$3::uuid,'2026-01-01')", source, tenant, group);
  await admin.$executeRawUnsafe("INSERT INTO economic_group_fiscal_sources (group_id,source_tenant_id) VALUES ($1::uuid,$2::uuid)", group, source);
  const approver = randomUUID();
  await admin.$executeRawUnsafe(
    `INSERT INTO fiscal_tax_rules (tenant_id,economic_group_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,status,effective_from,approved_by,approved_at,created_by)
     VALUES ($1::uuid,$2::uuid,NULL,'GROUP','MUNICIPAL','ISS',5,'1','ACTIVE','2026-01-01',$3::uuid,now(),$3::uuid),
            ($1::uuid,$2::uuid,NULL,'GROUP','STATE','ICMS',12,'1','ACTIVE','2026-01-01',$3::uuid,now(),$3::uuid)`,
    source, group, approver,
  );
  const batch = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'finance') RETURNING id`, tenant,
  ))[0]!.id;
  const sourceSystem = `m05-atomic-${suffix}`;
  const payouts = new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), clock, {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  const actor = { tenantId: tenant, userId: user };
  const profiles: string[] = [];
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant);
  for (const [index, yard] of yards.entries()) {
    await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$4::uuid,$3,'Endereço sintético')", yard, tenant, `Pátio atômico ${index + 1}`, branchId);
    await admin.legacyRecordMap.create({ data: {
      tenant_id: tenant, source_system: sourceSystem, source_table: "patios", source_key: String(index + 1), source_key_normalized: String(index + 1),
      target_model: "Yard", target_id: yard, relation_type: "1:1", import_batch_id: batch,
    } });
    const recipient = await payouts.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yard, displayName: `Recebedor atômico ${index + 1}`, paymentAccountRef: "conta-sintetica" });
    await payouts.confirmRecipientAccount(actor, recipient.id, "conta-opaca");
    profiles.push((await payouts.publishYardPayoutProfile(actor, {
      yardId: yard, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.id, percentage: "100" }],
    })).id);
  }
  return { tenant, user, yards, batch, sourceSystem, profiles, branchId };
}

type Org = Awaited<ReturnType<typeof organization>>;

function input(org: Org, actorUserId: string | undefined): M05ArchiveInput {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  const empty = { ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])), pa_empresa: "empresa" };
  return {
    sourceSystem: org.sourceSystem, importBatchId: org.batch, actorUserId, sourceOrganizationMap: { empresa: org.branchId },
    inventory: LEGACY_M05_TABLES.flatMap((source) => {
      const s = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
      return [...s.payloadFields, ...s.redactedFields].map((column) => ({ itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "" }));
    }),
    rows: {
      patios: [
        { ...empty, pa_id: "1", pa_perc: "75,25" },
        { ...empty, pa_id: "2", pa_perc: "40" },
        // Pátio sem mapa operacional: só acervo + M05_E04/M05_E07, para a recarga ter pendência a não duplicar.
        { ...empty, pa_id: "9", pa_perc: "0" },
      ],
    },
  };
}

async function snapshot(org: Org) {
  const digest = async (sql: string) => (await admin.$queryRawUnsafe<Array<{ d: string; n: bigint }>>(sql, org.tenant))[0]!;
  return {
    records: await digest("SELECT md5(coalesce(string_agg(source_table||':'||source_key||':'||integrity_sha256, '|' ORDER BY source_table, source_key), '')) AS d, count(*) AS n FROM historical_records WHERE tenant_id=$1::uuid"),
    maps: await digest("SELECT md5(coalesce(string_agg(source_table||':'||source_key||':'||target_model||':'||target_id, '|' ORDER BY source_table, source_key, target_model, target_id), '')) AS d, count(*) AS n FROM legacy_record_maps WHERE tenant_id=$1::uuid"),
    issues: await digest("SELECT md5(coalesce(string_agg(source_table||':'||source_key_ref||':'||issue_code||':'||state, '|' ORDER BY source_table, source_key_ref, issue_code), '')) AS d, count(*) AS n FROM legacy_import_issues WHERE tenant_id=$1::uuid"),
    rules: await digest("SELECT md5(coalesce(string_agg(id::text||':'||status||':'||coalesce(profile_id::text,''), '|' ORDER BY id), '')) AS d, count(*) AS n FROM payout_rules WHERE tenant_id=$1::uuid"),
    batch: await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: org.batch }, select: { rows_read: true, rows_written: true, rows_held: true } }),
  };
}

const importer = () => new PrismaLegacyImportRepository(role.client as PrismaClient, clock, legacyM05TaxReader);

test("T-08 -db: recarga é idempotente — uma DRAFT por pátio/perfil, acervo, mapas e pendências iguais", async () => {
  const org = await organization();
  await importer().projectM05Archive(org.tenant, input(org, org.user));
  const first = await snapshot(org);
  assert.equal(Number(first.rules.n), 2, "uma DRAFT por pátio com perfil");
  const drafts = await admin.payoutRule.findMany({ where: { tenant_id: org.tenant }, orderBy: { yard_id: "asc" } });
  assert.deepEqual(new Set(drafts.map((row) => `${row.yard_id}:${row.profile_id}:${row.status}`)),
    new Set(org.yards.map((yard, index) => `${yard}:${org.profiles[index]}:DRAFT`)));
  assert.equal(Number(first.records.n), 3);
  assert.ok(Number(first.issues.n) >= 2, "o pátio sem mapa deixou pendência");
  await importer().projectM05Archive(org.tenant, input(org, org.user));
  assert.deepEqual(await snapshot(org), first, "recarga: retrato idêntico");
});

test("T-08 -db: erro depois do acervo e antes da DRAFT devolve o banco ao retrato de antes", async () => {
  const org = await organization();
  const before = await snapshot(org);
  // Sem ator, o acervo e as pendências já foram escritos no tx quando a primeira DRAFT exige quem a criou.
  await assert.rejects(importer().projectM05Archive(org.tenant, input(org, undefined)), /m05_payout_draft_requires_actor/);
  assert.deepEqual(await snapshot(org), before, "nenhum acervo, mapa, pendência ou DRAFT órfã");
  // A mesma carga com ator, depois da falha, segue normal.
  await importer().projectM05Archive(org.tenant, input(org, org.user));
  assert.equal(Number((await snapshot(org)).rules.n), 2);
});
