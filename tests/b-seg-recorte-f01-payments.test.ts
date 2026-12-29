import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import {
  ImpoundPaymentService,
  ORGANIZATION_SCOPE_READER,
  createMemoryImpoundPaymentService,
  resetImpoundPaymentRuntimeForTests,
  type ImpoundProcessScopePort,
} from "../src/modules/impound-payments/impound-payment.service.js";
import { PAYMENT_METHODS, type ImpoundPaymentActorContext, type PaymentConnectionPort } from "../src/modules/impound-payments/impound-payment.types.js";

// B-SEG-RECORTE-PATIO F01 — pagamentos on-line do processo com recorte de pátio (job `backend`, sem banco).
//   T-F01-SVC        o portão de processo vem ANTES de repositório, conta, corpo, trava, idempotência e escrita, nas 3 portas.
//   T-F01-NO-READER  sem leitor (ou sem o portão montado sobre ele) → 503 scope_reader_unavailable antes de QUALQUER efeito,
//                    inclusive para ORGANIZATION.
//   T-F01-MEMORY-ORG a composição de memória monta o leitor ORGANIZATION explícito e o portão do processo de verdade.
//   T-F01-COMPOSE    guarda por AST: app → router → default → builder → leitor canônico e portão no MESMO client/leitor.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CPF = "529.982.247-25";
const BODY = { payerName: "Maria da Silva", payerDocument: CPF };

type Spy = { readonly calls: string[] };

function orgActor(tenantId = randomUUID()): ImpoundPaymentActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] };
}

function spyRepository(spy: Spy): InMemoryImpoundPaymentRepository {
  const yardId = randomUUID();
  const repository = new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => {
      spy.calls.push("repository.processState");
      return { processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId };
    },
    settleableDue: async () => {
      spy.calls.push("repository.settleableDue");
      return { dueCents: 35_000, currency: "BRL", overAccruedUnreconciled: false };
    },
  });
  for (const method of ["processExists", "listByProcess", "findById", "findLiveByProcess", "withProcessLock"] as const) {
    const original = (repository as unknown as Record<string, (...args: unknown[]) => unknown>)[method]!.bind(repository);
    (repository as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      spy.calls.push(`repository.${method}`);
      return original(...args);
    };
  }
  return repository;
}

function spyPorts(spy: Spy): { connections: PaymentConnectionPort; gate: { isEnabled(tenantId: string): Promise<boolean> } } {
  return {
    connections: {
      resolve: async (tenantId) => {
        spy.calls.push("connections.resolve");
        return { ok: true, account: { scope: "organization", connectionId: randomUUID(), ownerTenantId: tenantId }, provider: "asaas", methods: PAYMENT_METHODS };
      },
    },
    gate: {
      isEnabled: async () => {
        spy.calls.push("gate.isEnabled");
        return true;
      },
    },
  };
}

function spyReader(spy: Spy, rows: Awaited<ReturnType<UserAccessScopeReader["listByUserForTenant"]>>): UserAccessScopeReader {
  return {
    listByUserForTenant: async () => {
      spy.calls.push("reader.listByUserForTenant");
      return rows;
    },
  };
}

function processGate(spy: Spy, outcome: "outside" | "inside"): ImpoundProcessScopePort {
  return {
    get: async () => {
      spy.calls.push("processes.get");
      if (outcome === "outside") throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
      return {};
    },
  };
}

async function failure(work: () => Promise<unknown>): Promise<{ status?: number; reason?: string }> {
  try {
    await work();
  } catch (error) {
    return { status: (error as { statusCode?: number }).statusCode, reason: (error as { reason?: string }).reason };
  }
  return { reason: "resolved" };
}

test("T-F01-SVC: processo fora do recorte → 404 process_not_found nas 3 portas, antes do repositório, da conta, do corpo e de toda escrita", async () => {
  for (const port of ["getLive", "list", "create"] as const) {
    const spy: Spy = { calls: [] };
    const repository = spyRepository(spy);
    const ports = spyPorts(spy);
    const service = new ImpoundPaymentService(repository, ports.connections, ports.gate, undefined, spyReader(spy, [{ scope_type: "YARD", yard_id: randomUUID() }]), processGate(spy, "outside"));
    const actor = orgActor();
    const outcome = await failure(() =>
      port === "create" ? service.create(actor, randomUUID(), BODY) : service[port](actor, randomUUID()),
    );
    assert.deepEqual(outcome, { status: 404, reason: "process_not_found" }, port);
    // Ordem: no create, só o portão do CANAL (a) — que responde igual para qualquer processo — precede o portão de pátio.
    assert.deepEqual(spy.calls, port === "create" ? ["gate.isEnabled", "processes.get"] : ["processes.get"], `${port}: ${spy.calls.join(" → ")}`);
    assert.deepEqual(repository.allIntentsForTests(), []);
    assert.deepEqual(repository.allRefsForTests(), []);
    assert.deepEqual(repository.outboxForTests(), []);
  }
});

test("T-F01-SVC: processo dentro do recorte → o portão roda PRIMEIRO e só então o repositório (controle positivo das 3 portas)", async () => {
  const expected: Record<string, readonly string[]> = {
    getLive: ["processes.get", "repository.processExists", "repository.processState", "repository.listByProcess"],
    list: ["processes.get", "repository.processExists", "repository.processState", "repository.listByProcess"],
    create: ["gate.isEnabled", "processes.get", "connections.resolve", "repository.withProcessLock"],
  };
  for (const port of ["getLive", "list", "create"] as const) {
    const spy: Spy = { calls: [] };
    const repository = spyRepository(spy);
    const ports = spyPorts(spy);
    const service = new ImpoundPaymentService(repository, ports.connections, ports.gate, undefined, spyReader(spy, [{ scope_type: "ORGANIZATION" }]), processGate(spy, "inside"));
    const actor = orgActor();
    if (port === "create") {
      const intent = await service.create(actor, randomUUID(), BODY);
      assert.equal(intent.status, "pending");
    } else {
      await service[port](actor, randomUUID());
    }
    assert.deepEqual(spy.calls.slice(0, expected[port]!.length), expected[port], `${port}: ${spy.calls.join(" → ")}`);
  }
});

test("T-F01-SVC: ator sem usuário não resolve recorte → 404, sem chamar o portão nem o repositório", async () => {
  const spy: Spy = { calls: [] };
  const repository = spyRepository(spy);
  const service = new ImpoundPaymentService(repository, undefined, undefined, undefined, spyReader(spy, [{ scope_type: "ORGANIZATION" }]), processGate(spy, "inside"));
  const actor = { ...orgActor(), userId: "" };
  assert.deepEqual(await failure(() => service.list(actor, randomUUID())), { status: 404, reason: "process_not_found" });
  assert.deepEqual(spy.calls, []);
});

test("T-F01-NO-READER: sem leitor → 503 scope_reader_unavailable nas 3 portas, antes de qualquer consulta, escrita ou auditoria (ator ORGANIZATION)", async () => {
  const compositions = {
    "sem leitor e sem portão": (repository: InMemoryImpoundPaymentRepository, spy: Spy) => {
      const ports = spyPorts(spy);
      return new ImpoundPaymentService(repository, ports.connections, ports.gate);
    },
    "portão sem leitor": (repository: InMemoryImpoundPaymentRepository, spy: Spy) => {
      const ports = spyPorts(spy);
      return new ImpoundPaymentService(repository, ports.connections, ports.gate, undefined, undefined, processGate(spy, "inside"));
    },
    "leitor sem portão": (repository: InMemoryImpoundPaymentRepository, spy: Spy) => {
      const ports = spyPorts(spy);
      return new ImpoundPaymentService(repository, ports.connections, ports.gate, undefined, spyReader(spy, [{ scope_type: "ORGANIZATION" }]));
    },
  };
  for (const [label, compose] of Object.entries(compositions)) {
    for (const port of ["getLive", "list", "create"] as const) {
      const spy: Spy = { calls: [] };
      const repository = spyRepository(spy);
      const service = compose(repository, spy);
      const outcome = await failure(() => (port === "create" ? service.create(orgActor(), randomUUID(), BODY) : service[port](orgActor(), randomUUID())));
      assert.deepEqual(outcome, { status: 503, reason: "scope_reader_unavailable" }, `${label} · ${port}`);
      assert.deepEqual(spy.calls, [], `${label} · ${port}: ${spy.calls.join(" → ")}`);
      assert.deepEqual([repository.allIntentsForTests(), repository.allRefsForTests(), repository.outboxForTests()], [[], [], []]);
    }
  }
});

test("T-F01-MEMORY-ORG: a composição de memória usa o leitor ORGANIZATION explícito e o portão real do processo", async () => {
  resetImpoundRuntimeForTests();
  resetImpoundPaymentRuntimeForTests();
  assert.deepEqual(await ORGANIZATION_SCOPE_READER.listByUserForTenant(randomUUID(), randomUUID()), [{ scope_type: "ORGANIZATION" }]);
  const tenantId = randomUUID();
  const process = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: new Date(),
    actorId: undefined,
  });
  const service = createMemoryImpoundPaymentService();
  assert.deepEqual(await service.list(orgActor(tenantId), process.id), [], "processo visível → lista, inclusive vazia");
  assert.equal(await service.getLive(orgActor(tenantId), process.id), null);
  assert.deepEqual(await failure(() => service.list(orgActor(randomUUID()), process.id)), { status: 404, reason: "process_not_found" }, "outra organização");
  assert.deepEqual(await failure(() => service.list(orgActor(tenantId), randomUUID())), { status: 404, reason: "process_not_found" }, "inexistente");
});

// ── T-F01-COMPOSE: AST, sem busca textual ────────────────────────────────────────────────────────────────────────────

function parse(relative: string): ts.SourceFile {
  return ts.createSourceFile(relative, readFileSync(path.join(ROOT, relative), "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
}

function functionNamed(file: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const found = file.statements.filter((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.equal(found.length, 1, `${file.fileName}: função ${name}`);
  return found[0]!;
}

function descendants(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  const walk = (current: ts.Node) => {
    out.push(current);
    ts.forEachChild(current, walk);
  };
  ts.forEachChild(node, walk);
  return out;
}

function callsTo(node: ts.Node, callee: string): ts.CallExpression[] {
  return descendants(node).filter((item): item is ts.CallExpression => ts.isCallExpression(item) && ts.isIdentifier(item.expression) && item.expression.text === callee);
}

function newsOf(node: ts.Node, ctor: string): ts.NewExpression[] {
  return descendants(node).filter((item): item is ts.NewExpression => ts.isNewExpression(item) && ts.isIdentifier(item.expression) && item.expression.text === ctor);
}

function isIdentifier(node: ts.Node | undefined, text: string): boolean {
  return !!node && ts.isIdentifier(node) && node.text === text;
}

function isNewWithClient(node: ts.Node | undefined, ctor: string, client: string): boolean {
  return !!node && ts.isNewExpression(node) && isIdentifier(node.expression, ctor) && node.arguments?.length === 1 && isIdentifier(node.arguments[0], client);
}

test("T-F01-COMPOSE: app → router → default → builder(prisma) → leitor canônico, portão e repositório no MESMO client e leitor", () => {
  const service = parse("src/modules/impound-payments/impound-payment.service.ts");

  // default (Prisma) → createPrismaImpoundPaymentService → buildPrismaImpoundPaymentService(prisma)
  const defaultFn = functionNamed(service, "createDefaultImpoundPaymentService");
  assert.equal(callsTo(defaultFn, "createPrismaImpoundPaymentService").length, 1, "o default não chama a composição Prisma");
  const prismaFn = functionNamed(service, "createPrismaImpoundPaymentService");
  const builds = callsTo(prismaFn, "buildPrismaImpoundPaymentService");
  assert.equal(builds.length, 1, "a composição Prisma não chama a builder");
  assert.equal(builds[0]!.arguments.length, 2);
  assert.ok(isIdentifier(builds[0]!.arguments[0], "prisma"), "a builder não recebe o Prisma global");
  const ports = builds[0]!.arguments[1]!;
  assert.ok(ts.isObjectLiteralExpression(ports));
  const requery = ports.properties.find((property) => ts.isMethodDeclaration(property) && isIdentifier(property.name, "requery"));
  assert.ok(requery && ts.isMethodDeclaration(requery));
  const queries = callsTo(requery, "createRuntimePatioRequery");
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0]!.arguments.map((arg) => arg.getText(service)), ["prisma", "intent", "revalidateScope"]);
  const prismaImport = descendants(prismaFn).some(
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === "../../database/prisma.js",
  );
  assert.ok(prismaImport, "o Prisma global não vem de database/prisma.js");
  for (const fn of [defaultFn, prismaFn]) {
    assert.equal(newsOf(fn, "ImpoundPaymentService").length, 0, `${fn.name?.text}: serviço Prisma montado fora da builder`);
  }

  // builder: um client; leitor canônico, ImpoundService (portão) e repositório sobre ele
  const builder = functionNamed(service, "buildPrismaImpoundPaymentService");
  const client = builder.parameters[0]?.name;
  assert.ok(client && ts.isIdentifier(client), "a builder não recebe client");
  const clientName = (client as ts.Identifier).text;
  const readerDecl = descendants(builder).filter((node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && isIdentifier(node.name, "scopeReader"));
  assert.equal(readerDecl.length, 1);
  assert.ok(isNewWithClient(readerDecl[0]!.initializer, "RlsUserAccessScopeRepository", clientName), "scopeReader não é new RlsUserAccessScopeRepository(client)");
  const gates = newsOf(builder, "ImpoundService");
  assert.equal(gates.length, 1, "um portão de processo só");
  assert.ok(isNewWithClient(gates[0]!.arguments?.[0], "RlsPrismaImpoundRepository", clientName), "o portão não usa o mesmo client");
  assert.ok(isIdentifier(gates[0]!.arguments?.[2], "scopeReader"), "o portão não usa o mesmo leitor");
  const processesDecl = descendants(builder).filter((node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && isIdentifier(node.name, "processes"));
  assert.equal(processesDecl.length, 1);
  assert.ok(processesDecl[0]!.initializer && descendants(processesDecl[0]!.initializer).includes(gates[0]!), "processes não é o portão montado na builder");
  const services = newsOf(builder, "ImpoundPaymentService");
  assert.equal(services.length, 1);
  const args = services[0]!.arguments ?? [];
  const repository = args[0];
  assert.ok(repository && ts.isNewExpression(repository) && isIdentifier(repository.expression, "RlsPrismaImpoundPaymentRepository"));
  assert.equal(repository.arguments?.length, 2);
  assert.ok(isIdentifier(repository.arguments?.[0], clientName), "o repositório não usa o mesmo client");
  assert.equal(repository.arguments?.[1]?.getText(service), "ports.ledgerInputsInTransaction");
  const ledgerInputs = ports.properties.find(property =>
    ts.isPropertyAssignment(property) && isIdentifier(property.name, "ledgerInputsInTransaction"));
  assert.ok(ledgerInputs && ts.isPropertyAssignment(ledgerInputs));
  assert.ok(isIdentifier(ledgerInputs.initializer, "createPrismaImpoundLedgerInputs"));
  assert.ok(isIdentifier(args[4], "scopeReader"), "o serviço não recebe o leitor");
  assert.ok(isIdentifier(args[5], "processes"), "o serviço não recebe o portão");

  assert.equal(args[8]?.getText(service), "ports.requery");

  // memória: leitor ORGANIZATION explícito, o mesmo no serviço e no portão
  const memory = functionNamed(service, "createMemoryImpoundPaymentService");
  const memoryServices = newsOf(memory, "ImpoundPaymentService");
  assert.equal(memoryServices.length, 1);
  assert.ok(isIdentifier(memoryServices[0]!.arguments?.[4], "scopeReader") && isIdentifier(memoryServices[0]!.arguments?.[5], "processes"));
  const memoryReader = descendants(memory).filter((node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && isIdentifier(node.name, "scopeReader"));
  assert.ok(isIdentifier(memoryReader[0]?.initializer, "ORGANIZATION_SCOPE_READER"), "memória sem leitor ORGANIZATION explícito");
  assert.ok(isIdentifier(newsOf(memory, "ImpoundService")[0]?.arguments?.[2], "scopeReader"), "portão de memória sem o mesmo leitor");

  // router: o padrão é o default de produção
  const routes = parse("src/modules/impound-payments/impound-payment.routes.ts");
  const router = functionNamed(routes, "createImpoundPaymentRouter");
  assert.ok(isIdentifier(router.parameters[0]?.initializer, "createDefaultImpoundPaymentService"), "o router não usa o default de produção");
  const controllers = newsOf(router, "ImpoundPaymentController");
  assert.equal(controllers.length, 1);
  assert.ok(isIdentifier(controllers[0]!.arguments?.[0], router.parameters[0]!.name.getText(routes)));

  // app: o router montado sem resolvedor injetado (usa o default)
  const app = parse("src/app.ts");
  const mounts = callsTo(app, "createImpoundPaymentRouter");
  assert.equal(mounts.length, 1, "o app monta o router de pagamentos uma vez");
  assert.equal(mounts[0]!.arguments.length, 0, "o app injeta outro resolvedor no lugar do default");
});
