import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { env } from "../src/config/env.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M06_TABLES } from "../src/modules/legacy-import/importers/m06.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "Teste -db exige banco descartável");

test("T-04 · evento DRAFT importado usa a filial do pátio na rota real", async (t) => {
  const persistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  t.after(() => { env.CORE_SAAS_PERSISTENCE = persistence; });
  const h = await montarSessaoReal(url);
  t.after(() => desmontarSessaoReal(h));
  const { prisma } = await import("../src/database/prisma.js");
  assert.equal(prisma, h.client);
  const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
  const owner = await novaOrganizacao(h, "m06-evento", { roleKey: "manager" });
  const otherTenant = await novaOrganizacao(h, "m06-outra-organizacao", { roleKey: "manager" });
  const otherBranchUser = await novoUsuario(h, owner.tenantId, "m06-outra-filial", "manager");
  const tenantId = owner.tenantId;
  await h.admin.tenant.updateMany({
    where: { id: { in: [tenantId, otherTenant.tenantId] } }, data: { modules: ["patios"] },
  });
  const permission = await ensurePermission(h.admin, "impound:read");
  await h.admin.rolePermission.createMany({
    data: [owner.roleId, otherTenant.roleId].map(role_id => ({ role_id, permission_id: permission.id })),
    skipDuplicates: true,
  });
  const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, code: "A", name: "Filial A" } });
  const otherBranch = await h.admin.branch.create({ data: { tenant_id: tenantId, code: "B", name: "Filial B" } });
  const yard = await h.admin.yard.create({ data: {
    tenant_id: tenantId, branch_id: branch.id, name: "Pátio A", address: "Rua A",
  } });
  const grantAudit = { tenant_id: tenantId, created_by: owner.userId, updated_by: owner.userId };
  await h.admin.userAccessScope.createMany({ data: [
    { ...grantAudit, user_id: owner.userId, scope_type: "YARD", yard_id: yard.id },
    { ...grantAudit, user_id: otherBranchUser.userId, scope_type: "BRANCH", branch_id: otherBranch.id },
  ] });
  const batch = await h.admin.legacyImportBatch.create({ data: {
    tenant_id: tenantId, source_snapshot: "synthetic", extractor_version: "1",
    transformer_version: "1", dictionary_version: "1", scope: "archive",
  } });
  const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields
    .map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
  const eventRow = {
    ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.leilao_nome.payloadFields.map(field => [field, null])),
    le_id: "1", le_empresa: "A", le_nome: "Leilão histórico", le_data: "2026-01-02", le_apagado: "N",
  };
  const heldEvent = { ...eventRow, le_id: "2", le_empresa: "B", le_nome: "Leilão retido" };
  const heldLot = {
    ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.leilao_veiculos.payloadFields.map(field => [field, null])),
    lv_id: "3", lv_id_leilao: eventRow.le_id, lv_id_veic: "999",
  };
  const sourceSystem = "synthetic";
  const projection = await new PrismaLegacyImportRepository(h.client).projectM06Archive(tenantId, {
    sourceSystem, importBatchId: batch.id, actorUserId: owner.userId,
    sourceOrganizationMap: { A: branch.id, B: randomUUID() }, inventory,
    rows: { leilao_nome: [eventRow, heldEvent], leilao_veiculos: [heldLot] },
  });
  assert.equal(projection.held, 2);
  const issues = await h.admin.legacyImportIssue.findMany({
    where: { tenant_id: tenantId, import_batch_id: batch.id, state: "open" },
    orderBy: { source_table: "asc" },
    select: { source_table: true, source_key_ref: true, issue_code: true },
  });
  assert.deepEqual(issues, [
    {
      source_table: "leilao_nome",
      source_key_ref: legacyIssueKeyRef(sourceSystem, "leilao_nome", heldEvent.le_id),
      issue_code: "AUC_LEILAO_DE_OUTRA_ORGANIZACAO",
    },
    {
      source_table: "leilao_veiculos",
      source_key_ref: legacyIssueKeyRef(sourceSystem, "leilao_veiculos", heldLot.lv_id),
      issue_code: "AUC_LOTE_SEM_PROCESSO",
    },
  ]);
  const event = await h.admin.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, branch_id: branch.id } });
  const catalog = `${h.baseUrl}/api/v1/auction-events`;
  const request = async (session: Awaited<ReturnType<typeof entrar>>, path = "") => {
    const response = await fetch(catalog + path, { headers: portador(session.accessToken) });
    return { status: response.status, body: await response.json() };
  };
  const ownerSession = await entrar(h, owner);
  const detail = await request(ownerSession, `/${event.id}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.id, event.id);
  assert.equal(detail.body.status, "DRAFT");
  const ownCatalog = await request(ownerSession);
  assert.equal(ownCatalog.status, 200, JSON.stringify(ownCatalog.body));
  assert.deepEqual(ownCatalog.body.items.map(({ id }: { id: string }) => id), [event.id]);
  const yardLots = await request(ownerSession, `/${event.id}/lots`);
  assert.equal(yardLots.status, 200, JSON.stringify(yardLots.body));
  assert.deepEqual(yardLots.body, { items: [], total: 0 });
  for (const account of [{ ...otherBranchUser, tenantId }, otherTenant]) {
    const session = await entrar(h, account);
    const rejected = await request(session, `/${event.id}`);
    assert.equal(rejected.status, 404, JSON.stringify(rejected.body));
    assert.equal(rejected.body.error.reason, "event_not_found");
    const excludedCatalog = await request(session);
    assert.equal(excludedCatalog.status, 200, JSON.stringify(excludedCatalog.body));
    assert.deepEqual(excludedCatalog.body.items, []);
  }
});

test("M06 grava evento DRAFT com mapa e replay preserva o id", async () => {
  const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m06-${randomUUID()}`))[0]!.id;
  const branchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2) RETURNING id", tenantId, randomUUID()))[0]!.id;
  const otherTenantId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m06-other-${randomUUID()}`))[0]!.id;
  const otherBranchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2) RETURNING id", otherTenantId, randomUUID()))[0]!.id;
  const batchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id", tenantId))[0]!.id;
  const actor = randomUUID();
  const sourceSystem = `m06-${randomUUID()}`;
  const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
  const row = (id: string, date: string | null) => ({ ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.leilao_nome.payloadFields.map(field => [field, null])), le_id: id, le_empresa: "1", le_nome: "Leilão", le_data: date, le_apagado: "N" });
  const input = { sourceSystem, importBatchId: batchId, actorUserId: actor, inventory, sourceOrganizationMap: { "1": branchId }, rows: { leilao_nome: [...Array.from({ length: 55 }, (_, i) => row(String(i + 1), "2026-01-02")), row("56", null), { ...row("57", "2026-01-02"), le_apagado: "S" }] } };
  try {
    const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName);
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
    const repo = new PrismaLegacyImportRepository(role.client);
    const divergent = await repo.projectM06Archive(tenantId, {
      ...input, sourceOrganizationMap: { "1": otherBranchId },
      rows: { leilao_nome: [row("58", "2026-01-02")] },
    });
    assert.equal(divergent.held, 1);
    assert.equal(divergent.archived, 0);
    assert.equal(await admin.legacyImportIssue.count({
      where: { tenant_id: tenantId, import_batch_id: batchId, issue_code: "AUC_LEILAO_DE_OUTRA_ORGANIZACAO" },
    }), 1);
    assert.equal(await admin.auctionEvent.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantId } }), 0);
    await repo.projectM06Archive(tenantId, input);
    const map = await admin.legacyRecordMap.findFirstOrThrow({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "1", target_model: "AuctionEvent" } });
    const event = await admin.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, id: map.target_id } });
    assert.equal(event.status, "DRAFT");
    assert.equal(event.branch_id, branchId);
    assert.equal(event.created_by, actor);
    assert.equal(event.updated_by, actor);
    assert.equal(await admin.legacyImportIssue.count({ where: { tenant_id: tenantId, issue_code: "AUC_EVENT_SEM_DATA" } }), 1);
    await repo.projectM06Archive(tenantId, input);
    assert.equal(await admin.auctionEvent.count({ where: { tenant_id: tenantId } }), 55);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "57", target_model: "AuctionEvent" } }), 0);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "57", target_model: "HistoricalRecord" } }), 1);
    assert.equal((await admin.legacyRecordMap.findFirstOrThrow({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "1", target_model: "AuctionEvent" } })).target_id, event.id);
    assert.equal(await admin.auctionLot.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.auctionAttempt.count({ where: { tenant_id: tenantId } }), 0);
  } finally {
    await admin.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
    await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
    await admin.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.branch.deleteMany({ where: { tenant_id: otherTenantId } });
    await admin.tenant.deleteMany({ where: { id: otherTenantId } });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
    await role.drop();
    await admin.$disconnect();
  }
});
