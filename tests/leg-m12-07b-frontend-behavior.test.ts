import assert from "node:assert/strict";
import test from "node:test";

import { adaptFinancialInstitutionList } from "../frontend/src/modules/registry/financial-institutions/financial-institutions.adapter";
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
