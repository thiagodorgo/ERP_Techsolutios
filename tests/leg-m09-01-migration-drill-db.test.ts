import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { grantStatements } from "./helpers/migration-grant-statements.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M09-01 — drill da migração aditiva 20261203120000_add_m09_removal_foundation:
// tabelas authority_units/provider_vehicles/tow_drivers + colunas em authority_credentials/work_orders,
// RLS ENABLE+FORCE, FK compostas tenant-first, CHECKs, permissões e rollback de ensaio por prefixo.
// Padrões: tests/leg-m12-08-financial-classifications-migration-drill-db.test.ts e
// tests/legacy-import-migration-drill-db.test.ts (prefixo falho reverte; corpo íntegro reaplica).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261203120000_add_m09_removal_foundation";
const BRANCH_MIGRATION = "20261204120000_add_m09_provider_driver_branch";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const branchSql = readFileSync(path.join(ROOT, "prisma", "migrations", BRANCH_MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const KEYS = [
  "authority_units:read", "authority_units:create", "authority_units:update",
  "provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update",
  "tow_drivers:read", "tow_drivers:create", "tow_drivers:update",
] as const;

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M09-01 G1: migração aditiva, transacional e sem DROP/RENAME/TRUNCATE", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.ok(bodyStatements().length >= 30);
  assert.deepEqual(
    [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]),
    ["authority_units", "provider_vehicles", "tow_drivers"],
  );
});

test("B-LEG-M09-01 G2: filial de reboque e motorista nasce em migração aditiva tenant-first", () => {
  const executable = branchSql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.equal((branchSql.match(/ADD COLUMN "branch_id" UUID/g) ?? []).length, 2);
  assert.equal((branchSql.match(/FOREIGN KEY \("tenant_id", "branch_id"\)/g) ?? []).length, 2);
  assert.equal((branchSql.match(/ON DELETE RESTRICT/g) ?? []).length, 2);
});

if (!connectionString) {
  test("B-LEG-M09-01 · drill exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  const getAdmin = (): ReturnType<typeof createPrismaClient> => (admin ??= createPrismaClient(connectionString!));
  after(async () => {
    await admin?.$disconnect();
  });

  test("B-LEG-M09-01 D1: tabelas, RLS FORCE, políticas, colunas aditivas e FKs compostas", async () => {
    const db = getAdmin();
    const catalog = (await db.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('authority_units','provider_vehicles','tow_drivers')) AS tables,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname IN ('authority_units','provider_vehicles','tow_drivers')
            AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies
          WHERE tablename IN ('authority_units','provider_vehicles','tow_drivers')
            AND qual LIKE '%app.current_tenant_id%') AS tenant_policies,
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_name = 'authority_credentials' AND column_name IN ('registration_number','functional_card','agent_name','authority_unit_id')) AS credential_columns,
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_name = 'work_orders' AND column_name IN ('removal_reason','occurrence_type','removal_requested_at','tow_km_to_delivery','authority_unit_id')) AS work_order_columns,
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_name IN ('provider_vehicles','tow_drivers') AND column_name = 'branch_id') AS branch_columns,
        (SELECT count(*)::int FROM information_schema.table_constraints
          WHERE constraint_name IN (
            'authority_units_tenant_id_parent_unit_id_fkey','authority_units_tenant_id_default_yard_id_fkey',
            'provider_vehicles_tenant_id_supplier_id_fkey','tow_drivers_tenant_id_supplier_id_fkey',
            'tow_drivers_tenant_id_user_id_fkey','tow_drivers_tenant_id_usual_vehicle_id_fkey',
            'authority_credentials_tenant_id_authority_unit_id_fkey','work_orders_tenant_id_authority_unit_id_fkey',
            'provider_vehicles_tenant_id_branch_id_fkey','tow_drivers_tenant_id_branch_id_fkey')) AS composite_fks
    `)) as Array<{ tables: number; forced: number; tenant_policies: number; credential_columns: number; work_order_columns: number; branch_columns: number; composite_fks: number }>;
    assert.deepEqual(catalog, [{ tables: 3, forced: 3, tenant_policies: 3, credential_columns: 4, work_order_columns: 5, branch_columns: 2, composite_fks: 10 }]);
  });

  test("B-LEG-M09-01 D2: isolamento entre duas organizações e FK composta recusando prestador alheio", async () => {
    const db = getAdmin();
    const suffixA = randomUUID().replaceAll("-", "").slice(0, 8);
    const suffixB = randomUUID().replaceAll("-", "").slice(0, 8);
    const [tenantA, tenantB] = (await db.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $2), ($3, $4) RETURNING id`,
      `M09 A ${suffixA}`, `leg-m09-a-${suffixA}`, `M09 B ${suffixB}`, `leg-m09-b-${suffixB}`,
    )) as Array<{ id: string }>;
    const a = tenantA!.id;
    const b = tenantB!.id;
    try {
      await db.$executeRawUnsafe(`INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Orgao A')`, a);
      await db.$executeRawUnsafe(`INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Orgao B')`, b);
      const [supplierB] = (await db.$queryRawUnsafe(
        `INSERT INTO suppliers (tenant_id, name) VALUES ($1::uuid, $2) RETURNING id`, b, `Prestador B ${suffixB}`,
      )) as Array<{ id: string }>;
      const [branchB] = (await db.$queryRawUnsafe(
        `INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id`, b, `Filial B ${suffixB}`, `FB-${suffixB}`,
      )) as Array<{ id: string }>;

      const role = await createEphemeralRole(db, connectionString!);
      try {
        const posture = (await role.client.$queryRawUnsafe(
          `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
        )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
        assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

        const semGuc = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM authority_units`)) as Array<{ n: number }>;
        assert.equal(semGuc[0]!.n, 0, "sem GUC, nenhuma unidade aparece");

        const visibleA = await withTenantRls(role.client, a, (tx) =>
          tx.$queryRawUnsafe<Array<{ name: string }>>(`SELECT name FROM authority_units`),
        );
        assert.deepEqual(visibleA.map((row) => row.name), ["Orgao A"]);

        // FK composta tenant-first: veículo da organização A não aceita prestador da organização B.
        await assert.rejects(
          withTenantRls(role.client, a, (tx) =>
            tx.$executeRawUnsafe(
              `INSERT INTO provider_vehicles (tenant_id, supplier_id, plate, kind) VALUES ($1::uuid, $2::uuid, 'ABC1234', 'RAMPA')`,
              a, supplierB!.id,
            ),
          ),
        );
        await assert.rejects(
          withTenantRls(role.client, a, (tx) =>
            tx.$executeRawUnsafe(
              `INSERT INTO provider_vehicles (tenant_id, branch_id, plate, kind) VALUES ($1::uuid, $2::uuid, 'DEF5678', 'RAMPA')`,
              a, branchB!.id,
            ),
          ),
        );
      } finally {
        await role.drop();
      }
    } finally {
      await db.$executeRawUnsafe(`DELETE FROM provider_vehicles WHERE tenant_id = $1::uuid`, a);
      await db.$executeRawUnsafe(`DELETE FROM authority_units WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
      await db.$executeRawUnsafe(`DELETE FROM suppliers WHERE tenant_id = $1::uuid`, b);
      await db.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = $1::uuid`, b);
      await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id IN ($1::uuid, $2::uuid)`, a, b);
    }
  });

  test("B-LEG-M09-01 D3: CHECKs de kind fechado e placa normalizada no próprio PostgreSQL", async () => {
    const db = getAdmin();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const [tenant] = (await db.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id`, `M09 C ${suffix}`, `leg-m09-c-${suffix}`,
    )) as Array<{ id: string }>;
    const t = tenant!.id;
    try {
      await assert.rejects(
        db.$executeRawUnsafe(`INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'PREFEITURA', 'X')`, t),
      );
      await assert.rejects(
        db.$executeRawUnsafe(`INSERT INTO provider_vehicles (tenant_id, plate, kind) VALUES ($1::uuid, 'abc-1234', 'RAMPA')`, t),
      );
      await assert.rejects(
        db.$executeRawUnsafe(`INSERT INTO provider_vehicles (tenant_id, plate, kind) VALUES ($1::uuid, 'ABC1234', 'GUINCHO')`, t),
      );
      await db.$executeRawUnsafe(`INSERT INTO provider_vehicles (tenant_id, plate, kind) VALUES ($1::uuid, 'ABC1D23', 'MUNK')`, t);
    } finally {
      await db.$executeRawUnsafe(`DELETE FROM provider_vehicles WHERE tenant_id = $1::uuid`, t);
      await db.$executeRawUnsafe(`DELETE FROM authority_units WHERE tenant_id = $1::uuid`, t);
      await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, t);
    }
  });

  test("B-LEG-M09-01 D4: as 9 chaves existem e estão concedidas aos admins e aos perfis legados", async () => {
    const db = getAdmin();
    // Os papéis globais do grant não existem no job `backend` (só `prisma migrate deploy`, sem seed): cria
    // `super_admin`/`tenant_admin` e re-aplica o corpo de grant da migração (idempotente). Os `legacy_*`
    // já nascem da migração 20261201190000; `platform_admin` é pseudo-papel sem linha em `roles`.
    await ensureSharedGlobalRole(db, { key: "super_admin" });
    await ensureSharedGlobalRole(db, { key: "tenant_admin" });
    await db.$transaction(grantStatements(MIGRATION).map((statement) => db.$executeRawUnsafe(statement)));

    const rows = (await db.$queryRawUnsafe(
      `SELECT r.key AS role, p.key AS permission
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = ANY($1::text[]) AND r.tenant_id IS NULL`,
      [...KEYS],
    )) as Array<{ role: string; permission: string }>;
    const byRole = new Map<string, Set<string>>();
    for (const row of rows) {
      const set = byRole.get(row.role) ?? new Set<string>();
      set.add(row.permission);
      byRole.set(row.role, set);
    }
    // platform_admin é papel de PLATAFORMA criado só pelo seed (não existe no banco do CI sem seed);
    // o grant da migração o inclui para produção, e o catálogo/contrato RBAC o provam (census-contracts).
    for (const role of ["super_admin", "tenant_admin", "legacy_unit_manager", "legacy_unit_authority_manager"]) {
      assert.deepEqual([...(byRole.get(role) ?? [])].sort(), [...KEYS].sort(), `${role} recebe as 9 chaves`);
    }
    assert.deepEqual([...(byRole.get("legacy_finance") ?? [])].sort(), ["provider_vehicles:read", "tow_drivers:read"]);
    assert.deepEqual([...(byRole.get("legacy_complement_transport_authorizations") ?? [])].sort(), [
      "provider_vehicles:create", "provider_vehicles:read", "provider_vehicles:update",
    ]);
  });

  test("B-LEG-M09-01 D5: replay no repositório real não duplica acervo, mapa nem alvo vivo", async () => {
    const db = getAdmin();
    const repository = new PrismaLegacyImportRepository(db as unknown as PrismaClient);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const tenant = await db.tenant.create({ data: { name: `M09 replay ${suffix}`, slug: `leg-m09-r-${suffix}` } });
    const t = tenant.id;
    const batch = await repository.createBatch(t, {
      sourceSnapshot: "synthetic-m09", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    const branch = await db.branch.create({ data: { tenant_id: t, name: `Filial ${suffix}`, code: `F-${suffix}`, kind: "FILIAL", status: "active" } });
    const supplier = await db.supplier.create({ data: { tenant_id: t, name: `Prestador ${suffix}` } });
    const yard = await db.yard.create({ data: { tenant_id: t, branch_id: branch.id, name: `Patio ${suffix}`, address: "Endereco sintatico" } });
    const user = await db.user.create({ data: { tenant_id: t, name: "Motorista Sintetico", email: `motorista-${suffix}@example.invalid`, status: "active" } });
    // B-CADASTROS-COMPLETOS (F7): o guincheiro exige pátio único no alcance do usuário vinculado.
    await db.userAccessScope.create({ data: { tenant_id: t, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id } });
    const city = await db.geographicCode.create({ data: { tenant_id: t, kind: "MUNICIPIO", code: "3550308", name: "Cidade Sintetica", version: "synthetic" } });
    const veiculoWorkOrder = await db.workOrder.create({ data: { tenant_id: t, code: `LEG-VEI-${suffix}`, title: "Processo sintetico", status: "open" } });
    const seedMap = (sourceTable: string, sourceKey: string, targetModel: string, targetId: string) =>
      repository.putRecordMap(t, { sourceSystem: "patio_legacy", sourceTable, sourceKey, targetModel, targetId, relationType: "1:1", importBatchId: batch.id });
    await seedMap("auto_socorro", "26", "Supplier", supplier.id);
    await seedMap("patios", "4", "Yard", yard.id);
    await seedMap("cidades", "1", "GeographicCode", city.id);
    await seedMap("usuarios", "41", "User", user.id);
    await seedMap("veiculos", "1", "WorkOrder", veiculoWorkOrder.id);
    // B-ORGAO-NASCE-COM-PATIO: setor e delegacia não têm pátio no legado. Na carga real, eles já
    // existem no ERP com pátio (posto por pessoa) e o mapa legado os aponta; o reimport preserva esse pátio.
    const setorUnit = await db.authorityUnit.create({ data: { tenant_id: t, kind: "SETOR", name: "Setor Sintetico", default_yard_id: yard.id } });
    const delegaciaUnit = await db.authorityUnit.create({ data: { tenant_id: t, kind: "DELEGACIA", name: "Delegacia Sintetica", parent_unit_id: setorUnit.id, default_yard_id: yard.id } });
    await seedMap("setores", "6", "AuthorityUnit", setorUnit.id);
    await seedMap("delegacias", "7", "AuthorityUnit", delegaciaUnit.id);
    // O nome do guincheiro vem da pessoa ligada ao motorista; sem nome a linha fica à espera.
    const person = await db.party.create({ data: { tenant_id: t, kind: "PERSON", display_name: "Motorista Sintetico", document_type: "NONE", document_key: null, identity_confidence: "PROVISIONAL" } });
    await seedMap("motoristas", "1", "Party", person.id);

    const inventory = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m09.csv"), "utf8")
      .replace(/\r\n/g, "\n").trim().split("\n").slice(1)
      .map((line) => {
        const columns = line.split(";");
        return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
      });
    const projection = {
      inventory,
      authorityUnitRows: {
        sectorRows: [{ st_id: 6, st_descricao: "Setor Sintetico", st_apagado: "N" }],
        delegaciaRows: [{ de_id: 7, de_nome: "Delegacia Sintetica", de_setor: 6, de_apagado: "N" }],
        uopRows: [{ uop_id: 5, uop_nome: "UOP Sintetica", uop_delegacia: 7, uop_patio: 4, uop_apagado: "N" }],
      },
      reboqueRows: [{ rb_id: 1, rb_empresa: 8, rb_placa: "ABC1234", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" }],
      veiculoAutorizadoRows: [{ va_id: 1, va_empresa: 8, va_placa_reboque: "ABC1234", va_liberado_ate: "2026-02-01", va_apagado: "N" }],
      motoristaRows: [{ mt_id: 1, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "ABC1234" }],
      autoridadeRows: [{ au_id: 8, au_empresa: 8, au_descricao: "Agente Sintetico", au_registro: "12345", au_cart_funcional: "CF-1", au_orgao: 0, au_delegacia: 7, au_uop: 5, au_setor: 6, au_cidade: 1, au_uf: "SP", au_apagado: "N", au_liberado: "S", au_lanca_foto: "N", au_trv: null }],
      atendimentoRows: [{ at_id: 1, at_empresa: 8, at_data: "2026-01-15", at_hora: "10:30", at_aberto: "S", at_em_atendimento: "S", at_chegou: "N", at_status: "Em Aberto", at_tipo_ocorrencia: "Acidente", at_endereco: "Rua Sintetica, 100", at_autoridade: 8, at_motorista: 1, at_km_ate_entrega: 12, at_autoridade_latitude: "-23.5", at_autoridade_longitude: "-46.6", at_cidade: 1, at_motorista_latitude: "-23.6", at_motorista_longitude: "-46.7", at_motorista_latitude_atual: null, at_motorista_longitude_atual: null, at_km_ate_chegada: 3, at_setor: 6, at_delegacia: 7, at_uop: 5, at_veic_tipo: 1, at_usuario_visualizou: null, at_km_ate_chegada_atual: null, at_tempo_ate_chegada_atual: null, at_data_chegada: null, at_hora_chegada: null, at_data_entrega: null, at_hora_entrega: null, at_tipo_guincho: null, at_hora_visualizacao: null, at_veic_placa: null, at_veic_marca: null, at_veic_modelo: null, at_veic_obs: null, at_patio: null, at_quant_veic: null }],
      veiculoRows: [{ ve_id: 1, ve_motivo_chamado: "Remocao administrativa", ve_cid_origem: "Cidade A", ve_cid_destino: "Cidade B", ve_uf_origem: "SP", ve_uf_destino: "PR" }],
      userRows: [{ us_id: 41, us_motorista: 1 }],
      sourceOrganizationMap: { "8": branch.id },
    };
    const input = { sourceSystem: "patio_legacy", importBatchId: batch.id, ...projection };
    const first = await repository.projectM09Foundation!(t, input);
    const second = await repository.projectM09Foundation!(t, input);
    assert.deepEqual(second, first);
    assert.equal(first.credentials, 1);
    assert.equal(first.removalCalls, 1);
    assert.equal(await db.providerVehicle.count({ where: { tenant_id: t } }), 1);
    assert.equal(await db.towDriver.count({ where: { tenant_id: t } }), 1);
    assert.equal(await db.authorityCredential.count({ where: { tenant_id: t } }), 1);
    assert.equal(await db.authorityUnit.count({ where: { tenant_id: t } }), 3);
    assert.equal(await db.workOrder.count({ where: { tenant_id: t, code: "LEG-CHM-1" } }), 1);
    assert.equal(await db.historicalRecord.count({ where: { tenant_id: t } }), 4);
    const credential = await db.authorityCredential.findFirstOrThrow({ where: { tenant_id: t } });
    assert.equal(credential.status, "SUSPENDED");
    assert.equal(credential.registration_number, "12345");
    assert.equal(credential.functional_card, "CF-1");
    const call = await db.workOrder.findFirstOrThrow({ where: { tenant_id: t, code: "LEG-CHM-1" } });
    assert.equal(call.status, "on_route");
    assert.equal(call.occurrence_type, "Acidente");
    assert.equal(call.removal_requested_at?.toISOString(), "2026-01-15T13:30:00.000Z");
    assert.equal(await db.fieldDispatchEvent.count({ where: { tenant_id: t, event_type: "field_dispatch_created" } }), 1);

    // Repara uma pendência aberta por versões que criavam a OS sem baixar a espera.
    const hold = await db.legacyImportIssue.create({ data: {
      tenant_id: t,
      import_batch_id: batch.id,
      source_table: "atendimento",
      source_key_ref: legacyIssueKeyRef(input.sourceSystem, "atendimento", "1"),
      issue_code: "ORPHAN_PARENT",
      severity: "blocking",
      reason: "Chamado sem pátio resolvido.",
    } });
    for (let replay = 0; replay < 2; replay++) {
      await repository.projectM09Foundation!(t, { ...input, actorUserId: user.id });
    }
    const resolved = await db.legacyImportIssue.findUniqueOrThrow({ where: { id: hold.id } });
    assert.equal(resolved.state, "resolved");
    assert.equal(resolved.resolved_by, user.id);
    assert.ok(resolved.resolved_at);
    assert.equal(await db.auditLog.count({ where: { tenant_id: t, action: "legacy_import.issue.decided", entity_id: hold.id } }), 1);
    assert.equal((await db.workOrder.findFirstOrThrow({ where: { tenant_id: t, code: "LEG-CHM-1" } })).id, call.id);

    const reloadBatch = await repository.createBatch(t, {
      sourceSnapshot: "synthetic-m09-corrected", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    const seedYardHold = (sourceKey: string) => db.legacyImportIssue.create({ data: {
      tenant_id: t,
      import_batch_id: batch.id,
      source_table: "atendimento",
      source_key_ref: legacyIssueKeyRef(input.sourceSystem, "atendimento", sourceKey),
      issue_code: "ORPHAN_PARENT",
      severity: "blocking",
      reason: "Chamado sem pátio resolvido.",
    } });
    const originalHold = await seedYardHold("2");
    const legacyHold = await seedYardHold("3");
    await seedMap("atendimento", "3", "WorkOrder", veiculoWorkOrder.id);
    const originalRow = projection.atendimentoRows[0]!;
    const reload = {
      ...input,
      importBatchId: reloadBatch.id,
      actorUserId: user.id,
      atendimentoRows: [{ ...originalRow, at_id: 2 }, { ...originalRow, at_id: 3 }],
    };
    assert.equal(await db.workOrder.count({ where: { tenant_id: t, code: "LEG-CHM-2" } }), 0);
    for (let replay = 0; replay < 2; replay++) {
      await repository.projectM09Foundation!(t, reload);
    }

    const createdCalls = await db.workOrder.findMany({ where: { tenant_id: t, code: "LEG-CHM-2" } });
    assert.deepEqual(createdCalls.map((order) => order.yard_id), [yard.id]);
    const originalDecision = await db.legacyImportIssue.findUniqueOrThrow({ where: { id: originalHold.id } });
    assert.equal(originalDecision.import_batch_id, batch.id);
    assert.equal(originalDecision.state, "resolved");
    assert.equal(originalDecision.resolved_by, user.id);
    assert.ok(originalDecision.resolved_at);
    const decisions = await db.auditLog.findMany({
      where: { tenant_id: t, action: "legacy_import.issue.decided", entity_id: { in: [originalHold.id, legacyHold.id] } },
    });
    assert.deepEqual(decisions.map((decision) => [decision.entity_id, decision.actor_user_id]), [[originalHold.id, user.id]]);

    const unchangedHold = await db.legacyImportIssue.findUniqueOrThrow({ where: { id: legacyHold.id } });
    assert.equal(unchangedHold.state, "open");
    assert.equal(unchangedHold.resolved_at, null);
    assert.equal((await db.workOrder.findUniqueOrThrow({ where: { id: veiculoWorkOrder.id } })).yard_id, null);

    const currentYard = await db.yard.create({ data: { tenant_id: t, branch_id: branch.id, name: `Pátio corrigido ${suffix}`, address: "Endereço sintético" } });
    const uop = await db.authorityUnit.findFirstOrThrow({ where: { tenant_id: t, kind: "UOP" } });
    await db.authorityUnit.update({ where: { id: uop.id }, data: { default_yard_id: currentYard.id, updated_by: user.id } });
    await repository.projectM09Foundation!(t, { ...input, actorUserId: user.id });
    const rebuilt = await db.authorityUnit.findUniqueOrThrow({ where: { id: uop.id } });
    assert.equal(rebuilt.default_yard_id, currentYard.id);
  });

  test("B-LEG-M09-01 D6: projeção persiste e repara a filial de reboque e motorista sem cruzar organização", async () => {
    const db = getAdmin();
    const repository = new PrismaLegacyImportRepository(db as unknown as PrismaClient);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const tenantA = await db.tenant.create({ data: { name: `M09 filial A ${suffix}`, slug: `leg-m09-fa-${suffix}` } });
    const tenantB = await db.tenant.create({ data: { name: `M09 filial B ${suffix}`, slug: `leg-m09-fb-${suffix}` } });
    const branchA1 = await db.branch.create({ data: { tenant_id: tenantA.id, name: `Filial A1 ${suffix}`, code: `FA1-${suffix}` } });
    const branchB = await db.branch.create({ data: { tenant_id: tenantB.id, name: `Filial B ${suffix}`, code: `FB-${suffix}` } });
    const supplierA = await db.supplier.create({ data: { tenant_id: tenantA.id, name: `Prestador A ${suffix}` } });
    const yardA = await db.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA1.id, name: `Patio A ${suffix}`, address: "Endereco sintatico" } });
    const userA1 = await db.user.create({ data: { tenant_id: tenantA.id, name: "Motorista A1 Sintetico", email: `ma1-${suffix}@example.invalid`, status: "active" } });
    const userA2 = await db.user.create({ data: { tenant_id: tenantA.id, name: "Motorista A2 Sintetico", email: `ma2-${suffix}@example.invalid`, status: "active" } });
    // B-CADASTROS-COMPLETOS (F7): cada guincheiro precisa de pátio único no alcance do usuário vinculado.
    await db.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: userA1.id, scope_type: "YARD", yard_id: yardA.id, created_by: userA1.id, updated_by: userA1.id } });
    await db.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: userA2.id, scope_type: "YARD", yard_id: yardA.id, created_by: userA2.id, updated_by: userA2.id } });
    const batch = await repository.createBatch(tenantA.id, {
      sourceSnapshot: "synthetic-m09-branch", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    await repository.putRecordMap(tenantA.id, {
      sourceSystem: "patio_legacy", sourceTable: "auto_socorro", sourceKey: "26", targetModel: "Supplier",
      targetId: supplierA.id, relationType: "1:1", importBatchId: batch.id,
    });
    await repository.putRecordMap(tenantA.id, {
      sourceSystem: "patio_legacy", sourceTable: "usuarios", sourceKey: "101", targetModel: "User",
      targetId: userA1.id, relationType: "1:1", importBatchId: batch.id,
    });
    await repository.putRecordMap(tenantA.id, {
      sourceSystem: "patio_legacy", sourceTable: "usuarios", sourceKey: "102", targetModel: "User",
      targetId: userA2.id, relationType: "1:1", importBatchId: batch.id,
    });
    for (const sourceKey of ["1", "2"]) {
      const person = await db.party.create({ data: { tenant_id: tenantA.id, kind: "PERSON", display_name: `Motorista ${sourceKey} Sintetico`, document_type: "NONE", document_key: null, identity_confidence: "PROVISIONAL" } });
      await repository.putRecordMap(tenantA.id, {
        sourceSystem: "patio_legacy", sourceTable: "motoristas", sourceKey, targetModel: "Party",
        targetId: person.id, relationType: "1:N", importBatchId: batch.id,
      });
    }
    const inventory = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m09.csv"), "utf8")
      .replace(/\r\n/g, "\n").trim().split("\n").slice(1)
      .map((line) => {
        const columns = line.split(";");
        return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
      });
    const input = {
      sourceSystem: "patio_legacy", importBatchId: batch.id, inventory,
      reboqueRows: [
        { rb_id: 1, rb_empresa: 8, rb_placa: "ABC1234", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" },
        { rb_id: 2, rb_empresa: 9, rb_placa: "DEF5678", rb_tipo: "Lança", rb_auto_socorro: 26, rb_apagado: "N" },
      ],
      motoristaRows: [
        { mt_id: 1, mt_empresa: 8, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "" },
        { mt_id: 2, mt_empresa: 9, mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "" },
      ],
      userRows: [
        { us_id: 101, us_motorista: 1 },
        { us_id: 102, us_motorista: 2 },
      ],
      sourceOrganizationMap: { "8": branchA1.id, "9": branchA1.id },
    };

    const first = await repository.projectM09Foundation!(tenantA.id, input);
    assert.equal(first.providerVehicles, 2);
    assert.equal(first.towDrivers, 2);
    assert.equal(first.held, 0);
    const maps = await db.legacyRecordMap.findMany({
      where: { tenant_id: tenantA.id, target_model: { in: ["ProviderVehicle", "TowDriver"] } },
      select: { source_table: true, source_key: true, target_id: true },
    });
    const targetByOrigin = new Map(maps.map((map) => [`${map.source_table}|${map.source_key}`, map.target_id]));
    const vehicles = await db.providerVehicle.findMany({
      where: { tenant_id: tenantA.id }, orderBy: { plate: "asc" }, select: { id: true, plate: true, branch_id: true },
    });
    const drivers = await db.towDriver.findMany({
      where: { tenant_id: tenantA.id }, select: { id: true, branch_id: true },
    });
    assert.deepEqual(vehicles.map(({ plate, branch_id }) => ({ plate, branch_id })), [
      { plate: "ABC1234", branch_id: branchA1.id },
      { plate: "DEF5678", branch_id: branchA1.id },
    ]);
    assert.equal(drivers.find((driver) => driver.id === targetByOrigin.get("motoristas|1"))?.branch_id, branchA1.id);
    assert.equal(drivers.find((driver) => driver.id === targetByOrigin.get("motoristas|2"))?.branch_id, branchA1.id);
    assert.equal(vehicles.some((vehicle) => vehicle.branch_id === branchB.id), false, "filial do tenant B nunca é projetada em A");

    const vehicle1Id = targetByOrigin.get("reboques|1")!;
    const driver1Id = targetByOrigin.get("motoristas|1")!;
    await db.providerVehicle.update({ where: { tenant_id_id: { tenant_id: tenantA.id, id: vehicle1Id } }, data: { branch_id: null } });
    await db.towDriver.update({ where: { tenant_id_id: { tenant_id: tenantA.id, id: driver1Id } }, data: { branch_id: null } });
    const second = await repository.projectM09Foundation!(tenantA.id, input);
    assert.deepEqual(second, first);
    assert.equal((await db.providerVehicle.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenantA.id, id: vehicle1Id } } })).branch_id, branchA1.id);
    assert.equal((await db.towDriver.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenantA.id, id: driver1Id } } })).branch_id, branchA1.id);
  });

  test("T-09i · CA-09 · projeção M09 vincula a filial na transação da primeira escrita", async () => {
    const db = getAdmin();
    const repository = new PrismaLegacyImportRepository(db as unknown as PrismaClient);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const tenant = await db.tenant.create({ data: { name: `M09 vinculo ${suffix}`, slug: `leg-m09-v-${suffix}` } });
    const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${suffix}`, code: `FV-${suffix}` } });
    const supplier = await db.supplier.create({ data: { tenant_id: tenant.id, name: `Prestador ${suffix}` } });
    const batch = await repository.createBatch(tenant.id, {
      sourceSnapshot: "synthetic-m09-binding", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    await repository.putRecordMap(tenant.id, {
      sourceSystem: "patio_legacy", sourceTable: "auto_socorro", sourceKey: "26", targetModel: "Supplier",
      targetId: supplier.id, relationType: "1:1", importBatchId: batch.id,
    });
    const inventory = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m09.csv"), "utf8")
      .replace(/\r\n/g, "\n").trim().split("\n").slice(1)
      .map((line) => {
        const columns = line.split(";");
        return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
      });
    const bound = () => db.$queryRawUnsafe<Array<{ branch_id: string }>>(
      "SELECT branch_id::text AS branch_id FROM legacy_import_tenant_branch_bindings WHERE tenant_id = $1::uuid", tenant.id,
    );
    assert.deepEqual(await bound(), []);
    const result = await repository.projectM09Foundation!(tenant.id, {
      sourceSystem: "patio_legacy", importBatchId: batch.id, inventory,
      reboqueRows: [{ rb_id: 1, rb_empresa: 8, rb_placa: "ABC1234", rb_tipo: "Rampa", rb_auto_socorro: 26, rb_apagado: "N" }],
      motoristaRows: [], userRows: [], sourceOrganizationMap: { "8": branch.id },
    });
    assert.equal(result.providerVehicles, 1);
    assert.deepEqual(await bound(), [{ branch_id: branch.id }]);
  });

  test("B-LEG-M09-01 D7: rollback de ensaio — todo prefixo falho reverte; corpo íntegro reaplica", async () => {
    const adminClient = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const databaseName = `${base}_m09_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    let drill: ReturnType<typeof createPrismaClient> | undefined;
    try {
      await adminClient.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const target = new URL(connectionString!);
      target.pathname = `/${databaseName}`;
      const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: target.toString() },
        stdio: "pipe",
        timeout: 900_000,
      });
      drill = createPrismaClient(target.toString());
      await dropLaterLetterCadastrosTables(drill);
      await removeM09Objects(drill);
      assert.deepEqual(await m09Objects(drill), { tables: 0, fks: 0 });

      const statements = bodyStatements();
      for (let prefix = 1; prefix <= statements.length; prefix += 1) {
        await assert.rejects(
          drill.$transaction([
            ...statements.slice(0, prefix).map((statement) => drill!.$executeRawUnsafe(statement)),
            drill.$executeRawUnsafe(`SELECT * FROM m09_prefix_failure_${prefix}`),
          ]),
        );
        assert.deepEqual(await m09Objects(drill), { tables: 0, fks: 0 }, `prefixo ${prefix}`);
      }
      await drill.$transaction(statements.map((statement) => drill!.$executeRawUnsafe(statement)));
      assert.deepEqual(await m09Objects(drill), { tables: 3, fks: 2 });
    } finally {
      await drill?.$disconnect();
      await adminClient.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await adminClient.$disconnect();
    }
  });
}

async function dropLaterLetterCadastrosTables(db: ReturnType<typeof createPrismaClient>): Promise<void> {
  // B-LEG-M08-05C é posterior ao M09-01 e suas FKs para authority_units não pertencem ao drill histórico.
  await db.$transaction([
    db.$executeRawUnsafe('DROP TABLE IF EXISTS "official_authority_seals"'),
    db.$executeRawUnsafe('DROP TABLE IF EXISTS "official_signatories"'),
  ]);
}

async function removeM09Objects(db: ReturnType<typeof createPrismaClient>): Promise<void> {
  // B-LEG-M09-06 é posterior ao M09-01 e sua FK para tow_drivers não pertence ao drill histórico.
  await db.$executeRawUnsafe('ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_tenant_id_tow_driver_id_fkey"');
  await db.$executeRawUnsafe('DROP TABLE "tow_drivers"');
  // B-LEG-M01-06a é posterior ao M09-01 e sua FK para provider_vehicles não pertence ao drill histórico.
  await db.$executeRawUnsafe('ALTER TABLE "impound_releases" DROP CONSTRAINT "impound_releases_tenant_id_carrier_vehicle_id_fkey"');
  await db.$executeRawUnsafe('DROP TABLE "provider_vehicles"');
  // B-LEG-M09-04a é posterior ao M09-01 e sua FK para authority_units não pertence ao drill histórico.
  await db.$executeRawUnsafe('ALTER TABLE "authority_removal_requests" DROP CONSTRAINT "authority_removal_requests_tenant_id_authority_unit_id_fkey"');
  await db.$executeRawUnsafe('ALTER TABLE "authority_credentials" DROP CONSTRAINT "authority_credentials_tenant_id_authority_unit_id_fkey"');
  await db.$executeRawUnsafe('ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_tenant_id_authority_unit_id_fkey"');
  // A unidade do processo é posterior ao M09-01 e sua FK para authority_units não pertence ao drill histórico.
  await db.$executeRawUnsafe('ALTER TABLE "impound_processes" DROP CONSTRAINT "impound_processes_tenant_id_authority_unit_id_fkey"');
  // B-LEG-M09-04b adicionou o vínculo depois do M09-01.
  await db.$executeRawUnsafe('DROP TABLE "authority_unit_yards"');
  await db.$executeRawUnsafe('DROP TABLE "authority_units"');
  await db.$executeRawUnsafe('ALTER TABLE "authority_credentials" DROP COLUMN "registration_number", DROP COLUMN "functional_card", DROP COLUMN "agent_name", DROP COLUMN "authority_unit_id"');
  await db.$executeRawUnsafe('ALTER TABLE "work_orders" DROP COLUMN "removal_reason", DROP COLUMN "occurrence_type", DROP COLUMN "removal_requested_at", DROP COLUMN "tow_km_to_delivery", DROP COLUMN "authority_unit_id"');
}

async function m09Objects(db: ReturnType<typeof createPrismaClient>): Promise<{ tables: number; fks: number }> {
  const [row] = await db.$queryRawUnsafe<Array<{ tables: number; fks: number }>>(`
    SELECT
      (SELECT count(*)::int FROM pg_class WHERE relkind='r' AND relname IN ('authority_units','provider_vehicles','tow_drivers')) AS tables,
      (SELECT count(*)::int FROM pg_constraint WHERE contype='f' AND conname IN (
        'authority_credentials_tenant_id_authority_unit_id_fkey','work_orders_tenant_id_authority_unit_id_fkey')) AS fks`);
  return { tables: row!.tables, fks: row!.fks };
}