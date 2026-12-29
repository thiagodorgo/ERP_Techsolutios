// B-LEG-IMPRESSOS-F2d (P-F2-1 = A) — o passo da carga do legado que preenche o modelo do termo, com linhas reais e sob
// papel sem bypass de RLS.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { RlsPrismaBranchRepository } from "../src/modules/branches/branch-prisma.repository.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { assertLegacyImportBranch } from "../src/modules/legacy-import/legacy-import-branch-binding.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_IMPORT_SCOPES } from "../src/modules/legacy-import/legacy-import.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertYardFixturePhase, historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";

const url = process.env.DATABASE_URL;
const A = "00000613-0004-4000-8000-000000000001";
const B = "00000613-0004-4000-8000-000000000002";
const IDS = [A, B];

if (!url) {
  test("F2d importação exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let repository: PrismaLegacyImportRepository;
  const branches: Record<"f1" | "f2" | "outra", string> = { f1: "", f2: "", outra: "" };

  async function clearOwn(): Promise<void> {
    const where = { tenant_id: { in: IDS } };
    await admin.legacyImportIssue.deleteMany({ where });
    await admin.legacyRecordMap.deleteMany({ where });
    await admin.legacyImportBatch.deleteMany({ where });
    await admin.yard.deleteMany({ where });
    await admin.branch.deleteMany({ where });
    await admin.tenant.deleteMany({ where: { id: { in: IDS } } });
  }

  const newBatch = () => repository.createBatch(A, {
    sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
  });
  const state = async () => ({
    branches: await admin.branch.findMany({ where: { tenant_id: { in: IDS } }, select: { code: true, term_template: true, updated_at: true }, orderBy: { code: "asc" } }),
    yards: await admin.yard.findMany({ where: { tenant_id: { in: IDS } }, select: { name: true, term_template: true, updated_at: true }, orderBy: { name: "asc" } }),
  });
  const templates = (rows: readonly { term_template: string }[], key: "code" | "name") =>
    Object.fromEntries(rows.map((row) => [(row as unknown as Record<string, string>)[key], row.term_template]));

  before(async () => {
    await clearOwn();
    for (const [index, id] of IDS.entries()) {
      await admin.tenant.create({ data: { id, name: `Organização fictícia ${index}`, slug: `leg-imp-f2-0004-${"ab"[index]}` } });
    }
    const branch = async (tenantId: string, code: string) => (await admin.branch.create({ data: { tenant_id: tenantId, name: `Filial ${code}`, code } })).id;
    branches.f1 = await branch(A, "F1");
    branches.f2 = await branch(A, "F2");
    branches.outra = await branch(B, "OUTRA");
    role = await createEphemeralRole(admin, url);
    repository = new PrismaLegacyImportRepository(role.client);
    const batch = await newBatch();
    for (const [key, name, branchId] of [["10", "sem filial, empresa 2", null], ["11", "com filial, empresa 2", branches.f1], ["12", "sem filial, empresa 1", null]] as const) {
      const yard = historicalYardFixture && branchId === null
        ? (await admin.$queryRaw<Array<{ id: string }>>`
          INSERT INTO yards (tenant_id, name, address)
          VALUES (${A}::uuid, ${name}, 'Rua fictícia') RETURNING id
        `)[0]!
        : await admin.yard.create({ data: { tenant_id: A, branch_id: branchId ?? branches.f2, name, address: "Rua fictícia" } });
      await admin.legacyRecordMap.create({ data: {
        tenant_id: A, source_system: "legado-teste", source_table: "patios", source_key: key, source_key_normalized: key,
        target_model: "Yard", target_id: yard.id, relation_type: "1:1", import_batch_id: batch.id,
      } });
    }
  });

  after(async () => {
    try { if (role) await role.drop(); await clearOwn(); }
    finally { await admin.$disconnect(); }
  });

  const patioRows = [{ pa_id: 10, pa_empresa: 2 }, { pa_id: 11, pa_empresa: "2" }, { pa_id: 12, pa_empresa: 1 }, { pa_id: 99, pa_empresa: 2 }];

  test("T-F2d-db-03: filial de outra organização é recusada antes da escrita e nenhuma filial muda", async () => {
    const before = await state();
    await assert.rejects(assertLegacyImportBranch(repository, A, { "2": branches.outra }), /legacy_import_branch_outside_tenant:2/);
    // Defesa do próprio passo: chamado direto com a filial alheia, ele não a alcança.
    const batch = await newBatch();
    await repository.projectTermTemplates(A, { sourceSystem: "legado-teste", importBatchId: batch.id, sourceOrganizationMap: { "2": branches.outra }, patioRows: [] });
    assert.deepEqual(await state(), before);
  });

  test("T-F2d-07 com banco: filial de duas empresas fica no termo comum e entra uma vez na espera", async () => {
    const before = await state();
    const batch = await newBatch();
    for (let run = 0; run < 2; run += 1) {
      await repository.projectTermTemplates(A, { sourceSystem: "legado-teste", importBatchId: batch.id, sourceOrganizationMap: { "1": branches.f1, "2": branches.f1 }, patioRows: [] });
    }
    assert.deepEqual(await state(), before);
    const issues = await admin.legacyImportIssue.findMany({ where: { tenant_id: A, import_batch_id: batch.id } });
    assert.deepEqual(issues.map((issue) => [issue.source_table, issue.issue_code]), [["empresas", "hold_missing_criteria"]]);
    assert.match(issues[0]!.reason, /mais de uma empresa/);
  });

  test("T-F2d-D7-db: editar PRF para DEFAULT preserva a filial nos dois reprocessos", async () => {
    const { id: branchId } = await admin.branch.create({ data: { tenant_id: A, name: "Filial D7", code: "D7" } });
    try {
      assert.ok(role);
      const registry = new RlsPrismaBranchRepository(role.client);
      const batch = await newBatch();
      const input = { sourceSystem: "legado-teste", importBatchId: batch.id, sourceOrganizationMap: { "2": branchId }, patioRows: [] };

      await repository.projectTermTemplates(A, input);
      assert.equal((await registry.findById(A, branchId))?.termTemplate, "PRF");
      assert.equal((await registry.update({ tenantId: A, branchId, termTemplate: "DEFAULT" }))?.termTemplate, "DEFAULT");
      const edited = await state();
      for (const run of [1, 2]) {
        await repository.projectTermTemplates(A, input);
        assert.deepEqual(await state(), edited, `reprocesso ${run} após edição da filial`);
      }
    } finally {
      await admin.branch.delete({ where: { id: branchId } });
    }
  });

  test("T-F2d-db-02: marca a filial da empresa 2 e o pátio sem filial; repetir o lote não muda nada", async (t) => {
    if (!historicalYardFixture) {
      t.diagnostic(await runHistoricalYardFixture(url, import.meta.url));
      return;
    }
    await assertYardFixturePhase(admin);
    const batch = await newBatch();
    const input = { sourceSystem: "legado-teste", importBatchId: batch.id, sourceOrganizationMap: { "1": branches.f1, "2": branches.f2 }, patioRows };
    await repository.projectTermTemplates(A, input);
    const first = await state();
    assert.deepEqual(templates(first.branches, "code"), { F1: "DEFAULT", F2: "PRF", OUTRA: "DEFAULT" });
    assert.deepEqual(templates(first.yards, "name"), {
      "com filial, empresa 2": "DEFAULT", "sem filial, empresa 1": "DEFAULT", "sem filial, empresa 2": "PRF",
    });
    await repository.projectTermTemplates(A, input);
    assert.deepEqual(await state(), first, "a segunda rodada não grava em nenhuma linha");

    assert.ok(role);
    const registry = new RlsPrismaYardRepository(role.client);
    const yard = await admin.yard.findFirstOrThrow({ where: { tenant_id: A, name: "sem filial, empresa 2" } });
    assert.equal((await registry.updateYard({ tenantId: A, yardId: yard.id, termTemplate: "DEFAULT" }))?.termTemplate, "DEFAULT");
    const edited = await state();
    for (const run of [1, 2]) {
      await repository.projectTermTemplates(A, input);
      assert.deepEqual(await state(), edited, `reprocesso ${run} após edição do pátio sem filial`);
    }
  });

  if (historicalYardFixture) {
    test("T-F2d-D7-db: primeira carga trata NULL e FALSE como não escolhidos e preserva TRUE", async (t) => {
      await assertYardFixturePhase(admin);
      const yard = await admin.yard.findFirstOrThrow({ where: { tenant_id: A, name: "sem filial, empresa 2" } });
      const input = {
        sourceSystem: "legado-teste",
        importBatchId: (await newBatch()).id,
        sourceOrganizationMap: { "2": branches.f2 },
        patioRows: [{ pa_id: 10, pa_empresa: 2 }],
      };
      for (const marker of [null, false, true]) {
        await t.test(`filial e pátio com marcador ${marker}`, async () => {
          const seed = { term_template: "DEFAULT", term_template_user_selected: marker };
          await admin.branch.update({ where: { id: branches.f2 }, data: seed });
          await admin.yard.update({ where: { id: yard.id }, data: seed });
          await repository.projectTermTemplates(A, input);
          const select = { term_template: true, term_template_user_selected: true };
          const branch = await admin.branch.findUniqueOrThrow({ where: { id: branches.f2 }, select });
          const updatedYard = await admin.yard.findUniqueOrThrow({ where: { id: yard.id }, select });
          const expected = { ...seed, term_template: marker === true ? "DEFAULT" : "PRF" };
          assert.deepEqual([branch, updatedYard], [expected, expected], "filial e pátio, nessa ordem");
        });
      }
    });
  }
}
