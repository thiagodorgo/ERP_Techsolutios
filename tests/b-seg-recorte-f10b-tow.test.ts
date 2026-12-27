// B-SEG-RECORTE-PATIO (F10b) — a fiação do guincheiro: leitor de escopo injetado no serviço (buildPrisma…Service com
// `RlsUserAccessScopeRepository`), 503 antes da delegação sem leitor, e a semântica do helper de recurso só de filial.
// Provas SEM banco: helper, sem-leitor, fábrica em memória e a cardinalidade das linhas-âncora das mutações M10b-*.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

import {
  canReadBranchResource,
  canWriteBranchResource,
  resolveReadableBranchResourceScope,
  type YardBranch,
  type YardBranchReader,
} from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { resolveUserAccessScope, type UserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryTowDriverRepository, type TowDriverRepository } from "../src/modules/tow-drivers/tow-driver.repository.js";
import { createMemoryTowDriverService, TowDriverService, resetDefaultTowDriverService } from "../src/modules/tow-drivers/tow-driver.service.js";
import type { TowDriverActorContext } from "../src/modules/tow-drivers/tow-driver.types.js";

const tenantId = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const yardA = randomUUID();
const actor: TowDriverActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"] };

const YARDS: readonly YardBranch[] = [{ yardId: yardA, branchId: branchX }];
const yards: YardBranchReader = { listYardBranches: async (ids) => YARDS.filter((yard) => ids.includes(yard.yardId)) };

const rejectsWith = (statusCode: number, reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === statusCode && (error as { reason?: string }).reason === reason;

test("T-F10b-SVC/helper-write-from-user: a origem sem filial exige a organização (a geral não cabe em filial nem pátio)", () => {
  const byNull = (scopes: readonly UserAccessScope[]) => canWriteBranchResource(resolveUserAccessScope(scopes), null);
  assert.equal(byNull([{ type: "ORGANIZATION", resourceId: null }]), true);
  assert.equal(byNull([{ type: "BRANCH", resourceId: branchX }]), false);
  assert.equal(byNull([{ type: "YARD", resourceId: yardA }]), false);
  assert.equal(byNull([]), false);
});

test("T-F10b-SVC/helper-read: guincheiro da filial dos pátios e os gerais; a filial alheia fica fora", async () => {
  const readable = await resolveReadableBranchResourceScope(resolveUserAccessScope([{ type: "YARD", resourceId: yardA }]), yards, tenantId);
  assert.deepEqual([branchX, branchY, null].map((branchId) => canReadBranchResource(readable, branchId)), [true, false, true]);
});

test("T-F10b-SVC/memory: a fábrica em memória liga o leitor de organização inteira e não falha em 503", async () => {
  resetDefaultTowDriverService();
  const service = createMemoryTowDriverService();
  const result = await service.list(actor, {});
  assert.equal(result.total, 0);
  resetDefaultTowDriverService();
});

test("T-F10b-NO-READER: sem leitor de escopo as 5 portas respondem 503 sem tocar o repositório", async () => {
  const memory = new InMemoryTowDriverRepository();
  const calls: string[] = [];
  const repository: TowDriverRepository = {
    create: async (input) => (calls.push("create"), memory.create(input)),
    list: async (input) => (calls.push("list"), memory.list(input)),
    findById: async (tenant, id) => (calls.push("findById"), memory.findById(tenant, id)),
    findVisibleById: async (a, id, reach, readable) => (calls.push("findVisibleById"), memory.findVisibleById(a, id, reach, readable)),
    findByUserId: async (t, u) => (calls.push("findByUserId"), memory.findByUserId(t, u)),
    findActiveByUserId: async (t, u) => (calls.push("findActiveByUserId"), memory.findActiveByUserId(t, u)),
    linkUserToDriver: async (input) => (calls.push("linkUserToDriver"), memory.linkUserToDriver(input)),
    update: async (input) => (calls.push("update"), memory.update(input)),
  };
  const service = new TowDriverService(repository);
  await assert.rejects(service.list(actor, {}), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.get(actor, randomUUID()), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.create(actor, { fullName: "Condutor", supplierId: randomUUID(), yardId: randomUUID() }), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.update(actor, randomUUID(), { fullName: "Outro" }), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.linkUserToDriver(actor, { userId: randomUUID(), fullName: "Vinculado", supplierId: randomUUID(), yardId: randomUUID() }), rejectsWith(503, "scope_reader_unavailable"));
  assert.deepEqual(calls, []);
});

test("T-F10b-REG/ancoras: cada mutação M10b retira uma linha âncora e só há uma de cada (incl. wire)", () => {
  const repo = readFileSync("src/modules/tow-drivers/tow-driver-prisma.repository.ts", "utf8");
  for (const anchor of [
    "// segrecorte:F10b:list predicate",
    "// segrecorte:F10b:get predicate",
    "// segrecorte:F10b:create predicate",
    "// segrecorte:F10b:from-user predicate",
    "// segrecorte:F10b:update predicate",
    "// segrecorte:F10b:empty predicate",
  ]) {
    const count = repo.split(anchor).length - 1;
    assert.equal(count, 1, `âncora "${anchor}" deve ocorrer exatamente 1 vez (ocorreu ${count})`);
  }
  const service = readFileSync("src/modules/tow-drivers/tow-driver.service.ts", "utf8");
  assert.equal(service.split("// segrecorte:F10b wire").length - 1, 1, "âncora \"// segrecorte:F10b wire\" deve ocorrer exatamente 1 vez");
});

test("T-F10b-COMPOSE: app, router, default e builder ligam repositório e leitores no mesmo client", () => {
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

  has(expressions("src/app.ts"), "createTowDriverRouter()");
  const routes = expressions("src/modules/tow-drivers/tow-driver.routes.ts");
  has(routes, "default resolveService = createDefaultTowDriverService", "createTowDriverRouter");
  has(routes, "new TowDriverController(resolveService)", "createTowDriverRouter");
  const service = expressions("src/modules/tow-drivers/tow-driver.service.ts");
  has(service, "createMemoryTowDriverService()", "createDefaultTowDriverService");
  has(service, "new TowDriverService(new InMemoryTowDriverRepository(), undefined, undefined, undefined, memoryOrganizationScopeReader)", "createMemoryTowDriverService");
  has(service, "createPrismaTowDriverService()", "createDefaultTowDriverService");
  has(service, "buildPrismaTowDriverService(prisma)", "createPrismaTowDriverService");
  for (const text of [
    "new RlsPrismaTowDriverRepository(client)",
    "new RlsUserAccessScopeRepository(client)",
    "new RlsYardBranchReader(client)",
    "new TowDriverService(repository, resolveUser, resolveVehicleSupplier, resolveYard, scopeReader, new RlsYardBranchReader(client))",
  ]) has(service, text, "buildPrismaTowDriverService");
});