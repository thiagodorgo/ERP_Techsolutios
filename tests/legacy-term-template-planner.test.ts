// B-LEG-IMPRESSOS-F2d (P-F2-1 = A) — regra pura: quem recebe o modelo da PRF na carga do legado.
import assert from "node:assert/strict";
import test from "node:test";

import { planLegacyTermTemplates } from "../src/modules/legacy-import/importers/term-template.js";

const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";

test("T-F2d-06: só a filial da empresa antiga 2 recebe o modelo da PRF; o código é texto aparado", () => {
  assert.deepEqual(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "2": F2 }, patioRows: [] }), {
    prfBranchId: F2, prfYardSourceKeys: [], held: [],
  });
  assert.equal(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, " 2 ": F2 }, patioRows: [] }).prfBranchId, F2);
  assert.equal(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "02": F2 }, patioRows: [] }).prfBranchId, null);
  const { prfYardSourceKeys } = planLegacyTermTemplates({
    sourceOrganizationMap: { "1": F1, "2": F2 },
    patioRows: [{ pa_id: 10, pa_empresa: 2 }, { pa_id: "11", pa_empresa: " 2 " }, { pa_id: 12, pa_empresa: "02" }],
  });
  assert.deepEqual(prfYardSourceKeys, ["10", "11"]);
});

test("T-F2d-07: filial que recebe duas empresas antigas não é marcada e vai para a espera", () => {
  for (const shared of [F1, F1.toUpperCase()]) {
    const plan = planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "2": shared }, patioRows: [] });
    assert.equal(plan.prfBranchId, null);
    assert.deepEqual(plan.held, [{ sourceTable: "empresas", sourceKey: "2", reason: "term_template_branch_shared" }]);
  }
});

test("T-F2d-08: sem o código 2 no de-para nada é marcado; pátio só é candidato pela empresa 2", () => {
  const patioRows = [{ pa_id: 10, pa_empresa: 2 }, { pa_id: 11, pa_empresa: 1 }, { pa_id: null, pa_empresa: 2 }, { pa_id: 10, pa_empresa: 2 }];
  assert.deepEqual(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1 }, patioRows }), {
    prfBranchId: null, prfYardSourceKeys: [],
    held: [{ sourceTable: "empresas", sourceKey: "2", reason: "term_template_company_unmapped" }],
  });
  assert.deepEqual(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "2": F2 }, patioRows }).prfYardSourceKeys, ["10"]);
});

type BranchFilter = Record<string, unknown> & { OR?: BranchFilter[] };

function matchesBranch(row: Record<string, unknown>, { OR, ...fields }: BranchFilter): boolean {
  return Object.entries(fields).every(([key, value]) => row[key] === value) &&
    (OR === undefined || OR.some((alternative) => matchesBranch(row, alternative)));
}

test("T-F2d-D7 memória: editar PRF para DEFAULT preserva a filial nos dois reprocessos", async () => {
  const [{ PrismaLegacyImportRepository }, { PrismaBranchRepository }] = await Promise.all([
    import("../src/modules/legacy-import/legacy-import-prisma.repository.js"),
    import("../src/modules/branches/branch-prisma.repository.js"),
  ]);
  const tenantId = "00000000-0000-4000-8000-00000000f2d7";
  const row: Record<string, unknown> = {
    tenant_id: tenantId, id: F2, term_template: "DEFAULT", term_template_user_selected: false, letterhead_geometry: null,
  };
  let writes = 0;
  const matches = (where: BranchFilter) => matchesBranch(row, where);
  const tx = {
    $executeRaw: async () => 1,
    branch: {
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        writes++;
        return { count: 1 };
      },
      updateManyAndReturn: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!matches(where)) return [];
        return [Object.assign(row, data)];
      },
    },
  };
  const client = { $transaction: async (work: (executor: typeof tx) => unknown) => work(tx) };
  const importer = new PrismaLegacyImportRepository(client as never);
  const registry = new PrismaBranchRepository(tx as never);
  const input = { sourceSystem: "legado-teste", importBatchId: F1, sourceOrganizationMap: { "2": F2 }, patioRows: [] };
  await registry.update({ tenantId, branchId: F2, name: "Filial atualizada" });
  await importer.projectTermTemplates(tenantId, input);
  assert.equal(row.term_template, "PRF");
  assert.equal((await registry.update({ tenantId, branchId: F2, termTemplate: "DEFAULT" }))?.termTemplate, "DEFAULT");
  for (const run of [1, 2]) {
    await importer.projectTermTemplates(tenantId, input);
    assert.equal(row.term_template, "DEFAULT", `reprocesso ${run}`);
    assert.equal(writes, 1, `nenhuma nova escrita no reprocesso ${run}`);
  }
});

test("T-F2d-D7 memória: a carga respeita os três estados do marcador", async (t) => {
  const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
  const tenantId = "00000000-0000-4000-8000-00000000f2d7";
  const input = {
    sourceSystem: "legado-teste",
    importBatchId: F1,
    sourceOrganizationMap: { "2": F2 },
    patioRows: [{ pa_id: 10, pa_empresa: 2 }],
  };

  for (const marker of [null, false, true]) {
    for (const target of ["filial", "pátio"]) {
      await t.test(`${target} com marcador ${marker}`, async () => {
        const row = { tenant_id: tenantId, id: F2, term_template: "DEFAULT", term_template_user_selected: marker };
        const tx = {
          branch: {
            updateMany: async ({ where, data }: { where: BranchFilter; data: object }) => {
              if (target === "filial" && matchesBranch(row, where)) Object.assign(row, data);
            },
          },
          legacyRecordMap: {
            findMany: async () => target === "pátio" ? [{ target_id: F2 }] : [],
          },
          $executeRaw: async (strings: TemplateStringsArray, model: string) => {
            const sql = strings.join("?");
            if (!sql.includes('UPDATE "yards"')) return 0;
            // Interpreta apenas o predicado do marcador. O teste -db executa o SQL completo.
            const predicate = /"term_template_user_selected"\s+IS\s+(FALSE|NOT TRUE)\b/.exec(sql)?.[1];
            if (predicate === "FALSE" ? marker !== false : predicate === "NOT TRUE" && marker === true) return 0;
            row.term_template = model;
            return 1;
          },
        };
        const client = { $transaction: async (work: (executor: typeof tx) => unknown) => work(tx) };
        await new PrismaLegacyImportRepository(client as never).projectTermTemplates(tenantId, input);
        assert.equal(row.term_template, marker === true ? "DEFAULT" : "PRF");
      });
    }
  }
});
