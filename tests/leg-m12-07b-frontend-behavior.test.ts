import assert from "node:assert/strict";
import test from "node:test";

import {
  adaptFinancialInstitutionList,
  findSimilarFinancialInstitutions,
  searchFinancialInstitutionsForProcess,
} from "../frontend/src/modules/registry/financial-institutions/financial-institutions.adapter";
import type { FinancialInstitutionItem } from "../frontend/src/modules/registry/financial-institutions/financial-institutions.types";
import { buildProcessListFilters } from "../frontend/src/modules/patios/processes/processes.list";

test("B-LEG-M12-07b adapta os dados reais exigidos pela lista de financeiras", () => {
  const result = adaptFinancialInstitutionList({
    data: {
      items: [
        {
          id: "financial-institution-1",
          name: "Financeira Exemplo",
          isActive: true,
          aliases: ["Banco Exemplo"],
          isGlobal: true,
          processCount: 4,
          createdByName: "Pessoa responsável",
          createdAt: "2026-12-04T12:00:00.000Z",
        },
      ],
    },
  });

  assert.deepEqual(result, [
    {
      id: "financial-institution-1",
      name: "Financeira Exemplo",
      isActive: true,
      aliases: ["Banco Exemplo"],
      isGlobal: true,
      processCount: 4,
      createdByName: "Pessoa responsável",
      createdAt: "2026-12-04T12:00:00.000Z",
      updatedAt: undefined,
    },
  ]);
});

test("B-LEG-M12-07b envia financeira e condição financiada ao filtro do produto", () => {
  const filters = buildProcessListFilters({
    queue: "all",
    status: "all",
    yardId: "",
    vehicleTypeId: "",
    financialInstitutionId: "financial-institution-1",
    financed: true,
    search: "",
    authority: "",
    periodStart: "",
    periodEnd: "",
    sort: null,
    page: 2,
    pageSize: 25,
  });

  assert.equal(filters.financialInstitutionId, "financial-institution-1");
  assert.equal(filters.financed, true);
  assert.equal(filters.offset, 25);
});

const catalog: FinancialInstitutionItem[] = [
  { id: "fin-a", name: "Banco Alfa Financiamentos", isActive: true, aliases: ["Alfa Financ."], isGlobal: true, processCount: 3, createdByName: null, createdAt: "" },
  { id: "fin-b", name: "Crédito Horizonte", isActive: true, aliases: [], isGlobal: false, processCount: 0, createdByName: null, createdAt: "" },
  { id: "fin-c", name: "Financeira Antiga", isActive: false, aliases: [], isGlobal: false, processCount: 0, createdByName: null, createdAt: "" },
];

test("B-LEG-M12-07b avisa nome parecido pelo nome ou por outro nome, sem acento nem caixa (t1-07)", () => {
  assert.deepEqual(findSimilarFinancialInstitutions(catalog, "alfa financ").map((item) => item.id), ["fin-a"]);
  assert.deepEqual(findSimilarFinancialInstitutions(catalog, "CREDITO horizonte s.a.").map((item) => item.id), ["fin-b"]);
  assert.deepEqual(findSimilarFinancialInstitutions(catalog, "al"), [], "menos de 3 letras não avisa");
  assert.deepEqual(findSimilarFinancialInstitutions(catalog, "Banco Alfa Financiamentos", "fin-a"), [], "na edição não se compara consigo");
});

test("B-LEG-M12-07b escolhe a financeira do processo com busca e só oferece incluir nome novo (t1-08/t1-09)", () => {
  const all = searchFinancialInstitutionsForProcess(catalog, "", null);
  assert.deepEqual(all.matches.map((item) => item.id), ["fin-a", "fin-b"], "inativa fica fora da escolha");
  assert.equal(all.canInclude, false, "sem texto não há o que incluir");

  const byAlias = searchFinancialInstitutionsForProcess(catalog, "alfa fin", null);
  assert.deepEqual(byAlias.matches.map((item) => item.id), ["fin-a"]);
  assert.equal(byAlias.canInclude, true);

  const exact = searchFinancialInstitutionsForProcess(catalog, "credito HORIZONTE", null);
  assert.equal(exact.canInclude, false, "nome igual a um existente não vira duplicata");
  assert.equal(searchFinancialInstitutionsForProcess(catalog, "Financeira Antiga", null).canInclude, false, "inativa com o mesmo nome também barra");

  assert.deepEqual(searchFinancialInstitutionsForProcess(catalog, "", "fin-c").matches.map((item) => item.id), ["fin-a", "fin-b", "fin-c"], "a já escolhida continua visível mesmo inativa");
});
