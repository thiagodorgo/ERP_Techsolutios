// B-SEG-RECORTE-PATIO (F10a) — a fiação da viatura: leitor de escopo injetado no serviço (buildPrisma…Service com
// `RlsUserAccessScopeRepository`), 503 antes da delegação sem leitor, e a semântica do helper de recurso só de filial.
// Provas SEM banco: helper, sem-leitor, fábrica em memória e a cardinalidade das linhas-âncora das mutações M10a-*.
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
import { resolveUserAccessScope, type UserAccessScope, type UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryProviderVehicleRepository, type ProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle.repository.js";
import { createMemoryProviderVehicleService, ProviderVehicleService, resetDefaultProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import type { ProviderVehicleActorContext } from "../src/modules/provider-vehicles/provider-vehicle.types.js";

const tenantId = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const yardA = randomUUID();
const yardNoBranch = randomUUID();
const actor: ProviderVehicleActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"] };

const YARDS: readonly YardBranch[] = [
  { yardId: yardA, branchId: branchX },
  { yardId: yardNoBranch, branchId: null },
];
const yards: YardBranchReader = { listYardBranches: async (ids) => YARDS.filter((yard) => ids.includes(yard.yardId)) };

const rejectsWith = (statusCode: number, reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === statusCode && (error as { reason?: string }).reason === reason;

test("T-F10a-SVC/helper-read: a leitura soma a filial real dos pátios e só o pátio traz as gerais", async () => {
  const reads = async (scopes: readonly UserAccessScope[]) => {
    const readable = await resolveReadableBranchResourceScope(resolveUserAccessScope(scopes), yards, tenantId);
    return [branchX, branchY, null].map((branchId) => canReadBranchResource(readable, branchId));
  };
  assert.deepEqual(await reads([{ type: "ORGANIZATION", resourceId: null }]), [true, true, true]);
  assert.deepEqual(await reads([{ type: "YARD", resourceId: yardA }]), [true, false, true], "pátio A vê a filial X e a geral");
  assert.deepEqual(await reads([{ type: "YARD", resourceId: yardNoBranch }]), [false, false, true], "pátio sem filial vê só a geral");
  assert.deepEqual(await reads([{ type: "BRANCH", resourceId: branchX }]), [true, false, false], "filial sem pátio derivado só lê a própria filial");
  assert.deepEqual(await reads([]), [false, false, false]);
  assert.deepEqual(await reads([{ type: "YARD", resourceId: randomUUID() }]), [false, false, false], "pátio que o leitor não confirma não alcança nada");

  // O alcance canônico DERIVA os pátios da filial antes de chamar o helper; sem essa derivação a filial não alcançaria
  // a geral. Aqui simulo o escopo já derivado para provar o contrato completo.
  const derived = resolveUserAccessScope([{ type: "BRANCH", resourceId: branchX }]);
  const derivedWithYards = { ...derived, yardIds: new Set([yardA]) };
  const readableDerived = await resolveReadableBranchResourceScope(derivedWithYards, yards, tenantId);
  assert.deepEqual(
    [branchX, branchY, null].map((branchId) => canReadBranchResource(readableDerived, branchId)),
    [true, false, true],
    "filial X com o pátio A derivado alcança a filial X e a geral",
  );
});

test("T-F10a-SVC/helper-write: gravar exige a própria filial; a geral, só a organização; pátio não grava", () => {
  const writes = (scopes: readonly UserAccessScope[]) => [branchX, branchY, null].map((branchId) => canWriteBranchResource(resolveUserAccessScope(scopes), branchId));
  assert.deepEqual(writes([{ type: "ORGANIZATION", resourceId: null }]), [true, true, true]);
  assert.deepEqual(writes([{ type: "BRANCH", resourceId: branchX }]), [true, false, false]);
  assert.deepEqual(writes([{ type: "YARD", resourceId: yardA }]), [false, false, false], "pátio A vê mas não edita");
  assert.deepEqual(writes([]), [false, false, false]);
});

test("T-F10a-SVC/memory: a fábrica em memória liga o leitor de organização inteira e não falha em 503", async () => {
  resetDefaultProviderVehicleService();
  const service = createMemoryProviderVehicleService();
  // Sem o leitor de memória, list/get/create/update devolveriam 503; com fábrica, a leitura resolve (vazia aqui).
  const result = await service.list(actor, {});
  assert.equal(result.total, 0);
  resetDefaultProviderVehicleService();
});

test("T-F10a-NO-READER: sem leitor de escopo as 4 portas respondem 503 sem tocar o repositório", async () => {
  const memory = new InMemoryProviderVehicleRepository();
  const calls: string[] = [];
  const repository: ProviderVehicleRepository = {
    create: async (input) => (calls.push("create"), memory.create(input)),
    list: async (input) => (calls.push("list"), memory.list(input)),
    findById: async (tenant, id) => (calls.push("findById"), memory.findById(tenant, id)),
    findVisibleById: async (a, id, reach, readable) => (calls.push("findVisibleById"), memory.findVisibleById(a, id, reach, readable)),
    findByPlateInTenant: async (t, p) => (calls.push("findByPlateInTenant"), memory.findByPlateInTenant(t, p)),
    update: async (input) => (calls.push("update"), memory.update(input)),
  };
  const service = new ProviderVehicleService(repository);
  await assert.rejects(service.list(actor, {}), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.get(actor, randomUUID()), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.create(actor, { plate: "ABC1234", kind: "MUNK", supplierId: randomUUID(), yardId: randomUUID(), authorizedUntil: "2030-01-15" }), rejectsWith(503, "scope_reader_unavailable"));
  await assert.rejects(service.update(actor, randomUUID(), { is_active: false }), rejectsWith(503, "scope_reader_unavailable"));
  assert.deepEqual(calls, []);
});

test("T-F10a-REG/ancoras: cada mutação M10a retira uma linha âncora e só há uma de cada (incl. wire)", () => {
  const repo = readFileSync("src/modules/provider-vehicles/provider-vehicle-prisma.repository.ts", "utf8");
  for (const anchor of [
    "// segrecorte:F10a:list predicate",
    "// segrecorte:F10a:get predicate",
    "// segrecorte:F10a:create predicate",
    "// segrecorte:F10a:update predicate",
    "// segrecorte:F10a:empty predicate",
  ]) {
    const count = repo.split(anchor).length - 1;
    assert.equal(count, 1, `âncora "${anchor}" deve ocorrer exatamente 1 vez (ocorreu ${count})`);
  }
  const service = readFileSync("src/modules/provider-vehicles/provider-vehicle.service.ts", "utf8");
  assert.equal(service.split("// segrecorte:F10a wire").length - 1, 1, "âncora \"// segrecorte:F10a wire\" deve ocorrer exatamente 1 vez");
});

test("T-F10a-COMPOSE: app, router, default e builder ligam repositório e leitores no mesmo client", () => {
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

  has(expressions("src/app.ts"), "createProviderVehicleRouter()");
  const routes = expressions("src/modules/provider-vehicles/provider-vehicle.routes.ts");
  has(routes, "default resolveService = createDefaultProviderVehicleService", "createProviderVehicleRouter");
  has(routes, "new ProviderVehicleController(resolveService)", "createProviderVehicleRouter");
  const service = expressions("src/modules/provider-vehicles/provider-vehicle.service.ts");
  has(service, "Promise.resolve(memoryProviderVehicleService)", "createDefaultProviderVehicleService");
  has(service, "new ProviderVehicleService(memoryProviderVehicles)");
  assert.match(readFileSync("src/modules/parties/process-document.service.ts", "utf8"), /transportAuthorizations: memoryProviderVehicleService/);
  has(service, "new ProviderVehicleService(new InMemoryProviderVehicleRepository(), now, memoryOrganizationScopeReader)", "createMemoryProviderVehicleService");
  has(service, "createPrismaProviderVehicleService()", "createDefaultProviderVehicleService");
  has(service, "buildPrismaProviderVehicleService(prisma)", "createPrismaProviderVehicleService");
  for (const text of [
    "new RlsPrismaProviderVehicleRepository(client)",
    "new RlsUserAccessScopeRepository(client)",
    "new RlsYardBranchReader(client)",
    "new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(client), () => new Date(), scopeReader, new RlsYardBranchReader(client))",
  ]) has(service, text, "buildPrismaProviderVehicleService");
});