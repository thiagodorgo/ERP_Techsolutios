import { seedEligibleProcess as openProcess } from "./helpers/auction-eligible-memory.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// B-LEG-M06-01 fatia 01a — evento e lote de leilão pela rota REAL (app inteiro, repositório de memória).
const permissions = "screen:patios.auctions,auction:manage,impound:read";
const fixtureBranches = new Map<string, string>();
async function branchFor(tenantId: string): Promise<string> {
  const existing = fixtureBranches.get(tenantId);
  if (existing) return existing;
  const branch = await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial", code: randomUUID(), kind: "FILIAL", status: "active" });
  fixtureBranches.set(tenantId, branch.id);
  return branch.id;
}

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

// `permissionList = null` omite x-permissions: o papel decide pelo catálogo real (T-10).
async function request(base: string, method: string, path: string, tenantId: string, actorId: string, body?: unknown,
  permissionList: string | null = permissions, role = "tenant_admin"): Promise<Reply> {
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  if (method === "POST" && path === "" && body && typeof body === "object") {
    body = { branch_id: await branchFor(tenantId), edict_on: "2026-01-01", ...body };
  }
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
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}


function items(reply: Reply): Array<Record<string, unknown>> {
  return reply.body.items as Array<Record<string, unknown>>;
}

test("T-01 evento: criar e repetir client_action_id devolve mesmo ID e uma linha de trilha", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const payload = { name: "Leilão de junho", auction_on: "2099-06-30", client_action_id: randomUUID() };
    const first = await request(base, "POST", "", tenantId, actorId, payload);
    const replay = await request(base, "POST", "", tenantId, actorId, { ...payload, name: "Outro nome no replay" });
    assert.equal(first.status, 201, JSON.stringify(first));
    assert.equal(replay.status, 200, JSON.stringify(replay));
    assert.equal(replay.body.id, first.body.id);
    assert.equal(replay.body.name, "Leilão de junho");
    assert.equal(first.body.status, "DRAFT");
    assert.equal(first.body.version, 1);
    const detail = await request(base, "GET", `/${first.body.id}`, tenantId, actorId);
    assert.equal((detail.body.changes as unknown[]).length, 1);
    // A chave é da pessoa: outro autor com a mesma chave cria outro evento.
    const otherActor = await request(base, "POST", "", tenantId, randomUUID(), payload);
    assert.equal(otherActor.status, 201, JSON.stringify(otherActor));
    assert.notEqual(otherActor.body.id, first.body.id);
  });
});

test("T-02 evento: lista busca, ordena e pagina mais de 101 registros", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    for (let index = 0; index < 105; index += 1) {
      const day = String((index % 28) + 1).padStart(2, "0");
      if (index === 0) {
        const { getMemoryAuctionEventRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
        await getMemoryAuctionEventRepositoryForTests().create(tenantId, actorId, randomUUID(), { branchId: null, name: "Evento 000", auctionOn: new Date("2026-06-01T00:00:00Z"), edictOn: null, classification: null, legacyClassificationLabel: null });
        continue;
      }
      const created = await request(base, "POST", "", tenantId, actorId, {
        name: `Evento ${String(index).padStart(3, "0")}`, auction_on: `2026-${index < 50 ? "06" : "07"}-${day}`,
        ...(index === 7 ? { edict_on: "2026-05-02", classification: "SCRAP" } : {}), client_action_id: randomUUID(),
      });
      assert.equal(created.status, 201, JSON.stringify(created));
    }
    const pageOne = await request(base, "GET", "?page=1&limit=100&sort=name&order=asc", tenantId, actorId);
    const pageTwo = await request(base, "GET", "?page=2&limit=100&sort=name&order=asc", tenantId, actorId);
    assert.equal(pageOne.status, 200);
    assert.equal(pageTwo.status, 200);
    assert.equal(pageOne.body.total, 105);
    assert.equal(items(pageOne).length, 100);
    assert.equal(items(pageTwo).length, 5);
    const names = [...items(pageOne), ...items(pageTwo)].map((row) => row.name);
    assert.deepEqual(names, Array.from({ length: 105 }, (_, index) => `Evento ${String(index).padStart(3, "0")}`));
    assert.equal(items(pageOne)[0].lot_count, 0);
    const desc = await request(base, "GET", "?limit=3&sort=name&order=desc", tenantId, actorId);
    assert.deepEqual(items(desc).map((row) => row.name), ["Evento 104", "Evento 103", "Evento 102"]);
    const byDate = await request(base, "GET", "?limit=100&sort=auction_on&order=asc", tenantId, actorId);
    const dates = items(byDate).map((row) => String(row.auction_on));
    assert.deepEqual(dates, [...dates].sort());
    const byEdict = await request(base, "GET", "?limit=2&sort=edict_on&order=desc", tenantId, actorId);
    assert.equal(items(byEdict)[0].name, "Evento 007", "edital vazio vai para o fim nas duas ordens");
    const searched = await request(base, "GET", "?search=Evento%20042", tenantId, actorId);
    assert.equal(searched.body.total, 1);
    assert.equal(items(searched)[0].name, "Evento 042");
    const byId = await request(base, "GET", `?search=${items(searched)[0].id}`, tenantId, actorId);
    assert.deepEqual(items(byId).map((row) => row.name), ["Evento 042"]);
    const byEdictDate = await request(base, "GET", "?search=2026-05-02", tenantId, actorId);
    assert.deepEqual(items(byEdictDate).map((row) => row.name), ["Evento 007"]);
    const byClass = await request(base, "GET", "?search=scrap", tenantId, actorId);
    assert.deepEqual(items(byClass).map((row) => row.name), ["Evento 007"]);
    const badSort = await request(base, "GET", "?sort=tenant_id", tenantId, actorId);
    assert.equal(badSort.status, 422);
  });
});

test("T-03 evento: PATCH exige versão, e após publicação exige motivo", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento original", auction_on: "2099-06-30", client_action_id: randomUUID(),
    });
    assert.equal(created.status, 201);
    const eventId = String(created.body.id);
    const first = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 1, name: "Evento editado", auction_on: "2026-07-01",
    });
    assert.equal(first.status, 200, JSON.stringify(first));
    assert.equal(first.body.version, 2);
    const stale = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 1, name: "Sobrescrita", auction_on: "2026-07-02",
    });
    assert.equal(stale.status, 409);
    const { getMemoryAuctionEventRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
    await getMemoryAuctionEventRepositoryForTests().publish(tenantId, eventId, actorId, new Date("2026-07-01T00:00:00Z"));
    const noReason = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 3, name: "Sem motivo", auction_on: "2026-07-02",
    });
    assert.equal(noReason.status, 422);
    const justified = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, {
      expectedVersion: 3, name: "Com motivo", auction_on: "2026-07-02", reason: "Correção de data",
    });
    assert.equal(justified.status, 200, JSON.stringify(justified));
    const detail = await request(base, "GET", `/${eventId}`, tenantId, actorId);
    const changes = detail.body.changes as Array<{ version: number; reason: string | null; before: { name: string }; after: { name: string } }>;
    assert.deepEqual(changes.map((row) => row.version), [1, 2, 3, 4]);
    assert.equal(changes[3].reason, "Correção de data");
    assert.equal(changes[3].before.name, "Evento editado");
    assert.equal(changes[3].after.name, "Com motivo");
  });
});

test("T-04 evento: cancelamento retira da lista ativa e preserva histórico e lotes", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento cancelável", auction_on: "2099-06-30", client_action_id: randomUUID(),
    });
    const eventId = String(created.body.id);
    const lot = await request(base, "POST", `/${eventId}/lots`, tenantId, actorId, { classification: "CONSERVED", process_id: await openProcess(tenantId, await branchFor(tenantId)) });
    assert.equal(lot.status, 201, JSON.stringify(lot));
    const noReason = await request(base, "POST", `/${eventId}/cancel`, tenantId, actorId, { expectedVersion: 1 });
    assert.equal(noReason.status, 422);
    const cancelled = await request(base, "POST", `/${eventId}/cancel`, tenantId, actorId, { expectedVersion: 1, reason: "Edital retirado" });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
    assert.equal(cancelled.body.status, "CANCELLED");
    assert.equal(cancelled.body.cancelled_reason, "Edital retirado");
    const list = await request(base, "GET", "", tenantId, actorId);
    assert.equal(list.body.total, 0);
    const withCancelled = await request(base, "GET", "?includeCancelled=true", tenantId, actorId);
    assert.equal(withCancelled.body.total, 1);
    const detail = await request(base, "GET", `/${eventId}`, tenantId, actorId);
    assert.equal(detail.body.status, "CANCELLED");
    assert.equal((detail.body.changes as unknown[]).length, 2);
    const lots = await request(base, "GET", `/${eventId}/lots`, tenantId, actorId);
    assert.deepEqual(items(lots).map((row) => [row.id, row.status]), [[lot.body.id, "CANCELLED"]]);
    const again = await request(base, "POST", `/${eventId}/cancel`, tenantId, actorId, { expectedVersion: 2, reason: "De novo" });
    assert.equal(again.status, 409);
  });
});

test("T-05 evento: três organizações — nenhuma lê, altera, cancela ou loteia o evento de outra", async () => {
  await withApp(async (base) => {
    const actorId = randomUUID();
    const [tenantA, tenantB, tenantC] = [randomUUID(), randomUUID(), randomUUID()];
    const created = await request(base, "POST", "", tenantA, actorId, {
      name: "Leilão reservado", auction_on: "2099-06-30", client_action_id: randomUUID(), tenant_id: tenantB,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    const eventId = String(created.body.id);
    const processA = await openProcess(tenantA, await branchFor(tenantA));
    assert.equal((await request(base, "POST", `/${eventId}/lots`, tenantA, actorId, { classification: "CONSERVED", process_id: processA })).status, 201);
    const missing = await request(base, "GET", `/${randomUUID()}`, tenantB, actorId);
    for (const tenant of [tenantB, tenantC]) {
      const get = await request(base, "GET", `/${eventId}`, tenant, actorId);
      assert.equal(get.status, 404, JSON.stringify(get));
      assert.deepEqual(get.body, missing.body, "404 de outra organização é igual ao de id inexistente");
      assert.equal((await request(base, "PATCH", `/${eventId}`, tenant, actorId, { expectedVersion: 1, name: "Invasão", tenant_id: tenantA })).status, 404);
      assert.equal((await request(base, "POST", `/${eventId}/cancel`, tenant, actorId, { expectedVersion: 1, reason: "x", tenant_id: tenantA })).status, 404);
      assert.equal((await request(base, "POST", `/${eventId}/lots`, tenant, actorId, { classification: "CONSERVED", process_id: processA, tenant_id: tenantA })).status, 404);
      assert.equal((await request(base, "GET", `/${eventId}/lots`, tenant, actorId)).status, 404);
      const list = await request(base, "GET", "?includeCancelled=true", tenant, actorId);
      assert.equal(list.status, 200, JSON.stringify(list));
      assert.equal(list.body.total, 0);
      // Evento próprio não recebe processo da outra organização.
      const own = await request(base, "POST", "", tenant, actorId, { name: "Próprio", auction_on: "2099-06-30", client_action_id: randomUUID() });
      const foreignProcess = await request(base, "POST", `/${own.body.id}/lots`, tenant, actorId, { classification: "CONSERVED", process_id: processA });
      assert.equal(foreignProcess.status, 404, JSON.stringify(foreignProcess));
      // Filial de outra organização: 404, nada gravado.
      const foreignBranch = await request(base, "POST", "", tenant, actorId, { name: "Filial alheia", auction_on: "2099-06-30",
        branch_id: randomUUID(), client_action_id: randomUUID() });
      assert.equal(foreignBranch.status, 404, JSON.stringify(foreignBranch));
      assert.equal((await request(base, "GET", "", tenant, actorId)).body.total, 1, "só o evento próprio");
    }
    const detail = await request(base, "GET", `/${eventId}`, tenantA, actorId);
    assert.equal(detail.body.version, 1);
    assert.equal(detail.body.status, "DRAFT");
    assert.equal((await request(base, "GET", "", tenantA, actorId)).body.total, 1);
  });
});

test("T-08 lote: vínculo idempotente e concorrente vira uma linha; processo ativo não entra em outro evento", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const processId = await openProcess(tenantId, await branchFor(tenantId));
    const created = await request(base, "POST", "", tenantId, actorId, { name: "Evento com lote", auction_on: "2099-12-20", client_action_id: randomUUID() });
    const path = `/${created.body.id}/lots`;
    const results = await Promise.all([
      request(base, "POST", path, tenantId, actorId, { classification: "CONSERVED", process_id: processId }),
      request(base, "POST", path, tenantId, actorId, { classification: "CONSERVED", process_id: processId }),
    ]);
    assert.deepEqual(results.map((row) => row.status).sort(), [200, 201]);
    assert.equal(results[0].body.id, results[1].body.id);
    assert.equal((await request(base, "GET", path, tenantId, actorId)).body.total, 1);
    const list = await request(base, "GET", "", tenantId, actorId);
    assert.equal(items(list)[0].lot_count, 1);
    const second = await request(base, "POST", "", tenantId, actorId, { name: "Outro evento", auction_on: "2099-12-21", client_action_id: randomUUID() });
    const clash = await request(base, "POST", `/${second.body.id}/lots`, tenantId, actorId, { classification: "CONSERVED", process_id: processId });
    assert.equal(clash.status, 409, JSON.stringify(clash));
    assert.equal((await request(base, "GET", `/${second.body.id}/lots`, tenantId, actorId)).body.total, 0, "nenhum órfão após o erro");
    // Depois de cancelado o primeiro evento, o histórico fica e o processo pode entrar em outro certame.
    await request(base, "POST", `/${created.body.id}/cancel`, tenantId, actorId, { expectedVersion: 1, reason: "Certame suspenso" });
    const moved = await request(base, "POST", `/${second.body.id}/lots`, tenantId, actorId, { classification: "CONSERVED", process_id: processId });
    assert.equal(moved.status, 201, JSON.stringify(moved));
    assert.equal((await request(base, "GET", path, tenantId, actorId)).body.total, 1);
  });
});

// Papéis reais do catálogo (sem x-permissions): RBAC_MATRIX.md:187 e plano §8 — tela (só perfil legado) + manage
// para escrever, tela + impound:read para ler. Perfis NÃO-legados (manager/operator/auditor) passam direto pela
// tela: manager ganha manage+leitura, operator/auditor leem por impound:read.
test("T-10 evento: papel a papel, tela e ação separadas e 403 na rota direta sem escrita", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const adminId = randomUUID();
    const expectations: Array<[string, number, boolean]> = [
      ["tenant_admin", 200, true],
      ["legacy_yard_operator", 200, true],
      ["legacy_release_operator", 200, true],
      ["legacy_consultation", 200, false],
      ["legacy_management_consultation", 200, false],
      ["legacy_finance", 403, false],
      ["manager", 200, true],
      ["operator", 200, false],
      ["auditor", 200, false],
    ];
    for (const [role, readStatus, canWrite] of expectations) {
      const actorId = randomUUID();
      const as = (method: string, path: string, body?: unknown) => request(base, method, path, tenantId, actorId, body, null, role);
      const seeded = await request(base, "POST", "", tenantId, adminId, { name: `Base ${role}`.slice(0, 50), auction_on: "2099-06-30", client_action_id: randomUUID() });
      const eventId = String(seeded.body.id);
      const processId = await openProcess(tenantId, await branchFor(tenantId));
      assert.equal((await as("GET", "")).status, readStatus, `${role} lista`);
      assert.equal((await as("GET", `/${eventId}`)).status, readStatus, `${role} detalhe`);
      assert.equal((await as("GET", `/${eventId}/lots`)).status, readStatus, `${role} lotes`);
      const writes = [
        await as("POST", "", { name: `Novo ${role}`.slice(0, 50), auction_on: "2099-06-30", client_action_id: randomUUID() }),
        await as("PATCH", `/${eventId}`, { expectedVersion: 1, name: "Editado" }),
        await as("POST", `/${eventId}/lots`, { classification: "CONSERVED", process_id: processId }),
        await as("POST", `/${eventId}/cancel`, { expectedVersion: 2, reason: "Cancelado" }),
      ];
      assert.deepEqual(writes.map((row) => row.status), canWrite ? [201, 200, 201, 200] : [403, 403, 403, 403], role);
      if (!canWrite) {
        const after = await request(base, "GET", `/${eventId}`, tenantId, adminId);
        assert.equal(after.body.version, 1, `${role}: 403 não escreve`);
        assert.equal((await request(base, "GET", `/${eventId}/lots`, tenantId, adminId)).body.total, 0);
      }
    }
    // Tela é SÓ para perfil legado: paper legado sem a chave no conjunto explícito fica 403 mesmo com a ação
    // (manage/read); papel legado com a tela mas sem a ação também fica 403.
    const payload = { name: "Restrito", auction_on: "2099-06-30", client_action_id: randomUUID() };
    assert.equal((await request(base, "POST", "", tenantId, adminId, payload, "screen:patios.auctions,impound:read", "legacy_yard_operator")).status, 403);
    assert.equal((await request(base, "POST", "", tenantId, adminId, payload, "auction:manage,impound:read", "legacy_yard_operator")).status, 403);
    assert.equal((await request(base, "GET", "", tenantId, adminId, undefined, "auction:manage,impound:read", "legacy_yard_operator")).status, 403);
    assert.equal((await request(base, "GET", "", tenantId, adminId, undefined, "screen:patios.auctions,auction:manage", "legacy_yard_operator")).status, 403);
  });
});

// Emenda E3: o mesmo T-10 pelo caminho de produção — JWT assinado, app real com o gate de módulo, papéis do catálogo.
test("T-10 evento (JWT real): gate de módulo classifica as rotas; 403 por permissão, 200/201 com permissão", async () => {
  const { abrirArnesDoGate } = await import("./helpers/san3-18-gate.js");
  const gate = await abrirArnesDoGate();
  try {
    const comPatios = gate.criarOrganizacao(["patios"]);
    const semPatios = gate.criarOrganizacao(["work_orders"]);
    const ator = async (tenantId: string, roles: string[]) => {
      const user = gate.criarUsuario(tenantId, roles);
      await getMemoryUserAccessScopeStoreForTests().replace({
        tenantId, userId: user.id, actorUserId: user.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
      });
      const token = await gate.token({ tenantId, userId: user.id, email: user.email, roles });
      return (method: string, path: string, body?: unknown) => gate.chamar(method, `/api/v1/auction-events${path}`,
        { token, headers: { "x-screen-path": "/patios/leiloes" }, ...(body === undefined ? {} : { body }) });
    };
    const admin = await ator(comPatios.id, ["tenant_admin"]);
    const created = await admin("POST", "", { name: "Leilão JWT", auction_on: "2099-06-30", branch_id: await branchFor(comPatios.id), edict_on: "2099-06-01", client_action_id: randomUUID() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const eventId = String(created.body.id);
    const processId = await openProcess(comPatios.id, await branchFor(comPatios.id));
    assert.equal((await admin("GET", "")).status, 200);
    assert.equal((await admin("GET", `/${eventId}`)).status, 200);
    assert.equal((await admin("GET", `/${eventId}/lots`)).status, 200);
    assert.equal((await admin("PATCH", `/${eventId}`, { expectedVersion: 1, name: "Leilão JWT editado" })).status, 200);
    assert.equal((await admin("POST", `/${eventId}/lots`, { classification: "CONSERVED", process_id: processId })).status, 201);

    const consulta = await ator(comPatios.id, ["legacy_consultation"]);
    assert.equal((await consulta("GET", `/${eventId}`)).status, 200);
    const negadas = [
      await consulta("POST", "", { name: "Negado", auction_on: "2099-06-30", client_action_id: randomUUID() }),
      await consulta("PATCH", `/${eventId}`, { expectedVersion: 2, name: "Negado" }),
      await consulta("POST", `/${eventId}/cancel`, { expectedVersion: 2, reason: "Negado" }),
    ];
    const gerente = await ator(comPatios.id, ["manager"]);
    assert.equal((await gerente("GET", "")).status, 200, "manager sem a tela do pátio lê a lista");
    assert.equal((await gerente("GET", `/${eventId}`)).status, 200, "manager sem a tela do pátio lê o detalhe");
    for (const row of negadas) {
      assert.equal(row.status, 403, JSON.stringify(row.body));
      assert.notEqual(row.reason, "route_module_unclassified");
      assert.notEqual(row.reason, "module_not_enabled");
    }
    const depois = await admin("GET", `/${eventId}`);
    assert.equal(depois.body.version, 2, "403 por permissão não escreve");
    assert.equal(depois.body.status, created.body.status);

    const semModulo = await ator(semPatios.id, ["tenant_admin"]);
    const recusa = await semModulo("GET", "");
    assert.equal(recusa.status, 403);
    assert.equal(recusa.reason, "module_not_enabled");
  } finally {
    await gate.fechar();
  }
});

test("T-11 evento: DTO de evento, lista, trilha, lote e erro só expõem campos públicos", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const forgedTenant = randomUUID();
    const sentinels = { tenant_id: forgedTenant, token: "secret-sentinel", bucket: "secret-bucket", path: "/secret/path",
      storage_key: "secret-storage-key", base64: "c2VjcmV0", appraisal_amount: "999.99", created_by: randomUUID(), status: "PUBLISHED" };
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Evento público", auction_on: "2099-06-30", client_action_id: randomUUID(), ...sentinels,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    assert.equal(created.body.status, "DRAFT", "status do corpo é ignorado");
    const eventId = String(created.body.id);
    const patched = await request(base, "PATCH", `/${eventId}`, tenantId, actorId, { expectedVersion: 1, name: "Evento revisto", ...sentinels });
    assert.equal(patched.status, 200, JSON.stringify(patched));
    const lot = await request(base, "POST", `/${eventId}/lots`, tenantId, actorId, { classification: "CONSERVED", process_id: await openProcess(tenantId, await branchFor(tenantId)), ...sentinels });
    assert.equal(lot.status, 201, JSON.stringify(lot));
    const replies = [
      created, patched, lot,
      await request(base, "GET", `/${eventId}`, tenantId, actorId),
      await request(base, "GET", "", tenantId, actorId),
      await request(base, "GET", `/${eventId}/lots`, tenantId, actorId),
      await request(base, "GET", `/${eventId}`, randomUUID(), actorId),
      await request(base, "PATCH", `/${eventId}`, tenantId, actorId, { expectedVersion: 1, name: "Velha", ...sentinels }),
    ];
    const json = JSON.stringify(replies.map((reply) => reply.body));
    for (const hidden of [tenantId, forgedTenant, sentinels.created_by, "secret-sentinel", "secret-bucket", "/secret/path",
      "secret-storage-key", "c2VjcmV0", "999.99", "appraisal_amount", "client_action_id", "tenant_id", "created_by", "updated_by", "cancelled_by"])
      assert.equal(json.includes(hidden), false, hidden);
    const detail = replies[3].body;
    assert.deepEqual(Object.keys(detail).sort(), ["auction_on", "branch_id", "branch_name", "cancelled_at", "cancelled_reason", "changes", "classification",
      "classification_pending", "created_at", "edict_on", "has_sent_outside", "id", "legacy_classification_label", "name", "published_at", "status", "updated_at", "version"]);
    const changes = detail.changes as Array<Record<string, unknown>>;
    assert.deepEqual(changes.map((row) => row.actor_id), [actorId, actorId], "autor só como UUID");
    for (const change of changes) {
      assert.deepEqual(Object.keys(change).sort(), ["actor_id", "after", "before", "created_at", "id", "reason", "version"]);
      for (const side of [change.before, change.after]) if (side)
        assert.deepEqual(Object.keys(side as object).sort(), ["auctionOn", "classification", "edictOn", "name", "status"]);
    }
    assert.deepEqual(Object.keys(lot.body).sort(), ["classification", "classification_pending", "created_at", "event_id", "id",
      "legacy_classification_label", "lot_number", "process_id", "status", "updated_at", "withdraw_reason", "withdrawn_at"]);
  });
});

test("T-14 evento conserva rótulo legado e lote novo exige classe canônica", async () => {
  await withApp(async (base) => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const label = "  Classe Sem Mapa — 3 ";
    const created = await request(base, "POST", "", tenantId, actorId, {
      name: "Leilão importado", auction_on: "2099-06-30", client_action_id: randomUUID(), legacy_classification_label: label,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    assert.equal(created.body.classification, null);
    assert.equal(created.body.legacy_classification_label, label, "rótulo preservado verbatim");
    assert.equal(created.body.classification_pending, true);
    const lotPath = `/${created.body.id}/lots`;
    const lotBody = {
      process_id: await openProcess(tenantId, await branchFor(tenantId)), legacy_classification_label: "SEM CORRESPONDÊNCIA",
    };
    const rejected = await request(base, "POST", lotPath, tenantId, actorId, lotBody);
    assert.equal(rejected.status, 422, JSON.stringify(rejected));
    assert.deepEqual((rejected.body.error as { items: unknown }).items, [
      { process_id: lotBody.process_id, reasons: ["classification_required"] },
    ]);
    assert.equal((await request(base, "GET", lotPath, tenantId, actorId)).body.total, 0);

    const lot = await request(base, "POST", lotPath, tenantId, actorId, { ...lotBody, classification: "SCRAP" });
    assert.equal(lot.status, 201, JSON.stringify(lot));
    assert.equal(lot.body.classification, "SCRAP");
    assert.equal(lot.body.legacy_classification_label, "SEM CORRESPONDÊNCIA");
    assert.equal(lot.body.classification_pending, false);
    assert.equal(lot.body.lot_number, "001");
    // Rótulo editado continua em espera; classe explícita canônica resolve a espera e preserva o rótulo.
    const relabeled = await request(base, "PATCH", `/${created.body.id}`, tenantId, actorId, { expectedVersion: 1, legacy_classification_label: "OUTRO" });
    assert.equal(relabeled.status, 200, JSON.stringify(relabeled));
    assert.equal(relabeled.body.classification, null);
    assert.equal(relabeled.body.classification_pending, true);
    const resolved = await request(base, "PATCH", `/${created.body.id}`, tenantId, actorId, { expectedVersion: 2, classification: "conserved" });
    assert.equal(resolved.body.classification, "CONSERVED");
    assert.equal(resolved.body.legacy_classification_label, "OUTRO");
    assert.equal(resolved.body.classification_pending, false);
    const invalid = await request(base, "POST", "", tenantId, actorId, {
      name: "Classe inválida", auction_on: "2099-06-30", client_action_id: randomUUID(), classification: "SUCATA",
    });
    assert.equal(invalid.status, 422);
  });
});

// Eventos novos exigem filial e edital; registros antigos podem manter valores nulos.
