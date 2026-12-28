import { seedMemoryDailyPricing } from "./helpers/daily-pricing.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryJurisdictionRepository } from "../src/modules/jurisdiction/jurisdiction.repository.js";
import { JurisdictionService, createDefaultJurisdictionService, createMemoryJurisdictionService, resetJurisdictionRuntimeForTests } from "../src/modules/jurisdiction/jurisdiction.service.js";
import type { JurisdictionActorContext } from "../src/modules/jurisdiction/jurisdiction.types.js";

// B-SEG-RECORTE-PATIO F10d — sem banco (job `backend`):
//   T-F10d-SVC      o portão ORGANIZATION é a primeira linha de create/update, antes do parse e do repositório;
//   T-F10d-SVC/no-reader  sem leitor só a escrita responde 503; leitura e portal seguem;
//   T-F10d-SVC/memory     a composição em memória declara ORGANIZATION por leitor explícito;
//   T-F10d-COMPOSE  app → router → default → builder → leitor canônico no MESMO client.

const actor: JurisdictionActorContext = {
  tenantId: randomUUID(),
  userId: randomUUID(),
  roles: ["tenant_admin"],
  permissions: ["jurisdiction:read", "jurisdiction:create", "jurisdiction:update"],
};
const reader = (rows: Awaited<ReturnType<UserAccessScopeReader["listByUserForTenant"]>>): UserAccessScopeReader => ({ listByUserForTenant: async () => rows });
const ORGANIZATION = reader([{ scope_type: "ORGANIZATION" }]);

function setup(scopeReader?: UserAccessScopeReader) {
  const calls: string[] = [];
  const memory = new InMemoryJurisdictionRepository();
  const repository = new Proxy(memory, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(String(key));
        return (value as (...rest: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { calls, memory, service: new JurisdictionService(repository, scopeReader) };
}

const failure = (statusCode: number, code: string, reason: string) => (error: unknown) => {
  const actual = error as { statusCode?: number; code?: string; reason?: string };
  assert.deepEqual({ statusCode: actual.statusCode, code: actual.code, reason: actual.reason }, { statusCode, code, reason });
  return true;
};
const forbidden = failure(403, "FORBIDDEN", "org_scope_forbidden");
const unavailable = failure(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable");

test("T-F10d-SVC: sem ORGANIZATION, create e update param no portão, antes do parse e do repositório", async () => {
  const profileId = randomUUID();
  const restricted = {
    patio: [{ scope_type: "YARD", yard_id: randomUUID() }],
    filial: [{ scope_type: "BRANCH", branch_id: randomUUID() }],
    equipe: [{ scope_type: "TEAM", team_id: randomUUID() }],
    autoridade: [{ scope_type: "AUTHORITY", jurisdiction_profile_id: profileId }],
    nenhuma: [],
  };
  for (const rows of Object.values(restricted)) {
    const { service, calls } = setup(reader(rows));
    await assert.rejects(service.create(actor, { name: "Perfil", appliesToAllYards: true, scope: "PUBLIC_AGREEMENT" }), forbidden);
    await assert.rejects(service.create(actor, {}), forbidden);
    await assert.rejects(service.updateWithChanges(actor, profileId, { active: false }), forbidden);
    await assert.rejects(service.updateWithChanges(actor, "nao-e-uuid", { owner_notif_days: -1 }), forbidden);
    await assert.rejects(service.update(actor, profileId, { active: false }), forbidden);
    assert.deepEqual(calls, []);
  }
});

test("T-F10d-SVC: a leitura não recorta — o ator só de pátio lista e abre todo perfil da organização", async () => {
  const { memory, service } = setup(reader([{ scope_type: "YARD", yard_id: randomUUID() }]));
  await seedMemoryDailyPricing(actor.tenantId);
  const created = await new JurisdictionService(memory, ORGANIZATION).create(actor, { name: "Perfil", appliesToAllYards: true, scope: "PUBLIC_AGREEMENT" });
  assert.deepEqual((await service.list(actor, {})).items.map((item) => item.id), [created.id]);
  assert.equal((await service.get(actor, created.id)).id, created.id);
});

test("T-F10d-SVC/no-reader: sem leitor a leitura autenticada e a escrita param; o portal segue", async () => {
  const { memory, service, calls } = setup();
  await assert.rejects(service.create(actor, { name: "Perfil", appliesToAllYards: true, scope: "PUBLIC_AGREEMENT" }), unavailable);
  await assert.rejects(service.updateWithChanges(actor, randomUUID(), {}), unavailable);
  assert.deepEqual(calls, []);
  await seedMemoryDailyPricing(actor.tenantId);
  const created = await new JurisdictionService(memory, ORGANIZATION).create(actor, { name: "Perfil", appliesToAllYards: true, scope: "PUBLIC_AGREEMENT" });
  await assert.rejects(service.list(actor, {}), unavailable);
  await assert.rejects(service.get(actor, created.id), unavailable);
  assert.equal((await service.getPortalProfile(actor.tenantId, created.id))?.ownerNotifDays, created.ownerNotifDays);
});

test("T-F10d-SVC/memory: o default em memória escreve por leitor ORGANIZATION explícito", async () => {
  resetJurisdictionRuntimeForTests();
  await seedMemoryDailyPricing(actor.tenantId);
  for (const service of [createMemoryJurisdictionService(), await createDefaultJurisdictionService()]) {
    const created = await service.create(actor, { name: `Perfil ${randomUUID()}`, appliesToAllYards: true, scope: "PUBLIC_AGREEMENT" });
    assert.equal((await service.update(actor, created.id, { owner_notif_days: 9 })).ownerNotifDays, 9);
  }
  resetJurisdictionRuntimeForTests();
});

test("T-F10d-COMPOSE: app, router, default e builder ligam o repositório e o leitor canônico no mesmo client", () => {
  const read = (file: string) => {
    const source = ts.createSourceFile(file, readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    const functions = new Map<string, string[]>();
    const all: string[] = [];
    const visit = (node: ts.Node, owner?: string[]): void => {
      let bucket = owner;
      if (ts.isFunctionDeclaration(node) && node.name) {
        bucket = [];
        functions.set(node.name.text, bucket);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const text = node.getText(source).replace(/\s+/g, " ");
        all.push(text);
        bucket?.push(text);
      }
      ts.forEachChild(node, (child) => visit(child, bucket));
    };
    visit(source);
    return { source: source.text, functions, all };
  };
  assert.ok(read("src/app.ts").all.includes("createJurisdictionRouter()"), "o app monta o router com o serviço default");
  const routes = read("src/modules/jurisdiction/jurisdiction.routes.ts");
  assert.match(routes.source, /resolveService: JurisdictionServiceResolver = createDefaultJurisdictionService/);
  assert.ok(routes.all.includes("new JurisdictionController(resolveService)"));

  const { functions, source } = read("src/modules/jurisdiction/jurisdiction.service.ts");
  assert.ok(functions.get("createDefaultJurisdictionService")!.includes("createPrismaJurisdictionService()"));
  assert.ok(functions.get("createPrismaJurisdictionService")!.includes("buildPrismaJurisdictionService(prisma)"));
  const builder = functions.get("buildPrismaJurisdictionService")!;
  assert.ok(builder.includes("new RlsUserAccessScopeRepository(client)"));
  assert.ok(builder.includes("new JurisdictionService(createPrismaJurisdictionRepository(client), scopeReader)"));
  for (const anchor of ["read predicate", "create predicate", "update predicate"]) {
    assert.equal(source.split(`// segrecorte:F10d:${anchor}`).length - 1, 1, anchor);
  }
  assert.equal(source.split("// segrecorte:F10d wire").length - 1, 1);
});
