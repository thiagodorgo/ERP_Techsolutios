// B-SEG-ROTAS-ESCOPO-PATIO (F2), em memória — a leitura de GET /api/v1/fiscal/configuration passa pelo recorte de pátio.
//
//   T-F04 · FiscalController.list usa listConfigurationForActor: requisição falsa com `tenantContext` e serviço cujo
//           autorizador falso implementa accessibleYardIds devolvendo só o pátio A → a regra YARD de B não sai;
//   T-F05 · fail-closed: autorizador SEM accessibleYardIds esconde toda regra YARD; com o método, só os pátios devolvidos.
//
// Os casos -db (T-F01 a T-F03, T-F06 a T-F08) estão em tests/b-seg-rotas-fiscal-config-patio-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Request } from "express";

import { FiscalController } from "../src/modules/fiscal/fiscal.controller.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { DenyFiscalYardAuthorizer, FiscalService, type FiscalYardAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { parseServiceClassification, parseTaxRule } from "../src/modules/fiscal/fiscal.validators.js";

const tenantId = randomUUID();
const userId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const actor: FiscalActor = { tenantId, userId, roles: ["manager"], permissions: ["fiscal_documents:read", "fiscal_config:manage"] };

async function repositoryWithRules(): Promise<InMemoryFiscalRepository> {
  const repository = new InMemoryFiscalRepository();
  for (const yardId of [yardA, yardB]) {
    await repository.createTaxRule({
      tenantId,
      createdBy: userId,
      ...parseTaxRule({ scopeType: "YARD", yardId, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1", source: "Lei", effectiveFrom: "2026-01-01" }),
    });
  }
  await repository.createServiceClassification({
    tenantId,
    createdBy: userId,
    ...parseServiceClassification({ serviceCode: "REMOCAO", description: "Remoção de veículo", allBranches: true, effectiveFrom: "2026-01-01" }),
  });
  return repository;
}

/** Autorizador falso: a escrita não interessa aqui; a leitura devolve só os pátios dados. */
function onlyYards(...allowed: string[]): FiscalYardAuthorizer {
  return {
    async assertAccess() {},
    async resolveAccessScope() {
      return { organizationWide: false, branchIds: new Set(), yardIds: new Set(allowed), teamIds: new Set(), authorityIds: new Set() };
    },
    async accessibleYardIds(_actor, yardIds) {
      return new Set(yardIds.filter((yardId) => allowed.includes(yardId)));
    },
  };
}

test("SEG-ROTAS F04 · FiscalController.list usa o recorte: a regra YARD do pátio B não sai para o ator só do pátio A", async () => {
  const service = new FiscalService(await repositoryWithRules(), undefined, onlyYards(yardA));
  const controller = new FiscalController(async () => service);
  const request = { tenantContext: { tenantId, userId, roles: ["manager"], permissions: ["fiscal_documents:read"] }, actor: undefined } as unknown as Request;
  const response = await controller.list(request);
  assert.deepEqual(response.data.taxRules.map((rule) => rule.yardId), [yardA], "a resposta do controlador traz só a regra YARD de A");
  assert.equal(response.data.serviceClassifications.length, 1, "a classificação de serviço segue na resposta");
});

test("SEG-ROTAS F05 · memória: autorizador sem accessibleYardIds esconde toda regra YARD; com o método, só os pátios devolvidos", async () => {
  const repository = await repositoryWithRules();
  const semMetodo = new FiscalService(repository, undefined, new DenyFiscalYardAuthorizer());
  const fechado = await semMetodo.listConfigurationForActor(actor);
  assert.deepEqual(fechado.taxRules.filter((rule) => rule.scopeType === "YARD"), [], "sem o método, nenhuma regra YARD");
  assert.equal(fechado.serviceClassifications.length, 1, "o resto da configuração segue igual");

  const soA = await new FiscalService(repository, undefined, onlyYards(yardA)).listConfigurationForActor(actor);
  assert.deepEqual(soA.taxRules.map((rule) => rule.yardId), [yardA], "com o método, só o pátio devolvido");
  const ambos = await new FiscalService(repository, undefined, onlyYards(yardA, yardB)).listConfigurationForActor(actor);
  assert.deepEqual(ambos.taxRules.map((rule) => rule.yardId).sort(), [yardA, yardB].sort(), "com os dois pátios, as duas regras");

  const list = await semMetodo.list(actor);
  assert.equal(list.taxRules.length, 2, "list() segue inteiro (é o que a emissão usa)");
});
