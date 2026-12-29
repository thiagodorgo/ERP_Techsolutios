import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { createPrismaLegacyImportRepositoryWithYards } from "../src/modules/legacy-import/importers/yard-persistence.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { LEGACY_USER_COLUMNS, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

test("T-18-db · CA-F10-4: usuário entra com alcance explícito, perfil e origem legada", async (t) => {
  assert.ok(process.env.DATABASE_URL, "T-18 exige PostgreSQL migrado");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const slug = `virada-usuarios-${randomUUID()}`;
  const tenant = await db.tenant.create({ data: { slug, name: "Virada de usuários" } });
  const where = { tenant_id: tenant.id };
  const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(db, tenant.id, work);
  t.after(async () => {
    try {
      await inTenant(async (tx) => {
        await tx.legacyImportIssue.deleteMany({ where });
        await tx.legacyRecordMap.deleteMany({ where });
        await tx.auditLog.deleteMany({ where });
        await tx.historicalRecord.deleteMany({ where });
        await tx.legacyImportBatch.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.userAccessScope.deleteMany({ where });
        await tx.yard.deleteMany({ where });
        await tx.yardGroup.deleteMany({ where });
        await tx.financialAccount.deleteMany({ where });
        await tx.legacyImportTenantBranchBinding.deleteMany({ where });
        await tx.branch.deleteMany({ where });
        await tx.user.deleteMany({ where });
      });
      await db.tenant.delete({ where: { id: tenant.id } });
    } finally {
      await db.$disconnect();
    }
  });

  const { actor, branch, group, firstAccount, secondAccount } = await inTenant(async (tx) => {
    const branch = await tx.branch.create({ data: { ...where, code: "F01", name: "Filial", kind: "FILIAL" } });
    const group = await tx.yardGroup.create({ data: { ...where, name: "Grupo" } });
    const firstAccount = await tx.financialAccount.create({ data: { ...where, name: "Conta A" } });
    const secondAccount = await tx.financialAccount.create({ data: { ...where, name: "Conta B" } });
    const actor = await tx.user.create({ data: { ...where, name: "Operador", email: `${slug}@example.invalid`, status: "active" } });
    await tx.userAccessScope.create({ data: {
      ...where, user_id: actor.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id,
    } });
    return { actor, branch, group, firstAccount, secondAccount };
  });

  const blank = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  const user = (key: string, reach: Partial<LegacyUserRow>): LegacyUserRow => ({
    ...blank, us_id: key, us_nome: "Pessoa sintética", us_email: `legado-${key}@example.invalid`,
    us_empresa: "10", us_empresa_acesso: "10", us_status: "S", us_nivel: "P1", ...reach,
  });
  const users = [
    user("1", { us_setor: "20" }),
    user("2", { us_patio: "0", us_setor: "20" }),
    user("3", { us_patio: "7", us_email: "inválido" }),
    user("4", { us_patio: "0" }),
    user("5", { us_patio: "7", us_nivel: "NÃO-APROVADO" }),
    user("6", { us_patio: "7", us_email: actor.email }),
  ];
  const patios = [
    { pa_id: "007", pa_empresa: "10", pa_descricao: "Pátio A", pa_endereco: "Rua A", pa_apagado: "N" },
    { pa_id: "008", pa_empresa: "20", pa_descricao: "Pátio B", pa_endereco: "Rua B", pa_apagado: "N" },
  ];
  const tables = [
    { name: "patios", keyColumns: ["pa_id"], rows: patios },
    { name: "usuarios", keyColumns: ["us_id"], rows: users },
  ];
  const criteria = { yardGroupId: group.id, cityIbgeCode: "3550308", zipCode: "01001-000", timezone: "America/Sao_Paulo" };
  const input: RunLegacyImportInput = {
    tenantId: tenant.id, actorUserId: actor.id, sourceSystem: "patio_legacy", sourceSnapshot: slug,
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
    sourceOrganizationMapVersion: "aprovado-v1", sourceOrganizationMap: { "10": branch.id, "20": branch.id },
    tables, manifest: { patios: patios.length, usuarios: users.length },
    columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]!).map((column) => ({
      table: name, column, itemId: column, description: column, usage: "", destination: "historical_record",
    }))),
    yardProjection: { criteriaByCompany: new Map([
      ["10", { ...criteria, financialAccountId: firstAccount.id }],
      ["20", { ...criteria, financialAccountId: secondAccount.id }],
    ]) },
    userProjection: {
      cutoverAt: new Date("2026-12-27T12:00:00Z"),
      businessTimeZone: "America/Sao_Paulo",
      profileMap: syntheticLegacyProfileMap([{ legacyProfileKey: "P1", categories: "CONS" }]),
      activityByUser: new Map(users.map(({ us_id }) => [String(us_id), {
        occurredAt: new Date("2026-12-26T12:00:00Z"), sourceRef: `evento-${us_id}`, unambiguous: true,
      }])),
      yardLegacyIdsBySector: new Map([["20", ["7", "8"]]]),
      chosenYardLegacyIdsByUser: new Map([["2", ["7"]]]),
    },
  };

  const runner = new LegacyImportBatchRunner(createPrismaLegacyImportRepositoryWithYards(db));
  await runner.run({ ...input, targetYardLegacyId: "8" }, undefined, { tables: ["patios"] });
  const scopeFailure = new Error("falha injetada na gravação do alcance");
  const faultedPrisma = db.$extends({
    query: {
      userAccessScope: {
        async createMany({ args, query }) {
          await query(args);
          throw scopeFailure;
        },
      },
    },
  });
  const faultedRunner = new LegacyImportBatchRunner(
    createPrismaLegacyImportRepositoryWithYards(faultedPrisma as unknown as PrismaClient),
  );
  await assert.rejects(faultedRunner.run({ ...input, targetYardLegacyId: "7" }), { message: scopeFailure.message });
  const failedBatch = await inTenant(async (tx) => {
    assert.equal(await tx.user.count({ where }), 1);
    assert.equal(await tx.userAccessScope.count({ where: { ...where, user_id: { not: actor.id } } }), 0);
    assert.equal(await tx.userRoleAssignment.count({ where }), 0);
    assert.equal(await tx.legacyRecordMap.count({ where: { ...where, source_table: "usuarios" } }), 0);
    assert.equal(await tx.historicalRecord.count({ where: { ...where, source_table: "usuarios" } }), 0);
    return tx.legacyImportBatch.findFirstOrThrow({
      where: { ...where, target_yard_legacy_id: "7", state: "failed" },
      select: { id: true },
    });
  });

  const batch = await runner.run({ ...input, targetYardLegacyId: "7", existingBatchId: failedBatch.id });
  const readState = () => inTenant(async (tx) => ({
    users: await tx.user.findMany({
      where: { ...where, id: { not: actor.id } }, orderBy: { email: "asc" },
      select: { email: true, tenant_id: true, status: true, personal_data_origin: true, personal_data_clock_started_at: true,
        access_scopes: { select: { scope_type: true, yard_id: true }, orderBy: { yard_id: "asc" } },
        role_assignments: { select: { role: { select: { key: true } } } } },
    }),
    yards: await tx.yard.findMany({ where, orderBy: { name: "asc" }, select: { id: true } }),
    holds: await tx.legacyImportIssue.findMany({
      where: { ...where, source_table: "usuarios" }, orderBy: { source_key_ref: "asc" },
      select: { id: true, source_key_ref: true, issue_code: true, state: true, reason: true },
    }),
    existingActor: await tx.user.findUniqueOrThrow({ where: { tenant_id_id: { ...where, id: actor.id } } }),
    invitations: await tx.userInvitation.count({ where }),
    mappings: await tx.legacyRecordMap.count({ where: { ...where, source_table: "usuarios", target_model: "User" } }),
  }));
  const state = await readState();
  const [firstYard, secondYard] = state.yards;
  assert.ok(firstYard && secondYard);
  assert.equal(state.yards.length, 2);
  assert.deepEqual(state.users.map(({ email, tenant_id, status, personal_data_origin, personal_data_clock_started_at, access_scopes, role_assignments }) => [
    email, tenant_id, status, personal_data_origin, personal_data_clock_started_at,
    access_scopes.map(({ scope_type, yard_id }) => [scope_type, yard_id]), role_assignments.map(({ role }) => role.key),
  ]), [
    ["legado-1@example.invalid", tenant.id, "inactive", "legacy", null,
      [firstYard.id, secondYard.id].sort().map((id) => ["YARD", id]), ["legacy_consultation"]],
    ["legado-2@example.invalid", tenant.id, "inactive", "legacy", null, [["YARD", firstYard.id]], ["legacy_consultation"]],
  ]);
  assert.deepEqual(new Map(state.holds.map((issue) => [issue.source_key_ref, [issue.issue_code, issue.state, issue.reason]])),
    new Map([["3", "email_invalid"], ["4", "operational_scope_unresolved"], ["5", "permission_mapping_unresolved"],
      ["6", "email_conflicts_with_current_user"]]
      .map(([key, reason]) => [legacyIssueKeyRef("patio_legacy", "usuarios", key!), ["hold_missing_criteria", "open", reason]])));
  assert.deepEqual(state.existingActor, actor);
  assert.deepEqual((batch.checkpoint as { users: Record<string, unknown> }).users["6"],
    { kind: "held", reason: "email_conflicts_with_current_user" });
  assert.equal(state.invitations, 0);
  assert.equal(state.mappings, 2);

  const replay = await runner.run({ ...input, targetYardLegacyId: "7", existingBatchId: batch.id });
  assert.deepEqual(replay.checkpoint, batch.checkpoint);
  assert.deepEqual(await readState(), state);

  const repeated = await runner.run({ ...input, targetYardLegacyId: "7" });
  assert.notEqual(repeated.id, batch.id);
  assert.deepEqual(await readState(), state);
});
