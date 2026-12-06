import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialClassificationService,
  reconcileDefaultCostCenters,
  resetFinancialClassificationRuntimeForTests,
  type FinancialClassificationActorContext,
  DEFAULT_COST_CENTER_NAME,
  DEFAULT_COST_CENTER_SYSTEM_KEY,
} from "../src/modules/registry/financial-classifications/index.js";
import { FinancialClassificationError } from "../src/modules/registry/financial-classifications/financial-classifications.types.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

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

test("A01-org-nova-provisiona-padrao-pelo-cadastro: adaptador Core SaaS cria o centro protegido", async () => {
  resetFinancialClassificationRuntimeForTests();
  const core = new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()));

  const tenant = await core.createTenant({ name: "Organização Sintética", modules: ["finance"] });
  const listed = await createMemoryFinancialClassificationService().listCostCenters(actor(tenant.id), {});

  assert.equal(listed.total, 1);
  assert.equal(listed.items[0]?.systemKey, DEFAULT_COST_CENTER_SYSTEM_KEY);
  assert.equal(listed.items[0]?.name, DEFAULT_COST_CENTER_NAME);
});

test("A01-reconciliacao-existentes-preserva-homonimo: pagina, retoma e não duplica", async () => {
  const svc = service();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const ctxA = actor(tenantA);
  const common = await svc.createCostCenter(ctxA, { name: "Administrativo", description: "cadastro antigo" });
  const common2 = await svc.createCostCenter(ctxA, { name: "Administrativo.2", description: "outro cadastro antigo" });
  const tenantIds = [tenantA, tenantB].sort();

  const source = {
    async listTenantIds(input: { readonly afterTenantId?: string; readonly limit: number }) {
      const remaining = tenantIds.filter((tenantId) => input.afterTenantId === undefined || tenantId > input.afterTenantId);
      const page = remaining.slice(0, input.limit);
      return {
        tenantIds: page,
        ...(remaining.length > input.limit && page.at(-1) ? { nextCursor: page.at(-1)! } : {}),
      };
    },
  };
  const provision = (tenantId: string, actorUserId?: string) => svc.provisionDefaultCostCenter(tenantId, actorUserId);

  const first = await reconcileDefaultCostCenters(source, { pageSize: 1, provision, actorUserId: ctxA.userId });
  assert.deepEqual({ scanned: first.scanned, provisioned: first.provisioned, failed: first.failed }, { scanned: 2, provisioned: 2, failed: 0 });
  const defA = (await svc.listCostCenters(ctxA, {})).items.find((item) => item.systemKey === DEFAULT_COST_CENTER_SYSTEM_KEY);
  assert.equal(defA?.name, "Administrativo.3");
  assert.deepEqual(
    { id: (await svc.getCostCenter(ctxA, common.id)).id, description: (await svc.getCostCenter(ctxA, common.id)).description },
    { id: common.id, description: "cadastro antigo" },
  );
  assert.equal((await svc.getCostCenter(ctxA, common2.id)).description, "outro cadastro antigo");
  assert.equal((await svc.listCostCenters(actor(tenantB), {})).items[0]?.name, DEFAULT_COST_CENTER_NAME);

  const repeated = await reconcileDefaultCostCenters(source, { pageSize: 1, provision });
  assert.equal(repeated.failed, 0);
  assert.equal((await svc.listCostCenters(ctxA, {})).total, 3);
  assert.equal((await svc.listCostCenters(actor(tenantB), {})).total, 1);
});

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
