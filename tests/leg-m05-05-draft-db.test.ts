import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { legacyM05TaxReader } from "../src/modules/legacy-import/legacy-import-m05-tax-reader.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { PayoutError } from "../src/modules/payouts/payout.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M05-05 F2a — T-03, T-11, T-20, T-21 (e) e T-23 no Postgres, sob papel NOSUPERUSER NOBYPASSRLS.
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

const organizationScope = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };
const payouts = () => new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), clock, organizationScope);
const importer = () => new PrismaLegacyImportRepository(role.client as PrismaClient, clock, legacyM05TaxReader);

// Organização com grupo (o ICMS é regra de grupo: `fiscal_tax_rules_owner_chk`), um pátio mapeado do legado,
// ISS 5 no pátio e ICMS 12 herdado da fonte do grupo.
async function organization(label: string, options: { readonly profile: "platform" | "card" | "none"; readonly confirmed?: boolean }) {
  const suffix = randomUUID().slice(0, 8);
  const group = randomUUID();
  const source = randomUUID();
  const tenant = randomUUID();
  const user = randomUUID();
  const yard = randomUUID();
  await admin.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo m0505 ${label} ${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6)",
    source, `Fonte m0505 ${label}`, `m0505f-${label}-${suffix}`, tenant, `Organização m0505 ${label}`, `m0505-${label}-${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4)", user, tenant, `Usuária ${label}`, `m0505-${label}-${suffix}@example.test`);
  await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenant, user);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenant, userId: user, actorUserId: user, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await admin.$executeRawUnsafe("INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$3::uuid,'2026-01-01'),($2::uuid,$3::uuid,'2026-01-01')", source, tenant, group);
  await admin.$executeRawUnsafe("INSERT INTO economic_group_fiscal_sources (group_id,source_tenant_id) VALUES ($1::uuid,$2::uuid)", group, source);
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant);
  await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$4::uuid,$3,'Endereço sintético')", yard, tenant, `Pátio ${label}`, branchId);
  const approver = randomUUID();
  await admin.$executeRawUnsafe(
    `INSERT INTO fiscal_tax_rules (tenant_id,economic_group_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,status,effective_from,approved_by,approved_at,created_by)
     VALUES ($1::uuid,NULL,$2::uuid,'YARD','MUNICIPAL','ISS',5,'1','ACTIVE','2026-01-01',$5::uuid,now(),$5::uuid),
            ($3::uuid,$4::uuid,NULL,'GROUP','STATE','ICMS',12,'1','ACTIVE','2026-01-01',$5::uuid,now(),$5::uuid)`,
    tenant, yard, source, group, approver,
  );
  const batch = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'finance') RETURNING id`, tenant,
  ))[0]!.id;
  const sourceSystem = `m05-draft-${label}-${suffix}`;
  for (const key of ["1", "3"]) {
    await admin.legacyRecordMap.create({ data: {
      tenant_id: tenant, source_system: sourceSystem, source_table: "patios", source_key: key, source_key_normalized: key,
      target_model: "Yard", target_id: yard, relation_type: "1:1", import_batch_id: batch,
    } });
  }
  const actor = { tenantId: tenant, userId: user };
  const recipient = await payouts().createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yard, displayName: `Recebedor ${label}`, paymentAccountRef: `conta-opaca-${label}` });
  if (options.confirmed) await payouts().confirmRecipientAccount(actor, recipient.id);
  const profile = options.profile === "none"
    ? null
    : options.profile === "platform" && !options.confirmed
    ? await new RlsPrismaPayoutRepository(role.client as PrismaClient).publishYardPayoutProfile({
        tenantId: tenant, yardId: yard, actorId: user, occurredAt: new Date(), receiptMode: "PLATFORM_ACCOUNT",
        shares: [{ recipientId: recipient.id, percentage: "100" }],
      }) // Perfil histórico anterior à validação de publicação.
    : await payouts().publishYardPayoutProfile(actor, options.profile === "platform"
      ? { yardId: yard, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.id, percentage: "100" }] }
      : { yardId: yard, receiptMode: "CARD_MACHINE_MANUAL", shares: [] });
  return { tenant, user, yard, batch, sourceSystem, actor, recipient, profile, branchId };
}

function input(org: Awaited<ReturnType<typeof organization>>, rows: Array<Record<string, unknown>>): M05ArchiveInput {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  return {
    sourceSystem: org.sourceSystem, importBatchId: org.batch, actorUserId: org.user, sourceOrganizationMap: { empresa: org.branchId },
    inventory: LEGACY_M05_TABLES.flatMap((source) => {
      const s = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
      return [...s.payloadFields, ...s.redactedFields].map((column) => ({ itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "" }));
    }),
    rows: { patios: rows.map((row) => ({ ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])), pa_empresa: "empresa", ...row })) },
  };
}

async function counts(tenant: string) {
  return {
    rules: await admin.payoutRule.findMany({ where: { tenant_id: tenant }, orderBy: { created_at: "asc" } }),
    recipients: await admin.payoutRecipient.count({ where: { tenant_id: tenant } }),
    profiles: await admin.yardPayoutProfile.count({ where: { tenant_id: tenant } }),
    e07: await admin.legacyImportIssue.count({ where: { tenant_id: tenant, issue_code: "M05_E07" } }),
  };
}

test("T-03 -db: pátio ativo com perfil PLATFORM gera UMA DRAFT por perfil; apagado fica só no acervo; ativar sem conta confirmada falha sem escrita", async () => {
  const org = await organization("t03", { profile: "platform", confirmed: false });
  await importer().projectM05Archive(org.tenant, input(org, [
    { pa_id: "1", pa_perc: "75,25" },
    { pa_id: "3", pa_perc: "75,25", pa_apagado: "S" },
  ]));
  const after = await counts(org.tenant);
  assert.equal(after.rules.length, 1, "uma DRAFT, só do pátio ativo");
  const [draft] = after.rules;
  assert.deepEqual(
    [draft!.status, draft!.profile_id, draft!.recipient_id, draft!.percentage, draft!.yard_id, draft!.scope],
    ["DRAFT", org.profile!.id, null, null, org.yard, "YARD"],
  );
  assert.equal(after.e07, 0);
  assert.equal(await admin.historicalRecord.count({ where: { tenant_id: org.tenant, source_system: org.sourceSystem } }), 2, "o apagado continua no acervo");
  assert.equal(await admin.payoutRule.count({ where: { tenant_id: org.tenant, status: "ACTIVE" } }), 0, "nunca ACTIVE");
  await assert.rejects(payouts().activateDraftRule(org.actor, draft!.id, { reason: "confirmação", effectiveFrom: NOW }),
    (error: unknown) => error instanceof PayoutError && error.reason === "recipient_not_eligible");
  assert.deepEqual((await counts(org.tenant)).rules, after.rules, "falha sem escrita");
  // A guarda do banco também recusa, sem passar pelo serviço: ACTIVE por perfil com parte sem conta confirmada.
  await assert.rejects(withTenantRls(role.client as PrismaClient, org.tenant, (tx) => tx.payoutRule.create({ data: {
    tenant_id: org.tenant, yard_id: org.yard, scope: "YARD", profile_id: org.profile!.id, yard_percentage: "100", status: "ACTIVE", version: 1,
    reason: "sonda", confirmed_by: org.user, confirmed_at: NOW, effective_from: NOW, created_by: org.user, updated_by: org.user,
  } })), /payout_recipient_not_eligible/);
  assert.deepEqual((await counts(org.tenant)).rules, after.rules);
});

test("T-20 -db: ativação depois da conta confirmada referencia o mesmo perfil, escalares nulos, sem recebedor novo", async () => {
  const org = await organization("t20", { profile: "platform", confirmed: true });
  const before = await counts(org.tenant);
  await importer().projectM05Archive(org.tenant, input(org, [{ pa_id: "1", pa_perc: "75,25" }]));
  const draft = (await counts(org.tenant)).rules[0]!;
  assert.equal(draft.effective_from, null, "M05 não inventa vigência");
  assert.deepEqual((await payouts().listDraftRulesMissingVigency(org.actor, org.yard)).map((rule) => rule.id), [draft.id]);
  await assert.rejects(payouts().activateDraftRule(org.actor, draft.id, { reason: "confirmação" }),
    { statusCode: 422, reason: "payout_rule_vigency_required" });
  assert.equal(await admin.payoutRule.count({ where: { tenant_id: org.tenant, status: "ACTIVE" } }), 0);
  const activate = { reason: "confirmação", effectiveFrom: NOW };
  await assert.rejects(payouts().activateDraftRule(org.actor, draft.id, activate),
    { statusCode: 422, reason: "payout_yard_percentage_required" });
  const published = {
    tenant_id: org.tenant, yard_id: org.yard, scope: "YARD", profile_id: org.profile!.id,
    status: "ACTIVE", version: 1, reason: "Publicação", confirmed_by: org.user, confirmed_at: NOW,
    effective_from: NOW, created_by: org.user, updated_by: org.user,
  };
  await assert.rejects(admin.payoutRule.create({ data: published }), /payout_yard_percentage_required/);
  for (const yard_percentage of ["-0.000001", "100.000001"]) {
    await assert.rejects(admin.payoutRule.create({ data: { ...published, yard_percentage } }), /payout_rules_yard_percentage_check/);
  }
  const active = await payouts().activateDraftRule(org.actor, draft.id, { ...activate, yardPercentage: "80" });
  assert.deepEqual([active.status, active.profileId, active.recipientId, active.percentage], ["ACTIVE", org.profile!.id, undefined, undefined]);
  const row = await admin.payoutRule.findUniqueOrThrow({ where: { id: active.id } });
  assert.deepEqual([row.status, row.profile_id, row.recipient_id, row.percentage, row.effective_from], ["ACTIVE", org.profile!.id, null, null, NOW]);
  assert.equal(row.yard_percentage?.toFixed(6), "80.000000");
  await assert.rejects(admin.payoutRule.update({
    where: { id: active.id },
    data: { status: "ARCHIVED", effective_to: NOW, yard_percentage: "70" },
  }), /payout_rule_content_is_immutable/);
  const archived = await admin.payoutRule.findUniqueOrThrow({ where: { id: draft.id } });
  assert.equal(archived.status, "ARCHIVED");
  assert.equal(archived.effective_from, null, "arquivar a versão legada preserva seu conteúdo");
  assert.deepEqual(await payouts().listDraftRulesMissingVigency(org.actor, org.yard), []);
  assert.equal((await counts(org.tenant)).recipients, before.recipients);
  // Recarga depois da ativação não cria outra DRAFT para a mesma versão do perfil.
  await importer().projectM05Archive(org.tenant, input(org, [{ pa_id: "1", pa_perc: "75,25" }]));
  assert.deepEqual((await counts(org.tenant)).rules.map((rule) => [rule.status, rule.profile_id]).sort(),
    [["ACTIVE", org.profile!.id], ["ARCHIVED", org.profile!.id]], "a DRAFT confirmada virou ACTIVE; nenhuma DRAFT nova");
});

test("T-19 -db: maquininha não gera DRAFT nem M05_E07; sem perfil gera uma M05_E07 e nenhum recebedor", async () => {
  const card = await organization("t19c", { profile: "card", confirmed: true });
  await importer().projectM05Archive(card.tenant, input(card, [{ pa_id: "1", pa_perc: "75,25" }]));
  const c = await counts(card.tenant);
  assert.deepEqual([c.rules.length, c.e07], [0, 0]);
  const none = await organization("t19n", { profile: "none", confirmed: true });
  await importer().projectM05Archive(none.tenant, input(none, [{ pa_id: "1", pa_perc: "75,25" }]));
  await importer().projectM05Archive(none.tenant, input(none, [{ pa_id: "1", pa_perc: "75,25" }]));
  const n = await counts(none.tenant);
  assert.deepEqual([n.rules.length, n.e07, n.recipients], [0, 1, 1], "recarga não duplica a M05_E07");
  const issue = await admin.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: none.tenant, issue_code: "M05_E07" } });
  assert.deepEqual([issue.severity, issue.reason], ["blocking", "Falta definir recebedor: regra de repasse do pátio não cadastrada."]);
});

test("T-21 (e) -db: republicação persiste data de entrada e ordem herdadas; versão anterior arquivada", async () => {
  const org = await organization("t21", { profile: "none", confirmed: true });
  const firstAt = new Date("2026-03-01T10:00:00.000Z");
  const secondAt = new Date("2026-04-01T10:00:00.000Z");
  const second = await payouts().createRecipient(org.actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: org.yard, displayName: "Sócia sintética", paymentAccountRef: "conta-sintetica" });
  await payouts().confirmRecipientAccount(org.actor, second.id, "conta-opaca");
  const v1 = await new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), () => firstAt, organizationScope)
    .publishYardPayoutProfile(org.actor, { yardId: org.yard, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: org.recipient.id, percentage: "100" }] });
  const v2 = await new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), () => secondAt, organizationScope)
    .publishYardPayoutProfile(org.actor, { yardId: org.yard, receiptMode: "PLATFORM_ACCOUNT", shares: [
      { recipientId: org.recipient.id, percentage: "60" }, { recipientId: second.id, percentage: "40" },
    ] });
  const rows = await admin.yardPayoutProfileShare.findMany({ where: { tenant_id: org.tenant, profile_id: v2.id }, orderBy: { entry_seq: "asc" } });
  assert.deepEqual(rows.map((row) => [row.recipient_id, row.percentage.toFixed(6), row.entered_profile_at.toISOString(), row.entry_seq]), [
    [org.recipient.id, "60.000000", firstAt.toISOString(), 1n],
    [second.id, "40.000000", secondAt.toISOString(), 2n],
  ]);
  const versions = await admin.yardPayoutProfile.findMany({ where: { tenant_id: org.tenant }, orderBy: { version: "asc" } });
  assert.deepEqual(versions.map((row) => [row.id, row.status, row.version]), [[v1.id, "ARCHIVED", 1], [v2.id, "ACTIVE", 2]]);
});

test("T-23 -db: perfil, partes, DRAFT e pendência de B não influenciam A; RLS esconde B de A", async () => {
  const b = await organization("t23b", { profile: "platform", confirmed: true });
  const a = await organization("t23a", { profile: "none", confirmed: true });
  // A importa a MESMA chave de pátio e a mesma origem de B: continua sem perfil.
  const beforeB = await counts(b.tenant);
  await importer().projectM05Archive(a.tenant, { ...input(a, [{ pa_id: "1", pa_perc: "75,25" }]) });
  const afterA = await counts(a.tenant);
  assert.deepEqual([afterA.rules.length, afterA.e07, afterA.profiles], [0, 1, 0]);
  assert.deepEqual(await counts(b.tenant), beforeB, "nada de B mudou");
  const seen = await withTenantRls(role.client as PrismaClient, a.tenant, async (tx) => ({
    profiles: await tx.yardPayoutProfile.count(),
    shares: await tx.yardPayoutProfileShare.count(),
    rules: await tx.payoutRule.count({ where: { profile_id: { not: null } } }),
  }));
  assert.deepEqual(seen, { profiles: 0, shares: 0, rules: 0 }, "sob o contexto de A, nenhuma linha de B aparece");
  assert.equal(await new RlsPrismaPayoutRepository(role.client as PrismaClient).findActiveYardPayoutProfile(a.tenant, b.yard), null);
});

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

test("T-11 -db: RLS FORCE, política, FKs, CHECKs e índices do perfil de repasse por nome e texto integral", async () => {
  const tables = await admin.$queryRawUnsafe<Array<{ relname: string; rls: boolean; force: boolean }>>(
    `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force FROM pg_class c
      WHERE c.relname IN ('yard_payout_profiles','yard_payout_profile_shares','payout_rules') ORDER BY c.relname`,
  );
  assert.deepEqual(tables.map((row) => [row.relname, row.rls, row.force]), [
    ["payout_rules", true, true], ["yard_payout_profile_shares", true, true], ["yard_payout_profiles", true, true],
  ]);
  const policies = await admin.$queryRawUnsafe<Array<{ tablename: string; policyname: string; qual: string; with_check: string; permissive: string; cmd: string }>>(
    `SELECT tablename, policyname, qual, with_check, permissive, cmd FROM pg_policies
      WHERE tablename IN ('yard_payout_profiles','yard_payout_profile_shares') ORDER BY tablename`,
  );
  const tenantPredicate = "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)";
  assert.deepEqual(policies.map((row) => [row.tablename, row.policyname, normalize(row.qual), normalize(row.with_check), row.permissive, row.cmd]), [
    ["yard_payout_profile_shares", "yard_payout_profile_shares_tenant_isolation", tenantPredicate, tenantPredicate, "PERMISSIVE", "ALL"],
    ["yard_payout_profiles", "yard_payout_profiles_tenant_isolation", tenantPredicate, tenantPredicate, "PERMISSIVE", "ALL"],
  ]);
  const constraints = await admin.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
    `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname IN ('payout_rules_profile_xor_recipient_check','payout_rules_tenant_yard_profile_fkey',
        'yard_payout_profiles_tenant_yard_fkey','yard_payout_profiles_receipt_mode_check',
        'yard_payout_profile_shares_tenant_profile_fkey','yard_payout_profile_shares_tenant_recipient_fkey',
        'yard_payout_profile_shares_tenant_profile_seq_key','yard_payout_profile_shares_percentage_check')
      ORDER BY conname`,
  );
  assert.deepEqual(constraints.map((row) => [row.conname, normalize(row.def)]), [
    ["payout_rules_profile_xor_recipient_check", "CHECK ((((profile_id IS NOT NULL) AND (recipient_id IS NULL) AND (percentage IS NULL)) OR ((profile_id IS NULL) AND (recipient_id IS NOT NULL) AND (percentage IS NOT NULL))))"],
    ["payout_rules_tenant_yard_profile_fkey", "FOREIGN KEY (tenant_id, yard_id, profile_id) REFERENCES yard_payout_profiles(tenant_id, yard_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
    ["yard_payout_profile_shares_percentage_check", "CHECK (((percentage > (0)::numeric) AND (percentage <= (100)::numeric)))"],
    ["yard_payout_profile_shares_tenant_profile_fkey", "FOREIGN KEY (tenant_id, profile_id) REFERENCES yard_payout_profiles(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
    ["yard_payout_profile_shares_tenant_profile_seq_key", "UNIQUE (tenant_id, profile_id, entry_seq)"],
    ["yard_payout_profile_shares_tenant_recipient_fkey", "FOREIGN KEY (tenant_id, recipient_id) REFERENCES payout_recipients(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
    ["yard_payout_profiles_receipt_mode_check", "CHECK ((receipt_mode = ANY (ARRAY['PLATFORM_ACCOUNT'::text, 'CARD_MACHINE_MANUAL'::text])))"],
    ["yard_payout_profiles_tenant_yard_fkey", "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
  ]);
  const indexes = await admin.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
    `SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('yard_payout_profiles_active_yard_key','payout_rules_tenant_profile_idx') ORDER BY indexname`,
  );
  assert.deepEqual(indexes.map((row) => [row.indexname, normalize(row.indexdef)]), [
    ["payout_rules_tenant_profile_idx", "CREATE INDEX payout_rules_tenant_profile_idx ON public.payout_rules USING btree (tenant_id, profile_id)"],
    ["yard_payout_profiles_active_yard_key", "CREATE UNIQUE INDEX yard_payout_profiles_active_yard_key ON public.yard_payout_profiles USING btree (tenant_id, yard_id) WHERE (status = 'ACTIVE'::text)"],
  ]);
  const triggers = await admin.$queryRawUnsafe<Array<{ tgname: string }>>(
    `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('yard_payout_profiles'::regclass,'yard_payout_profile_shares'::regclass) ORDER BY tgname`,
  );
  assert.deepEqual(triggers.map((row) => row.tgname), [
    "yard_payout_profile_shares_no_delete_trigger", "yard_payout_profile_shares_no_update_trigger", "yard_payout_profile_shares_sum_trigger",
    "yard_payout_profiles_immutable_trigger", "yard_payout_profiles_no_delete_trigger", "yard_payout_profiles_sum_trigger",
  ]);
});

test("T-F3-DB-05/06 -db: rascunho importado depois da regra em vigor não a substitui e fica na lista de pendências", async () => {
  const org = await organization("tf3", { profile: "platform", confirmed: true });
  const manual = await payouts().createDraftRule(org.actor, {
    yardId: org.yard, scope: "YARD", recipientId: org.recipient.id, percentage: "60", effectiveFrom: "2026-01-01T00:00:00Z", reason: "regra criada aqui",
  });
  const active = await payouts().activateDraftRule(org.actor, manual.id, { reason: "primeira regra" });
  await importer().projectM05Archive(org.tenant, input(org, [{ pa_id: "1", pa_perc: "75,25" }]));
  const before = (await counts(org.tenant)).rules;
  const imported = before.find((rule) => rule.status === "DRAFT")!;
  assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: org.tenant, target_model: "PayoutRule", target_id: imported.id } }), 1);
  const audits = () => admin.auditLog.count({ where: { tenant_id: org.tenant, action: "payout_rule.activate" } });
  assert.equal(await audits(), 1);

  for (const expectedActiveRuleId of [undefined, active.id]) {
    await assert.rejects(payouts().activateDraftRule(org.actor, imported.id, { reason: "confirmação", effectiveFrom: NOW, expectedActiveRuleId, yardPercentage: "100" }),
      { statusCode: 409, reason: "payout_rule_history_not_confirmable" });
  }
  assert.deepEqual((await counts(org.tenant)).rules, before, "a recusa vem antes de toda escrita");
  assert.equal(await audits(), 1);
  assert.deepEqual((await payouts().listDraftRulesMissingVigency(org.actor, org.yard)).map((rule) => [rule.id, rule.pendingReason]),
    [[imported.id, "active_rule_exists"]]);
});
