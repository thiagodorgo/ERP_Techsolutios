import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// B-LEG-M06-01 fatia 01c-S (servidor) — tela `screen:patios.auctions` só para perfis `legacy_*`.
// O manager (perfil não-legado) NÃO carrega a chave de tela do pátio: lê por impound:read e escreve por
// auction:manage sem depender da tela. A tela continua obrigatória para qualquer papel `legacy_*` (S2).
import { AuctionEventService, getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";

const permissions = "screen:patios.auctions,auction:manage,impound:read";

type Reply = { status: number; body: Record<string, unknown> };

async function withApp(run: (base: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

// `permissionList = null` omite x-permissions: o papel decide pelo catálogo real.
async function request(base: string, method: string, path: string, tenantId: string, actorId: string,
  body?: unknown, permissionList: string | null = permissions, role = "tenant_admin"): Promise<Reply> {
  const response = await fetch(`${base}/api/v1/auction-events${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": role,
      ...(permissionList === null ? {} : { "x-permissions": permissionList }),
      "x-screen-path": "/patios/leiloes",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

function reason(reply: Reply): unknown {
  return (reply.body.error as { reason?: unknown } | undefined)?.reason;
}

async function seedProcess(tenantId: string): Promise<string> {
  const id = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id,
    tenantId,
    vehicleUnidentified: true,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade",
    custodySeqHead: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
  return id;
}

async function seedDraft(tenantId: string, actorId: string, withLot = false): Promise<string> {
  const repo = getMemoryAuctionEventRepositoryForTests();
  const created = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: null,
    name: "Leilão da tela",
    auctionOn: new Date("2026-12-20T03:00:00.000Z"),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  if (withLot) await repo.addLot(tenantId, created.event.id, await seedProcess(tenantId), actorId, "CONSERVED", null);
  return created.event.id;
}

const READ_ROLES = new Set([
  "super_admin", "tenant_admin", "manager", "technician", "field_dispatcher", "viewer",
  "platform_admin", "operator", "field_technician", "auditor",
  "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator",
  "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
]);

const WRITE_ROLES = new Set([
  "super_admin", "tenant_admin", "manager", "platform_admin",
  "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor",
  "legacy_unit_manager", "legacy_unit_authority_manager",
]);

// T-01c-S-01 — manager (perfil NÃO-legado, sem a chave de tela do pátio) opera as 13 rotas de /auction-events
// pelo catálogo real: 5 leituras 200 e as 8 escritas nominais (cada uma com o seu resultado esperado, nunca 403).
test("T-01c-S-01 manager sem tela: 13 rotas de /auction-events operam pelo catálogo real (tela só legado)", async () => {
  const tenantId = randomUUID();
  const managerId = randomUUID();

  const publishEvent = await seedDraft(tenantId, managerId, true);
  const patchEvent = await seedDraft(tenantId, managerId);
  const cancelEvent = await seedDraft(tenantId, managerId);
  const lotsEvent = await seedDraft(tenantId, managerId);
  const resultsEvent = await seedDraft(tenantId, managerId);
  const importEvent = await seedDraft(tenantId, managerId);
  const withdrawEvent = await seedDraft(tenantId, managerId);

  await withApp(async (base) => {
    const as = (method: string, path: string, body?: unknown) => request(base, method, path, tenantId, managerId, body, null, "manager");

    // 5 leituras.
    assert.equal((await as("GET", "")).status, 200);
    assert.equal((await as("GET", "/summary")).status, 200);
    assert.equal((await as("GET", `/${publishEvent}`)).status, 200);
    assert.equal((await as("GET", `/${publishEvent}/lots`)).status, 200);
    assert.equal((await as("GET", `/${publishEvent}/eligible`)).status, 200);

    // 8 escritas — nunca 403.
    const created = await as("POST", "", { name: "Novo pelo manager", auction_on: "2026-12-21", client_action_id: randomUUID() });
    assert.equal(created.status, 201, JSON.stringify(created));

    const patch = await as("PATCH", `/${patchEvent}`, { expectedVersion: 1, name: "Editado pelo manager" });
    assert.equal(patch.status, 200, JSON.stringify(patch));
    assert.equal(patch.body.version, 2);

    const cancel = await as("POST", `/${cancelEvent}/cancel`, { expectedVersion: 1, reason: "Certame suspenso" });
    assert.equal(cancel.status, 200, JSON.stringify(cancel));
    assert.equal(cancel.body.status, "CANCELLED");

    const lot = await as("POST", `/${lotsEvent}/lots`, { process_id: await seedProcess(tenantId) });
    assert.equal(lot.status, 201, JSON.stringify(lot));

    const published = await as("POST", `/${publishEvent}/publish`, { expectedVersion: 1, edict_on: "2026-12-18" });
    assert.equal(published.status, 200, JSON.stringify(published));
    assert.equal(published.body.status, "PUBLISHED");

    const results = await as("POST", `/${resultsEvent}/results`, { results: [] });
    assert.equal(results.status, 422, JSON.stringify(results));
    assert.equal(reason(results), "results_empty");

    const imported = await as("POST", `/${importEvent}/result-import`, { content: "" });
    assert.equal(imported.status, 422, JSON.stringify(imported));
    assert.equal(reason(imported), "file_empty");

    const withdrawn = await as("POST", `/${withdrawEvent}/lots/${randomUUID()}/withdraw`, { expectedVersion: 1, reason: "Retirada" });
    assert.equal(withdrawn.status, 404, JSON.stringify(withdrawn));
    assert.equal(reason(withdrawn), "lot_not_found");
  });

  // Mesmo caminho de produção (JWT assinado + gate de módulo): manager com módulo patios LÊ lista e resumo 200.
  const { abrirArnesDoGate } = await import("./helpers/san3-18-gate.js");
  const gate = await abrirArnesDoGate();
  try {
    const comPatios = gate.criarOrganizacao(["patios"]);
    const user = gate.criarUsuario(comPatios.id, ["manager"]);
    const token = await gate.token({ tenantId: comPatios.id, userId: user.id, email: user.email, roles: ["manager"] });
    const list = await gate.chamar("GET", "/api/v1/auction-events", { token, headers: { "x-screen-path": "/patios/leiloes" } });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const summary = await gate.chamar("GET", "/api/v1/auction-events/summary", { token, headers: { "x-screen-path": "/patios/leiloes" } });
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    assert.equal(typeof summary.body?.active, "number");
    assert.ok(Array.isArray(summary.body?.branches));
    assert.ok("next_event" in (summary.body ?? {}));
  } finally {
    await gate.fechar();
  }
});

// T-01c-S-02 — perfil `legacy_*` SEM a tela `screen:patios.auctions` no conjunto efetivo de permissões fica 403
// (permission_required) em TODAS as rotas, mesmo tendo impound:read/auction:manage; nada é escrito.
test("T-01c-S-02 legado sem tela: 403 nas 13 rotas e estado intacto; com tela (catálogo) lê 200", async () => {
  const tenantId = randomUUID();
  const seedActor = randomUUID();
  const eventId = await seedDraft(tenantId, seedActor, true);
  const repo = getMemoryAuctionEventRepositoryForTests();

  await withApp(async (base) => {
    // legado que TEM auction:manage + impound:read no catálogo, mas o conjunto explícito omite a tela.
    const stripped = async (method: string, path: string, body?: unknown) =>
      request(base, method, path, tenantId, randomUUID(), body, "impound:read,auction:manage", "legacy_yard_operator");
    const routes: Array<[string, string, unknown?]> = [
      ["GET", ""], ["GET", "/summary"], ["GET", `/${eventId}`], ["GET", `/${eventId}/lots`], ["GET", `/${eventId}/eligible`],
      ["POST", "", { name: "Invadir", auction_on: "2026-12-21", client_action_id: randomUUID() }],
      ["PATCH", `/${eventId}`, { expectedVersion: 1, name: "Invadir" }],
      ["POST", `/${eventId}/cancel`, { expectedVersion: 1, reason: "Invadir" }],
      ["POST", `/${eventId}/lots`, { process_id: randomUUID() }],
      ["POST", `/${eventId}/publish`, { expectedVersion: 1, edict_on: "2026-12-18" }],
      ["POST", `/${eventId}/results`, { results: [] }],
      ["POST", `/${eventId}/result-import`, { content: "" }],
      ["POST", `/${eventId}/lots/${randomUUID()}/withdraw`, { expectedVersion: 1, reason: "Invadir" }],
    ];
    for (const [method, path, body] of routes) {
      const reply = await stripped(method, path, body);
      assert.equal(reply.status, 403, `${method} ${path} ${JSON.stringify(reply)}`);
      assert.equal(reason(reply), "permission_required");
    }

    // legado SOMENTE leitor, com x-permissions sem tela: leituras 403 também (a tela é exigida antes do impound:read).
    const consultation = (method: string, path: string) =>
      request(base, method, path, tenantId, randomUUID(), undefined, "impound:read", "legacy_consultation");
    assert.equal((await consultation("GET", "")).status, 403);
    assert.equal((await consultation("GET", `/${eventId}`)).status, 403);

    // Estado preservado: a rajada de 403 não escreveu.
    const after = await repo.get(tenantId, eventId);
    assert.equal(after?.status, "DRAFT");
    assert.equal(after?.version, 1);
    assert.equal((await repo.changes(tenantId, eventId)).length, 1);
    const lots = await repo.listLots(tenantId, eventId, 0, 10);
    assert.equal(lots.total, 1);

    // Controle positivo: o MESMO papel legado com a tela no catálogo (sem x-permissions) lê 200.
    const withScreen = (method: string, path: string) => request(base, method, path, tenantId, randomUUID(), undefined, null, "legacy_yard_operator");
    assert.equal((await withScreen("GET", "")).status, 200);
    assert.equal((await withScreen("GET", `/${eventId}`)).status, 200);
  });
});

// T-01c-S-04 — matriz 31 papéis × 13 rotas contra o mapa aprovado: leitura 17, escrita 9, ninguém perde.
test("T-01c-S-04 matriz 31x13: leituras 17, escritas 9, nenhuma regressão (PERDEM=0)", async () => {
  const allRoles = Object.keys(ROLE_PERMISSIONS).sort();
  assert.equal(allRoles.length, 31);

  const readOk = new Set<string>();
  const writeOk = new Set<string>();

  await withApp(async (base) => {
    for (const role of allRoles) {
      const tenantId = randomUUID();
      const actorId = randomUUID();
      const eventId = await seedDraft(tenantId, actorId, true);
      const as = (method: string, path: string, body?: unknown) => request(base, method, path, tenantId, actorId, body, null, role);

      const canRead = READ_ROLES.has(role);
      const reads = [
        await as("GET", ""),
        await as("GET", "/summary"),
        await as("GET", `/${eventId}`),
        await as("GET", `/${eventId}/lots`),
        await as("GET", `/${eventId}/eligible`),
      ];
      for (const reply of reads) assert.equal(reply.status, canRead ? 200 : 403, `${role} leitura ${JSON.stringify(reply)}`);
      if (reads.every((reply) => reply.status === 200)) readOk.add(role);

      const canWrite = WRITE_ROLES.has(role);
      const writes = [
        await as("POST", "", { name: `Novo ${role}`.slice(0, 50), auction_on: "2026-06-30", client_action_id: randomUUID() }),
        await as("PATCH", `/${eventId}`, { expectedVersion: 1, name: "Editado" }),
        await as("POST", `/${eventId}/cancel`, { expectedVersion: 1, reason: "Cancelado" }),
        await as("POST", `/${eventId}/lots`, { process_id: await seedProcess(tenantId) }),
        await as("POST", `/${eventId}/publish`, { expectedVersion: 1, edict_on: "2026-12-18" }),
        await as("POST", `/${eventId}/results`, { results: [] }),
        await as("POST", `/${eventId}/result-import`, { content: "" }),
        await as("POST", `/${eventId}/lots/${randomUUID()}/withdraw`, { expectedVersion: 1, reason: "Retirada" }),
      ];
      for (const reply of writes) assert.equal(reply.status === 403, !canWrite, `${role} escrita ${JSON.stringify(reply)}`);
      if (writes.every((reply) => reply.status !== 403)) writeOk.add(role);
    }
  });

  assert.deepEqual([...readOk].sort(), [...READ_ROLES].sort(), "papéis que leem");
  assert.deepEqual([...writeOk].sort(), [...WRITE_ROLES].sort(), "papéis que escrevem");
  assert.equal(readOk.size, 17, "leituras");
  assert.equal(writeOk.size, 9, "escritas");
});

// T-01c-S-05 — fora do pátio/filial do ator OU de outra organização: publish 404 ANTES de qualquer escrita.
test("T-01c-S-05 publish por ator de fora do escopo devolve 404 e não escreve", async () => {
  const tenantId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const seedActor = randomUUID();

  // (a) Filial: ator reduzido à filial A não publica evento da filial B (mesmo 404 de evento inexistente).
  const branchA = (await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial A", code: `A-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial B", code: `B-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const eventB = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchB,
    name: "Evento B",
    auctionOn: new Date("2026-12-20T03:00:00.000Z"),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  await repo.addLot(tenantId, eventB.event.id, await seedProcess(tenantId), seedActor, "CONSERVED", null);

  const service = new AuctionEventService(repo, branchReader(branchA));
  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  await assert.rejects(
    service.publish(actor(tenantId), eventB.event.id, { expectedVersion: 1, edict_on: "2026-12-18" }),
    err404,
  );
  const afterBranch = await repo.get(tenantId, eventB.event.id);
  assert.equal(afterBranch?.status, "DRAFT");
  assert.equal(afterBranch?.version, 1);
  assert.equal((await repo.changes(tenantId, eventB.event.id)).length, 1);

  // (b) Organização: outra organização na rota publish recebe 404 e nada grava.
  const orgEventId = await seedDraft(tenantId, seedActor, true);
  await withApp(async (base) => {
    const otherOrg = await request(base, "POST", `/${orgEventId}/publish`, randomUUID(), randomUUID(),
      { expectedVersion: 1, edict_on: "2026-12-18" });
    assert.equal(otherOrg.status, 404, JSON.stringify(otherOrg));
    const after = await repo.get(tenantId, orgEventId);
    assert.equal(after?.status, "DRAFT");
    assert.equal(after?.version, 1);
  });
});

function actor(tenantId: string): AuctionActorContext {
  return { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] };
}

function branchReader(branchId: string): UserAccessScopeReader {
  return { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchId }] };
}