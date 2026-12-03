import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialClassificationService,
  resetFinancialClassificationRuntimeForTests,
  type FinancialClassificationActorContext,
  DEFAULT_COST_CENTER_NAME,
  DEFAULT_COST_CENTER_SYSTEM_KEY,
} from "../src/modules/registry/financial-classifications/index.js";
import { FinancialClassificationError } from "../src/modules/registry/financial-classifications/financial-classifications.types.js";

// B-LEG-M04-01 (conserto A-03 do PR #707) — centro de custo padrão "Administrativo" provisionado
// por organização, identificado pela marca de sistema interna (system_key) e protegido contra
// renomear/descrever/inativar. Colisão com centro comum de mesmo nome NÃO promove pelo nome: o
// padrão nasce com sufixo ".2" (e ".3" se ".2" também existir), e o cadastro comum fica intacto.

function actor(tenantId = randomUUID()): FinancialClassificationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: [
      "cost_centers:read",
      "cost_centers:create",
      "cost_centers:update",
      "financial_categories:read",
      "financial_categories:create",
      "financial_categories:update",
    ],
  };
}

function service() {
  resetFinancialClassificationRuntimeForTests();
  return createMemoryFinancialClassificationService();
}

function protectedError(error: unknown): boolean {
  return error instanceof FinancialClassificationError && error.statusCode === 409 && error.reason === "system_cost_center_immutable";
}

test("padrão provisionado: organização nova recebe 'Administrativo' protegido uma única vez (mesmo ID ao repetir)", async () => {
  const svc = service();
  const ctx = actor();

  const first = await svc.provisionDefaultCostCenter(ctx.tenantId, ctx.userId);
  assert.equal(first.name, DEFAULT_COST_CENTER_NAME);
  assert.equal(first.systemKey, DEFAULT_COST_CENTER_SYSTEM_KEY);
  assert.equal(first.isActive, true);

  const listed = await svc.listCostCenters(ctx, {});
  assert.equal(listed.total, 1);

  const again = await svc.provisionDefaultCostCenter(ctx.tenantId, ctx.userId);
  assert.equal(again.id, first.id);
  assert.equal((await svc.listCostCenters(ctx, {})).total, 1);
});

test("padrão protegido: renomear, alterar descrição ou inativar é recusado e o estado fica íntegro", async () => {
  const svc = service();
  const ctx = actor();
  const def = await svc.provisionDefaultCostCenter(ctx.tenantId, ctx.userId);

  await assert.rejects(() => svc.updateCostCenter(ctx, def.id, { name: "Alterado" }), protectedError);
  await assert.rejects(() => svc.updateCostCenter(ctx, def.id, { description: "outra descrição" }), protectedError);
  await assert.rejects(() => svc.updateCostCenter(ctx, def.id, { isActive: false }), protectedError);

  const intact = await svc.getCostCenter(ctx, def.id);
  assert.equal(intact.name, DEFAULT_COST_CENTER_NAME);
  assert.equal(intact.description, undefined);
  assert.equal(intact.isActive, true);
});

test("colisão: 'Administrativo' comum fica intacto e o padrão nasce como 'Administrativo.2'", async () => {
  const svc = service();
  const ctx = actor();
  const common = await svc.createCostCenter(ctx, { name: "Administrativo" });

  const def = await svc.provisionDefaultCostCenter(ctx.tenantId, ctx.userId);
  assert.equal(def.name, "Administrativo.2");
  assert.equal(def.systemKey, DEFAULT_COST_CENTER_SYSTEM_KEY);
  assert.notEqual(def.id, common.id);

  const commonAfter = await svc.getCostCenter(ctx, common.id);
  assert.equal(commonAfter.name, "Administrativo");
  assert.equal(commonAfter.systemKey, undefined);

  // o centro comum continua editável (nada é promovido pelo nome)
  const edited = await svc.updateCostCenter(ctx, common.id, { name: "Operação" });
  assert.equal(edited.name, "Operação");
});

test("colisão dupla: 'Administrativo' e 'Administrativo.2' comuns → padrão '.3'; comuns intactos", async () => {
  const svc = service();
  const ctx = actor();
  const first = await svc.createCostCenter(ctx, { name: "Administrativo" });
  const second = await svc.createCostCenter(ctx, { name: "Administrativo.2" });

  const def = await svc.provisionDefaultCostCenter(ctx.tenantId, ctx.userId);
  assert.equal(def.name, "Administrativo.3");
  assert.equal((await svc.getCostCenter(ctx, first.id)).systemKey, undefined);
  assert.equal((await svc.getCostCenter(ctx, second.id)).systemKey, undefined);
});

test("a marca de sistema NÃO é aceita no payload público (create/update ignoram system_key)", async () => {
  const svc = service();
  const ctx = actor();

  const created = await svc.createCostCenter(ctx, { name: "Comum", system_key: "administrativo" });
  assert.equal(created.systemKey, undefined);

  const updated = await svc.updateCostCenter(ctx, created.id, { name: "Comum Renomeado", system_key: "administrativo" });
  assert.equal(updated.systemKey, undefined);
});

test("isolamento: outro tenant não alcança o padrão (get/update/list)", async () => {
  const svc = service();
  const owner = actor();
  const def = await svc.provisionDefaultCostCenter(owner.tenantId, owner.userId);

  await assert.rejects(() => svc.getCostCenter(actor(), def.id), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  await assert.rejects(() => svc.updateCostCenter(actor(), def.id, { name: "invasor" }), (e: unknown) => e instanceof FinancialClassificationError && e.statusCode === 404);
  assert.equal((await svc.listCostCenters(actor(), {})).total, 0);
});
