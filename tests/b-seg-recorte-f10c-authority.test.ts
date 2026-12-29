import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  InMemoryAuthorityUnitRepository,
  type AuthorityUnitRepository,
} from "../src/modules/authority/authority-unit.repository.js";
import { createAuthorityUnitRouter } from "../src/modules/authority/authority-unit.routes.js";
import {
  AuthorityUnitService,
  createDefaultAuthorityUnitService,
  createMemoryAuthorityUnitService,
  resetAuthorityUnitRuntimeForTests,
} from "../src/modules/authority/authority-unit.service.js";
import { AuthorityUnitError, type AuthorityUnitActorContext } from "../src/modules/authority/authority-unit.types.js";

// B-SEG-RECORTE-PATIO F10c — portão de escrita da unidade de autoridade, em memória e pela composição.
const actor: AuthorityUnitActorContext = { tenantId: randomUUID(), userId: randomUUID() };
const reader = (...rows: Awaited<ReturnType<UserAccessScopeReader["listByUserForTenant"]>>): UserAccessScopeReader => ({
  listByUserForTenant: async () => rows,
});
const RESTRICTED: Record<string, UserAccessScopeReader> = {
  yard: reader({ scope_type: "YARD", yard_id: randomUUID() }),
  branch: reader({ scope_type: "BRANCH", branch_id: randomUUID() }),
  authority: reader({ scope_type: "AUTHORITY", jurisdiction_profile_id: randomUUID() }),
  none: reader(),
};

async function fixture() {
  const memory = new InMemoryAuthorityUnitRepository();
  const unit = await memory.create({
    tenantId: actor.tenantId, kind: "ORGAO", name: "Órgão", parentUnitId: null, defaultYardId: randomUUID(), createdBy: null,
  });
  const calls: string[] = [];
  const repository = new Proxy<AuthorityUnitRepository>(memory, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(String(key));
        return (value as (...input: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { repository, unit, calls };
}

async function failure(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof AuthorityUnitError, String(error));
    return { statusCode: error.statusCode, code: error.code, reason: error.reason, message: error.message };
  }
  return assert.fail("a escrita deveria ter sido recusada");
}

test("T-F10c-SVC/write-gate: sem organização inteira, criar, alterar e desativar dão o mesmo 403 antes do parse e da busca", async () => {
  for (const [name, scopeReader] of Object.entries(RESTRICTED)) {
    const { repository, unit, calls } = await fixture();
    const service = new AuthorityUnitService(repository, scopeReader);
    const refused = [
      await failure(() => service.create(actor, { kind: "ORGAO", name: "Novo" })),
      await failure(() => service.create(actor, {})),
      await failure(() => service.update(actor, unit.id, { name: "Outro" })),
      await failure(() => service.update(actor, randomUUID(), { name: "Outro" })),
      await failure(() => service.update(actor, unit.id, { kind: "INVALIDO" })),
      await failure(() => service.deactivate(actor, unit.id)),
      await failure(() => service.deactivate(actor, randomUUID())),
    ];
    for (const error of refused) {
      assert.deepEqual({ statusCode: error.statusCode, code: error.code, reason: error.reason }, { statusCode: 403, code: "FORBIDDEN", reason: "org_scope_forbidden" }, name);
      assert.deepEqual(error, refused[0], name);
    }
    assert.deepEqual(calls, [], `${name}: nenhuma consulta nem escrita no repositório`);
  }
});

test("T-F10c-SVC/no-reader: sem leitor a escrita dá 503 antes do repositório", async () => {
  const { repository, unit, calls } = await fixture();
  const service = new AuthorityUnitService(repository);
  for (const run of [
    () => service.create(actor, { kind: "ORGAO", name: "Novo" }),
    () => service.update(actor, unit.id, { name: "Outro" }),
    () => service.deactivate(actor, unit.id),
  ]) {
    const error = await failure(run);
    assert.deepEqual([error.statusCode, error.reason], [503, "scope_reader_unavailable"]);
  }
  assert.deepEqual(calls, []);
});

test("T-F10c-SVC/read-open: lista, detalhe e descendentes do portal não consultam o leitor de alcance", async () => {
  const { repository, unit } = await fixture();
  const forbidden: UserAccessScopeReader = {
    listByUserForTenant: async () => assert.fail("a leitura não pode consultar o alcance"),
  };
  for (const service of [new AuthorityUnitService(repository, forbidden), new AuthorityUnitService(repository)]) {
    assert.deepEqual((await service.list(actor)).map((item) => item.id), [unit.id]);
    assert.equal((await service.get(actor, unit.id)).id, unit.id);
    assert.deepEqual(await service.descendantUnitIds(actor.tenantId, unit.id), [unit.id]);
  }
});

test("T-F10c-SVC/org-write: organização inteira cria, altera e desativa; id de outra organização segue 404", async () => {
  const { repository } = await fixture();
  const service = new AuthorityUnitService(repository, reader({ scope_type: "ORGANIZATION" }));
  const created = await service.create(actor, { kind: "ORGAO", name: "Novo órgão", default_yard_id: randomUUID() });
  assert.equal((await service.update(actor, created.id, { name: "Renomeado" })).name, "Renomeado");
  assert.equal((await service.deactivate(actor, created.id)).isActive, false);
  const outsider = { tenantId: randomUUID(), userId: randomUUID() };
  assert.equal((await failure(() => service.update(outsider, created.id, { name: "Invasão" }))).statusCode, 404);
  assert.equal((await failure(() => service.deactivate(outsider, created.id))).statusCode, 404);
});

test("T-F10c-COMPOSE/memory: o default em memória traz leitor ORGANIZATION explícito", async () => {
  resetAuthorityUnitRuntimeForTests();
  for (const service of [createMemoryAuthorityUnitService(), await createDefaultAuthorityUnitService()]) {
    assert.equal((await service.create(actor, { kind: "ORGAO", name: "Pela memória", default_yard_id: randomUUID() })).isActive, true);
  }
  resetAuthorityUnitRuntimeForTests();
});

test("T-F10c-COMPOSE/prisma: rota → default → fábrica → leitor e repositório no mesmo cliente", () => {
  const parse = (path: string) => ts.createSourceFile(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const body = (source: ts.SourceFile, name: string) => {
    const found = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(found, `função ${name}`);
    return found;
  };
  const collect = (root: ts.Node) => {
    const news: string[] = [];
    const calls: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isNewExpression(node)) news.push(`${node.expression.getText()}(${(node.arguments ?? []).map((arg) => arg.getText()).join(", ")})`);
      if (ts.isCallExpression(node)) calls.push(`${node.expression.getText()}(${node.arguments.map((arg) => arg.getText()).join(", ")})`);
      ts.forEachChild(node, visit);
    };
    visit(root);
    return { news, calls };
  };
  const service = parse("src/modules/authority/authority-unit.service.ts");
  assert.ok(collect(body(service, "createDefaultAuthorityUnitService")).calls.includes("buildPrismaAuthorityUnitService(prisma)"));
  assert.deepEqual(collect(body(service, "buildPrismaAuthorityUnitService")).news, [
    "RlsUserAccessScopeRepository(client)",
    "AuthorityUnitService(new PrismaAuthorityUnitRepository(client), scopeReader)",
    "PrismaAuthorityUnitRepository(client)",
  ]);
  const router = body(parse("src/modules/authority/authority-unit.routes.ts"), "createAuthorityUnitRouter");
  assert.equal(router.parameters[0]?.initializer?.getText(), "createDefaultAuthorityUnitService");
  assert.ok(collect(router).news.includes("AuthorityUnitController(resolveService)"));
});

test("T-F10c-REG: o contrato inclui as duas portas de vínculo e mantém a desativação no PATCH", () => {
  const stack = createAuthorityUnitRouter().stack as unknown as Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
  const routes = stack.flatMap(({ route }) => (route ? Object.keys(route.methods).map((method) => `${method.toUpperCase()} ${route.path}`) : []));
  assert.deepEqual(routes.sort(), [
    "GET /authority-units",
    "GET /authority-units/:unitId",
    "GET /authority-units/:unitId/yards",
    "PATCH /authority-units/:unitId",
    "POST /authority-units",
    "PUT /authority-units/:unitId/yards",
  ]);
});
