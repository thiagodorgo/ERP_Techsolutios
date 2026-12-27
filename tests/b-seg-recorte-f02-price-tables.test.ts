import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  canReadBranchResource,
  canWriteBranchResource,
  resolveReadableBranchResourceScope,
  type YardBranch,
  type YardBranchReader,
} from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { resolveUserAccessScope, type UserAccessScope, type UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryPriceTableRepository, type PriceTableRepository } from "../src/modules/price-tables/price-table.repository.js";
import { createMemoryPriceTableService, PriceTableService, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import type { PriceTableActorContext } from "../src/modules/price-tables/price-table.types.js";

const tenantId = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const yardA = randomUUID();
const yardNoBranch = randomUUID();
const actor: PriceTableActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["price_tables:read", "price_tables:create", "price_tables:update"] };

const YARDS: readonly YardBranch[] = [
  { yardId: yardA, branchId: branchX },
  { yardId: yardNoBranch, branchId: null },
];
const yards: YardBranchReader = { listYardBranches: async (ids) => YARDS.filter((yard) => ids.includes(yard.yardId)) };
const yardScope: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
const branchScope: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchX }] };

const rejectsWith = (statusCode: number, reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === statusCode && (error as { reason?: string }).reason === reason;

/** Repositório em memória que anota cada porta chamada e pode agir entre a leitura e a gravação. */
function spiedRepository(afterFind?: (memory: InMemoryPriceTableRepository) => Promise<unknown>) {
  const memory = new InMemoryPriceTableRepository();
  const calls: string[] = [];
  const repository: PriceTableRepository = {
    createInBranchScope: (_actor, input) => repository.create(input),
    updateInBranchScope: (_actor, input, expectedBranchId) => repository.update(input, expectedBranchId),
    create: async (input) => (calls.push("create"), memory.create(input)),
    list: async (input) => (calls.push("list"), memory.list(input)),
    findById: async (tenant, tableId) => {
      calls.push("findById");
      const table = await memory.findById(tenant, tableId);
      await afterFind?.(memory);
      return table;
    },
    update: async (input, expectedBranchId) => (calls.push("update"), memory.update(input, expectedBranchId)),
    findPublishedInBucket: async (input) => (calls.push("findPublishedInBucket"), memory.findPublishedInBucket(input)),
  };
  const add = (name: string, branchId?: string) => memory.create({ tenantId, name, currency: "BRL", version: 1, status: "draft", branchId });
  return { repository, memory, calls, add };
}

test("T-F02-SVC/helper-read: a leitura soma a filial real dos pátios concedidos e só o pátio traz as gerais", async () => {
  const readable = (scopes: readonly UserAccessScope[]) => resolveReadableBranchResourceScope(resolveUserAccessScope(scopes), yards, tenantId);
  const reach = async (scopes: readonly UserAccessScope[]) => {
    const scope = await readable(scopes);
    return [branchX, branchY, null].map((branchId) => canReadBranchResource(scope, branchId));
  };
  assert.deepEqual(await reach([{ type: "ORGANIZATION", resourceId: null }]), [true, true, true]);
  assert.deepEqual(await reach([{ type: "YARD", resourceId: yardA }]), [true, false, true]);
  assert.deepEqual(await reach([{ type: "YARD", resourceId: yardNoBranch }]), [false, false, true]);
  assert.deepEqual(await reach([{ type: "BRANCH", resourceId: branchX }]), [true, false, false], "filial sem pátio não ganha as gerais");
  assert.deepEqual(await reach([{ type: "TEAM", resourceId: randomUUID() }]), [false, false, false]);
  assert.deepEqual(await reach([]), [false, false, false]);
  assert.deepEqual(await reach([{ type: "YARD", resourceId: randomUUID() }]), [false, false, false], "pátio que o leitor não confirma não alcança nada");
});

test("T-F02-SVC/helper-read-foreign: linha que o leitor devolve sem ter sido pedida não alarga o alcance", async () => {
  const noisy: YardBranchReader = { listYardBranches: async () => [{ yardId: yardA, branchId: branchX }, { yardId: randomUUID(), branchId: branchY }] };
  const readable = await resolveReadableBranchResourceScope(resolveUserAccessScope([{ type: "YARD", resourceId: yardA }]), noisy, tenantId);
  assert.deepEqual([...readable.branchIds], [branchX]);
});

test("T-F02-SVC/helper-write: gravar exige a própria filial; a geral, só a organização", () => {
  const reach = (scopes: readonly UserAccessScope[]) => [branchX, branchY, null].map((branchId) => canWriteBranchResource(resolveUserAccessScope(scopes), branchId));
  assert.deepEqual(reach([{ type: "ORGANIZATION", resourceId: null }]), [true, true, true]);
  assert.deepEqual(reach([{ type: "BRANCH", resourceId: branchX }]), [true, false, false]);
  assert.deepEqual(reach([{ type: "YARD", resourceId: yardA }]), [false, false, false]);
  assert.deepEqual(reach([]), [false, false, false]);
});

test("T-F02-SVC/create: a recusa vem antes de qualquer chamada ao repositório", async () => {
  const { repository, calls } = spiedRepository();
  const byYard = new PriceTableService(repository, undefined, yardScope, yards);
  await assert.rejects(byYard.create(actor, { name: "X", branch_id: branchX }), rejectsWith(403, "branch_scope_forbidden"));
  await assert.rejects(byYard.create(actor, {}), rejectsWith(403, "branch_scope_forbidden"), "o alcance vem antes da validação do nome");
  assert.deepEqual(calls, []);
  const byBranch = new PriceTableService(repository, undefined, branchScope, yards);
  assert.equal((await byBranch.create(actor, { name: "X", branch_id: branchX })).branchId, branchX);
  assert.deepEqual(calls, ["create"]);
});

test("T-F02-SVC/update: visível sem poder editar = 403 e invisível = 404, sem chegar à sobreposição nem à gravação", async () => {
  const { repository, calls, add } = spiedRepository();
  const [x, y, general] = [await add("X", branchX), await add("Y", branchY), await add("Geral")];
  const byYard = new PriceTableService(repository, async () => assert.fail("a guarda de sobreposição não pode rodar"), yardScope, yards);
  await assert.rejects(byYard.update(actor, x.id, { status: "published" }), rejectsWith(403, "branch_scope_forbidden"));
  await assert.rejects(byYard.update(actor, general.id, { status: "published" }), rejectsWith(403, "branch_scope_forbidden"));
  await assert.rejects(byYard.update(actor, y.id, { status: "published" }), rejectsWith(404, "not_found"));
  const byBranch = new PriceTableService(repository, undefined, branchScope, yards);
  await assert.rejects(byBranch.update(actor, x.id, { branch_id: branchY }), rejectsWith(403, "branch_scope_forbidden"));
  assert.equal(calls.includes("update"), false);
});

test("T-F02-SVC/stale-branch: tabela que muda de filial entre a conferência e a gravação não é alterada", async () => {
  let targetId = "";
  let moved = false;
  const { repository, memory, add } = spiedRepository(async (tables) => {
    if (moved) return;
    moved = true;
    await tables.update({ tenantId, priceTableId: targetId, branchId: branchY }, branchX);
  });
  targetId = (await add("Preço de X", branchX)).id;
  const byBranch = new PriceTableService(repository, undefined, branchScope, yards);
  await assert.rejects(byBranch.update(actor, targetId, { name: "Gravada por X" }), rejectsWith(404, "not_found"));
  const stored = await memory.findById(tenantId, targetId);
  assert.equal(stored?.name, "Preço de X");
  assert.equal(stored?.branchId, branchY);
});

test("T-F02-SVC/memory: a fábrica em memória liga o leitor de organização inteira", async () => {
  resetPriceTableRuntimeForTests();
  const service = createMemoryPriceTableService();
  const created = await service.create(actor, { name: "Geral", branch_id: branchY });
  assert.equal((await service.get(actor, created.id)).id, created.id);
  assert.equal((await service.list(actor, {})).total, 1);
  assert.equal((await service.update(actor, created.id, { name: "Geral 2" })).name, "Geral 2");
  resetPriceTableRuntimeForTests();
});

test("T-F02-NO-READER: sem leitor de escopo ou de pátio, as 4 portas respondem 503 sem tocar o repositório", async () => {
  const { repository, calls } = spiedRepository();
  const semLeitor = new PriceTableService(repository);
  const semPatio = new PriceTableService(repository, undefined, yardScope);
  for (const service of [semLeitor, semPatio]) {
    await assert.rejects(service.list(actor, {}), rejectsWith(503, "scope_reader_unavailable"));
    await assert.rejects(service.get(actor, randomUUID()), rejectsWith(503, "scope_reader_unavailable"));
    await assert.rejects(service.create(actor, { name: "X" }), rejectsWith(503, "scope_reader_unavailable"));
    await assert.rejects(service.update(actor, randomUUID(), { name: "X" }), rejectsWith(503, "scope_reader_unavailable"));
  }
  assert.deepEqual(calls, []);
});

test("T-F02-REG: a lista interna, sem alcance informado, segue devolvendo a organização inteira", async () => {
  const { memory, add } = spiedRepository();
  await add("X", branchX);
  await add("Y", branchY);
  await add("Geral");
  assert.equal((await memory.list({ tenantId, limit: 100, offset: 0 })).total, 3);
  const readable = await resolveReadableBranchResourceScope(resolveUserAccessScope([{ type: "YARD", resourceId: yardA }]), yards, tenantId);
  const scoped = await memory.list({ tenantId, readable, limit: 100, offset: 0 });
  assert.deepEqual(scoped.items.map((table) => table.name).sort(), ["Geral", "X"]);
  assert.equal(scoped.total, 2);
});

test("T-F02-COMPOSE: app, router, default e builder ligam repositório e leitores no mesmo client", () => {
  type Found = { readonly text: string; readonly owner: string };
  function expressions(file: string): readonly Found[] {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const found: Found[] = [];
    const visit = (node: ts.Node, owner: string): void => {
      const here = ts.isFunctionDeclaration(node) && node.name ? node.name.text : owner;
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const kind = ts.isNewExpression(node) ? "new " : "";
        found.push({ text: `${kind}${node.expression.getText(source)}(${(node.arguments ?? []).map((argument) => argument.getText(source)).join(", ")})`, owner: here });
      }
      if (ts.isParameter(node) && node.initializer) found.push({ text: `default ${node.name.getText(source)} = ${node.initializer.getText(source)}`, owner: here });
      ts.forEachChild(node, (child) => visit(child, here));
    };
    visit(source, "");
    return found;
  }
  const has = (found: readonly Found[], text: string, owner?: string) =>
    assert.ok(found.some((item) => item.text === text && (owner === undefined || item.owner === owner)), `esperava "${text}"${owner ? ` em ${owner}` : ""}`);

  has(expressions("src/app.ts"), "createPriceTableRouter()");
  const routes = expressions("src/modules/price-tables/price-table.routes.ts");
  has(routes, "default resolveService = createDefaultPriceTableService", "createPriceTableRouter");
  has(routes, "new PriceTableController(resolveService)", "createPriceTableRouter");
  const service = expressions("src/modules/price-tables/price-table.service.ts");
  has(service, "createMemoryPriceTableService()", "createDefaultPriceTableService");
  has(service, "new PriceTableService(memoryRepository, overlapChecker, memoryOrganizationScopes)", "createMemoryPriceTableService");
  has(service, "createPrismaPriceTableService()", "createDefaultPriceTableService");
  has(service, "buildPrismaPriceTableService(prisma)", "createPrismaPriceTableService");
  for (const text of [
    "new RlsPrismaPriceTableRepository(client)",
    "new RlsPrismaTariffRepository(client)",
    "new RlsUserAccessScopeRepository(client)",
    "new RlsYardBranchReader(client)",
    "new PriceTableService(repository, overlapChecker, scopeReader, new RlsYardBranchReader(client))",
  ]) has(service, text, "buildPrismaPriceTableService");
});
