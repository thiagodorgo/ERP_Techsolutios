// B-LEG-M06-09 (F1) — T-09: sem `auction:send_lot`, POST lot-dispatches responde 403;
// GET com (tela + impound:read) alcança o SERVIÇO e devolve 404 event_not_found (memória).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE ??= "memory";
process.env.LOG_LEVEL = "silent";

const AUCTION_SCREEN = "screen:patios.auctions";

test("serviço sem leitor de escopo falha fechado", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const repository = {
    findEvent: async () => ({ id: randomUUID(), branchId: null }),
    findAuctioneer: async () => ({ id: randomUUID(), email: "auctioneer@test.invalid" }),
    createDispatch: async () => ({ id: randomUUID() }),
    listDispatches: async () => [],
  };
  const service = new AuctionLotDispatchService(repository);
  await assert.rejects(
    () => service.list({ tenantId: randomUUID(), userId: randomUUID() }, randomUUID()),
    (error: unknown) => (error as { reason?: string }).reason === "scope_reader_unavailable",
  );
});

test("diff do envio não cria recurso AWS nem dependência fora de P6", async () => {
  const packageJson = await import("../package.json", { with: { type: "json" } });
  const dependencies = (packageJson.default as { dependencies: Record<string, string> }).dependencies;
  assert.equal(dependencies.archiver, "8.0.0");
  assert.equal(dependencies["@aws-sdk/client-sesv2"], "^3.1063.0");
  assert.equal(dependencies.nodemailer, undefined);
});

test("ZIP permanente não tem caminho de exclusão", async () => {
  const artifact = await import("../src/modules/auction/auction-lot-artifact-store.js");
  const source = await readFile(new URL("../src/modules/auction/auction-lot-artifact-store.ts", import.meta.url), "utf8");
  assert.deepEqual(artifact.ARTIFACT_STORE_OPERATIONS, ["put", "head", "open", "assertPermanentRetention"]);
  assert.equal(artifact.PERMANENT_RETENTION, "permanent");
  assert.match(source, /readonly retention: "permanent"/);
  assert.doesNotMatch(source, /readonly retention: "expiring"/);
});

test("remetente assunto e cópia vêm do servidor", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  let captured: unknown;
  const dispatchId = randomUUID();
  const eventId = randomUUID();
  const repository = completeRepository({
    findDispatch: async () => ({ id: dispatchId, tenantId: ACTOR.tenantId, branchId: BRANCH_ID, branchName: "Pátio Central", eventId, eventName: "Leilão 42", auctioneerId: randomUUID(), recipientEmail: "auctioneer@test.invalid", status: "READY", artifactRef: "artifact", version: 1, itemCount: 1, createdAt: new Date(), updatedAt: new Date() }),
    listAuthorizedCopyEmails: async () => ["Manager@Test.Invalid", "group@test.invalid", "manager@test.invalid"],
    createSendAttempt: async (input) => { captured = input; return { attemptId: randomUUID(), attemptNo: 1 }; },
  });
  const service = new AuctionLotDispatchService(repository, SCOPE_READER, { providerAvailable: true, senderDomain: "example.test", portalBaseUrl: "https://portal.example.test" });
  const result = await service.send(ACTOR, eventId, dispatchId, { cc: "attacker@test.invalid", from: "evil@test.invalid", subject: "evil" });
  assert.equal(result.mail.from, "leilao@example.test");
  assert.deepEqual(result.mail.cc, ["group@test.invalid", "manager@test.invalid"]);
  assert.equal(result.mail.subject, "Lote Leilão 42 — Pátio Central");
  assert.match(result.mail.text, /7 dias/);
  assert.doesNotMatch(JSON.stringify(captured), /attacker|evil/);
});

test("e-mail do lote sai sem anexo nem dado de proprietário", async () => {
  const { buildLotMail } = await import("../src/modules/auction/auction-lot-mailer.js");
  const mail = buildLotMail({ from: "leilao@example.test", to: "auctioneer@test.invalid", cc: [], subject: "Lote", text: "Download e confirmação" });
  assert.deepEqual(mail.attachments, []);
  assert.doesNotMatch(mail.text, /cpf|renavam|propriet[aá]rio|owner/i);
});

test("violação do índice de envio ativo vira 409 e outro erro de escrita é propagado", async () => {
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const failure = (constraint: string) => Object.assign(new Error("duplicate key"), {
    code: "P2010",
    meta: { driverAdapterError: { cause: { originalCode: "23505", originalMessage: `duplicate key value violates unique constraint "${constraint}"` } } },
  });
  let injected = failure("auction_lot_dispatches_active_event_key");
  const repository = new PrismaAuctionLotDispatchRepository({
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work({
      $executeRaw: async () => 0,
      $queryRaw: async () => { throw injected; },
    }),
  } as never);
  const create = () => repository.createDispatch({
    tenantId: ACTOR.tenantId, eventId: randomUUID(), auctioneerId: randomUUID(), branchId: BRANCH_ID,
    actorId: ACTOR.userId, recipientEmail: "leilao@test.invalid",
  });
  await assert.rejects(create, { statusCode: 409, reason: "lot_dispatch_already_exists" });
  injected = failure("another_index");
  await assert.rejects(create, (error) => error === injected);
});

test("criação sem lotes ativos devolve 409 sem enfileirar preparo", async () => {
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const writes: string[] = [];
  const repository = new PrismaAuctionLotDispatchRepository({
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work({
      $executeRaw: async (sql: TemplateStringsArray) => { writes.push(sql.join("?")); return 0; },
      $queryRaw: async () => [{ id: randomUUID() }],
    }),
  } as never);
  await assert.rejects(() => repository.createDispatch({
    tenantId: ACTOR.tenantId, eventId: randomUUID(), auctioneerId: randomUUID(), branchId: BRANCH_ID,
    actorId: ACTOR.userId, recipientEmail: "leilao@test.invalid",
  }), { statusCode: 409, reason: "lot_without_vehicles" });
  assert.equal(writes.length, 2);
  assert.match(writes[1], /INSERT INTO auction_lot_dispatch_items/);
});

const ACTOR = { tenantId: randomUUID(), userId: randomUUID() };
const BRANCH_ID = randomUUID();
const SCOPE_READER = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

function completeRepository(overrides: Record<string, unknown> = {}) {
  return {
    findEvent: async (_tenantId: string, eventId: string) => ({ id: eventId, branchId: BRANCH_ID }),
    findAuctioneer: async (_tenantId: string, auctioneerId: string) => ({ id: auctioneerId, email: "auctioneer@test.invalid" }),
    createDispatch: async () => ({ id: randomUUID() }),
    listDispatches: async () => [],
    findDispatch: async () => undefined,
    listAuthorizedCopyEmails: async () => [],
    createSendAttempt: async () => ({ attemptId: randomUUID(), attemptNo: 1 }),
    ...overrides,
  } as never;
}

test("B-LEG-M06-09 T-09 · sem auction:send_lot a rota lot-dispatches responde 403 e GET alcança o serviço", async () => {
  await withApp(async (baseUrl) => {
    const eventId = randomUUID();

    // POST guarda por (tela + auction:send_lot). Sem a permissão nova, a negação vem ANTES da verificação de tela.
    const post = await call(
      baseUrl,
      `/api/v1/auction-events/${eventId}/lot-dispatches`,
      "POST",
      ["auction:manage", AUCTION_SCREEN],
      { auctioneer_id: randomUUID() },
      "/patios/leiloes",
    );
    assert.deepEqual(
      { status: post.status, reason: post.reason },
      { status: 403, reason: "permission_required" },
      "POST sem auction:send_lot deve responder 403 permission_required",
    );

    // GET guarda por (tela + impound:read). Sem tela registrada para esta rota nova, a checagem de
    // tela é saltada e a request chega ao serviço, que devolve 404 event_not_found (evento inexistente).
    const get = await call(
      baseUrl,
      `/api/v1/auction-events/${eventId}/lot-dispatches`,
      "GET",
      ["impound:read", AUCTION_SCREEN],
      undefined,
      "/patios/leiloes",
    );
    assert.deepEqual(
      { status: get.status, reason: get.reason },
      { status: 404, reason: "event_not_found" },
      "GET com impound:read deve alcançar o serviço e responder 404 event_not_found (memória)",
    );
  });
});

test("envio: sem a chave efetiva dá 403; com a chave os cinco papéis por papel atravessam a porta", async () => {
  const grantedRoles = [
    "tenant_admin",
    "manager",
    "legacy_unit_manager",
    "legacy_unit_authority_manager",
    "legacy_yard_supervisor",
  ];
  await withApp(async (baseUrl) => {
    for (const action of ["send", "resend"] as const) {
      const eventId = randomUUID();
      const dispatchId = randomUUID();
      const denied = await call(
        baseUrl,
        `/api/v1/auction-events/${eventId}/lot-dispatches/${dispatchId}/${action}`,
        "POST",
        ["impound:read", AUCTION_SCREEN],
        {},
        "/patios/leiloes",
        "field_technician",
      );
      assert.deepEqual({ status: denied.status, reason: denied.reason }, { status: 403, reason: "permission_required" }, `sem chave/${action}`);

      for (const role of grantedRoles) {
        const allowed = await call(
          baseUrl,
          `/api/v1/auction-events/${eventId}/lot-dispatches/${dispatchId}/${action}`,
          "POST",
          ["impound:read", "auction:send_lot", AUCTION_SCREEN],
          {},
          "/patios/leiloes",
          role,
        );
        assert.notEqual(allowed.status, 403, `${role}/${action} foi bloqueado apesar da chave efetiva`);
      }
    }
  });
});

async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function call(
  baseUrl: string,
  path: string,
  method: "GET" | "POST",
  permissions: readonly string[],
  body?: Record<string, unknown>,
  screenPath?: string,
  role = "legacy_yard_operator",
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": randomUUID(),
      "x-user-id": randomUUID(),
      "x-role": role,
      "x-permissions": permissions.join(","),
      ...(screenPath ? { "x-screen-path": screenPath } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const payload = (await response.json()) as { error?: { reason?: string } };
  return { status: response.status, reason: payload.error?.reason };
}
