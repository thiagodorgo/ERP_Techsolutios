import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
// B-LEG-M06-09 (F1) — T-09: sem `auction:send_lot`, POST lot-dispatches responde 403;
// GET com (tela + impound:read) alcança o SERVIÇO e devolve 404 event_not_found (memória).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import type { AuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch.repository.js";

process.env.CORE_SAAS_PERSISTENCE ??= "memory";
process.env.LOG_LEVEL = "silent";

const AUCTION_SCREEN = "screen:patios.auctions";

test("T-2812-EXP · projeta vencimento inclusivo apenas para SENT com confirmação a vencer", async () => {
  const { projectLotDispatchStatus } = await import("../src/modules/auction/auction-lot-dispatch.types.js");
  const deadline = new Date("2026-12-28T12:00:00.000Z");
  const before = new Date(deadline.getTime() - 1);
  const after = new Date(deadline.getTime() + 1);

  assert.equal(projectLotDispatchStatus("SENT", deadline, before), "SENT");
  assert.equal(projectLotDispatchStatus("SENT", deadline, deadline), "EXPIRED");
  assert.equal(projectLotDispatchStatus("SENT", deadline, after), "EXPIRED");
  assert.equal(projectLotDispatchStatus("SENT", null, after), "SENT");
  for (const status of ["PREPARING", "READY", "SENDING", "CONFIRMED", "FAILED", "SUPERSEDED"]) {
    assert.equal(projectLotDispatchStatus(status, deadline, after), status);
  }
});

test("serviço sem leitor de escopo falha fechado", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const repository = completeRepository({ findEvent: async () => ({ id: randomUUID(), branchId: null }) });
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
  let status = "READY";
  const repository = completeRepository({
    findDispatch: async () => ({ id: dispatchId, tenantId: ACTOR.tenantId, branchId: BRANCH_ID, eventBranchId: BRANCH_ID, branchName: "Pátio Central", eventId, eventName: "Leilão 42", auctioneerId: randomUUID(), recipientEmail: "auctioneer@test.invalid", status, artifactRef: "artifact", version: 1, itemCount: 1, vehicleYardIds: [randomUUID()], createdAt: new Date(), updatedAt: new Date() }),
    findAuctioneer: async () => undefined,
    listAuthorizedCopyEmails: async () => ["Manager@Test.Invalid", "group@test.invalid", "manager@test.invalid"],
    createSendAttempt: async (input) => { captured = input; return { attemptId: randomUUID(), attemptNo: 1 }; },
  });
  const service = new AuctionLotDispatchService(repository, SCOPE_READER, { providerAvailable: true, senderDomain: "example.test", portalBaseUrl: "https://portal.example.test" });
  const result = await service.send(ACTOR, eventId, dispatchId);
  assert.equal(result.mail.from, "leilao@example.test");
  assert.deepEqual(result.mail.cc, ["group@test.invalid", "manager@test.invalid"]);
  assert.equal(result.mail.subject, "Lote Leilão 42 — Pátio Central");
  assert.match(result.mail.text, /7 dias/);
  assert.doesNotMatch(JSON.stringify(captured), /attacker|evil/);
  status = "SENT";
  const resent = await service.send(ACTOR, eventId, dispatchId, {}, true);
  assert.equal(resent.mail.to, "auctioneer@test.invalid");
  assert.equal((captured as { resend: boolean }).resend, true);
});

test("T-2-CRIAR · recusa campos fora do contrato antes de montar o lote", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  let lookups = 0;
  const service = new AuctionLotDispatchService(completeRepository({
    findEvent: async () => { lookups++; return undefined; },
  }), SCOPE_READER);

  await assert.rejects(
    () => service.create(ACTOR, randomUUID(), { auctioneer_id: randomUUID(), note: "não pertence ao contrato" }),
    { statusCode: 400, reason: "invalid_lot_dispatch_body" },
  );
  assert.equal(lookups, 0);
});

test("T-2-ENVIAR · enviar e reenviar recusam campos adicionais antes de buscar o despacho", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  let lookups = 0;
  const service = new AuctionLotDispatchService(completeRepository({
    findDispatch: async () => { lookups++; return undefined; },
  }), SCOPE_READER, { providerAvailable: true });

  for (const resend of [false, true]) {
    await assert.rejects(
      () => service.send(ACTOR, randomUUID(), randomUUID(), { subject: "não pertence ao contrato" }, resend),
      { statusCode: 400, reason: "invalid_lot_dispatch_body" },
    );
  }
  assert.equal(lookups, 0);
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
      $queryRaw: async (sql: TemplateStringsArray) => {
        if (sql.join("?").includes("FROM official_auctioneers")) return [{ status: "ACTIVE" }];
        if (sql.join("?").includes("FOR UPDATE OF d")) return [];
        throw injected;
      },
    }),
  } as never);
  const create = () => repository.createDispatch({
    scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]),
    tenantId: ACTOR.tenantId, eventId: randomUUID(), auctioneerId: randomUUID(), branchId: BRANCH_ID,
    auctioneerSnapshot: { branchId: BRANCH_ID },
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
      $queryRaw: async (sql: TemplateStringsArray) => {
        const statement = sql.join("?");
        if (statement.includes("FROM official_auctioneers")) return [{ status: "ACTIVE" }];
        if (statement.includes("FOR UPDATE OF d")) return [];
        return [{ id: randomUUID() }];
      },
    }),
  } as never);
  await assert.rejects(() => repository.createDispatch({
    scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]),
    tenantId: ACTOR.tenantId, eventId: randomUUID(), auctioneerId: randomUUID(), branchId: BRANCH_ID,
    auctioneerSnapshot: { branchId: BRANCH_ID },
    actorId: ACTOR.userId, recipientEmail: "leilao@test.invalid",
  }), { statusCode: 409, reason: "lot_without_vehicles" });
  assert.equal(writes.length, 2);
  assert.match(writes[1], /INSERT INTO auction_lot_dispatch_items/);
});

test("D27-GRUPO-REMESSA: listagem entrega o alcance efetivo dos pátios ao repositório", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const groupId = randomUUID();
  const yardId = randomUUID();
  const eventId = randomUUID();
  const grants = [{ scope_type: "BRANCH", branch_id: BRANCH_ID }, { scope_type: "YARD_GROUP", yard_group_id: groupId }];
  const reader = {
    listByUserForTenant: async () => grants,
    readEffectiveReachForTenant: async (userId: string, tenantId: string) => {
      assert.equal(userId, ACTOR.userId);
      assert.equal(tenantId, ACTOR.tenantId);
      return scopeFromPersistedRows([...grants, { scope_type: "YARD", yard_id: yardId }]);
    },
  };
  const repository = completeRepository({
    findEvent: async () => ({ id: eventId, branchId: BRANCH_ID }),
    listDispatches: async (_tenantId, _eventId, scope) => {
      assert.deepEqual([...scope.yardIds], [yardId]);
      return [];
    },
  });

  assert.deepEqual(await new AuctionLotDispatchService(repository, reader).list(ACTOR, eventId), []);
});

const ACTOR = { tenantId: randomUUID(), userId: randomUUID() };
const BRANCH_ID = randomUUID();
const SCOPE_READER = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

test("lote: pacote vigente dá 409 e pacote desatualizado revoga links antes de criar", async () => {
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const eventId = randomUUID();
  const originalId = randomUUID();
  const replacementId = randomUUID();
  const auctioneerId = randomUUID();
  let withdrawn = false;
  const writes: string[] = [];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray, ...params: unknown[]) => {
      const statement = sql.join("?");
      if (statement.includes("FROM official_auctioneers")) return [{ status: "ACTIVE" }];
      if (statement.includes("FOR UPDATE OF d")) {
        assert.deepEqual(params.slice(-2), [ACTOR.tenantId, eventId]);
        return [{ id: originalId, status: "SENT", auctioneer_id: auctioneerId, branch_id: BRANCH_ID, vehicle_yard_ids: [] }];
      }
      if (statement.includes("has_withdrawn_lot")) {
        assert.deepEqual(params, [ACTOR.tenantId, originalId]);
        return [{ has_withdrawn_lot: /l\.withdrawn_at IS NOT NULL/.test(statement) ? withdrawn : !withdrawn }];
      }
      if (statement.includes("INSERT INTO auction_lot_dispatches")) {
        if (!writes.includes("supera")) {
          throw Object.assign(new Error("duplicate key"), {
            code: "P2010", meta: { code: "23505", message: 'violates "auction_lot_dispatches_active_event_key"' },
          });
        }
        writes.push("cria");
        return [{ id: replacementId }];
      }
      if (statement.includes("FOR SHARE OF p, l")) return [{ yard_id: randomUUID() }];
      throw new Error(`Consulta inesperada: ${statement}`);
    },
    $executeRaw: async (sql: TemplateStringsArray, ...params: unknown[]) => {
      const statement = sql.join("?");
      if (statement.includes("SET status='SUPERSEDED'")) writes.push("supera");
      if (statement.includes("SET revoked_at = now()")) {
        assert.deepEqual(params, [ACTOR.tenantId, originalId]);
        writes.push("revoga");
      }
      return 1;
    },
  };
  const repository = new PrismaAuctionLotDispatchRepository({
    $transaction: async (work: (executor: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient);
  const create = () => repository.createDispatch({
    scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]),
    tenantId: ACTOR.tenantId, branchId: BRANCH_ID, eventId, auctioneerId,
    auctioneerSnapshot: { branchId: BRANCH_ID },
    recipientEmail: "auctioneer@test.invalid", actorId: ACTOR.userId,
  });
  await assert.rejects(create, { statusCode: 409, reason: "lot_dispatch_already_exists" });
  assert.deepEqual(writes, []);
  withdrawn = true;
  assert.deepEqual(await create(), { id: replacementId });
  assert.deepEqual(writes, ["supera", "revoga", "cria"]);
});

test("lote: leiloeiro inativo recebe 422 sem criar", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const eventId = randomUUID();
  const auctioneerId = randomUUID();
  const createDispatch = test.mock.fn(async () => ({ id: randomUUID() }));
  const repository = completeRepository({
    findEvent: async () => ({ id: eventId, branchId: BRANCH_ID }),
    findAuctioneer: async () => ({ id: auctioneerId, branchId: BRANCH_ID, status: "INACTIVE", email: "auctioneer@test.invalid" }),
    createDispatch,
  });
  const service = new AuctionLotDispatchService(repository, SCOPE_READER);
  await assert.rejects(() => service.create(ACTOR, eventId, { auctioneer_id: auctioneerId }), {
    statusCode: 422, reason: "auctioneer_inactive", message: "O leiloeiro está inativo.",
  });
  assert.equal(createDispatch.mock.callCount(), 0);
});

test("lote: enviar e reenviar na situação errada devolvem 409 sem tentativa", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const eventId = randomUUID();
  const dispatchId = randomUUID();
  const createSendAttempt = test.mock.fn(async () => ({ attemptId: randomUUID(), attemptNo: 1 }));
  const repository = completeRepository({
    findDispatch: async () => ({
      id: dispatchId, tenantId: ACTOR.tenantId, branchId: BRANCH_ID, eventBranchId: BRANCH_ID,
      eventId, auctioneerId: randomUUID(), recipientEmail: "auctioneer@test.invalid", status: "SENDING",
      artifactRef: "artifact", version: 1, itemCount: 1, vehicleYardIds: [], createdAt: new Date(), updatedAt: new Date(),
    }),
    createSendAttempt,
  });
  const service = new AuctionLotDispatchService(repository, SCOPE_READER, { providerAvailable: true });
  await assert.rejects(() => service.send(ACTOR, eventId, dispatchId), {
    statusCode: 409, reason: "lot_dispatch_not_ready", message: "O pacote do lote ainda não está pronto para envio.",
  });
  await assert.rejects(() => service.send(ACTOR, eventId, dispatchId, {}, true), {
    statusCode: 409, reason: "lot_dispatch_not_sent", message: "O lote só pode ser reenviado após o envio, a confirmação ou uma falha.",
  });
  assert.equal(createSendAttempt.mock.callCount(), 0);
});

test("lote: a situação lida sob a trava também devolve 409", async () => {
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const write = test.mock.fn();
  const repository = new PrismaAuctionLotDispatchRepository({
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work({
      $queryRaw: async (sql: TemplateStringsArray) => {
        assert.match(sql.join("?"), /FOR UPDATE/);
        return [{ status: "SENDING" }];
      },
      $executeRaw: async (sql: TemplateStringsArray) => {
        if (!sql[0]?.startsWith("SELECT set_config")) write();
        return 1;
      },
    }),
  } as unknown as PrismaClient);
  const token = { id: randomUUID(), hash: "fixture", expiresAt: new Date() };
  const send = (resend: boolean) => repository.createSendAttempt({
    tenantId: ACTOR.tenantId, dispatchId: randomUUID(), actorId: ACTOR.userId,
    senderEmail: "leilao@test.invalid", ccEmails: [], subject: "Leilão",
    downloadToken: token, confirmToken: token, resend,
  });
  await assert.rejects(() => send(false), { statusCode: 409, reason: "lot_dispatch_not_ready" });
  await assert.rejects(() => send(true), { statusCode: 409, reason: "lot_dispatch_not_sent" });
  assert.equal(write.mock.callCount(), 0);
});

test("criação segue o recorte de leitura do leiloeiro e preserva o 404", async () => {
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const { AuctionError } = await import("../src/modules/auction/auction.types.js");
  const yardId = randomUUID();
  const yardBranch = randomUUID();
  const otherBranch = randomUUID();
  const eventId = randomUUID();
  const dispatchId = randomUUID();
  const local = { id: randomUUID(), branchId: BRANCH_ID, status: "ACTIVE", email: "branch@test.invalid" };
  const yardLocal = { id: randomUUID(), branchId: yardBranch, status: "ACTIVE", email: "yard@test.invalid" };
  const foreign = { id: randomUUID(), branchId: otherBranch, status: "ACTIVE", email: "other@test.invalid" };
  const foreignWithoutEmail = { ...foreign, id: randomUUID(), email: null };
  const general = { id: randomUUID(), branchId: null, status: "ACTIVE", email: "general@test.invalid" };
  const auctioneers = [local, yardLocal, foreign, foreignWithoutEmail, general];
  const createDispatch = test.mock.fn(async () => ({ id: dispatchId }));
  const repository = completeRepository({
    findAuctioneer: async (_tenantId: string, id: string) => auctioneers.find((row) => row.id === id),
    createDispatch,
  });
  const yardReader = {
    listYardBranches: async (ids: readonly string[], tenantId: string) => {
      assert.deepEqual(ids, [yardId]);
      assert.equal(tenantId, ACTOR.tenantId);
      return [{ yardId, branchId: yardBranch }];
    },
  };
  const eventBranch = { scope_type: "BRANCH", branch_id: BRANCH_ID };
  const yardScope = { listByUserForTenant: async () => [eventBranch, { scope_type: "YARD", yard_id: yardId }] };
  const branchScope = { listByUserForTenant: async () => [eventBranch] };
  const yardService = new AuctionLotDispatchService(repository, yardScope, {}, yardReader);
  const branchService = new AuctionLotDispatchService(repository, branchScope);
  const orgService = new AuctionLotDispatchService(repository, SCOPE_READER);
  const create = (service: InstanceType<typeof AuctionLotDispatchService>, id: string) =>
    service.create(ACTOR, eventId, { auctioneer_id: id });
  const notFound = new AuctionError(404, "AUCTIONEER_NOT_FOUND", "auctioneer_not_found", "Official auctioneer was not found.");

  await assert.rejects(create(yardService, randomUUID()), notFound);
  await assert.rejects(create(yardService, foreign.id), notFound);
  await assert.rejects(create(yardService, foreignWithoutEmail.id), notFound);
  await assert.rejects(create(branchService, yardLocal.id), notFound);
  assert.equal(createDispatch.mock.callCount(), 0);

  assert.deepEqual(await create(yardService, yardLocal.id), { id: dispatchId });
  assert.deepEqual(await create(yardService, general.id), { id: dispatchId });
  assert.deepEqual(await create(branchService, local.id), { id: dispatchId });
  assert.deepEqual(await create(branchService, general.id), { id: dispatchId });
  assert.deepEqual(await create(orgService, foreign.id), { id: dispatchId });
});

test("gravação recusa o leiloeiro que deixou de corresponder ao cadastro conferido", async () => {
  // O grafo Prisma inicializa o cliente singleton no import. O teste usa apenas o executor injetado.
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const write = test.mock.fn();
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray) => {
      if (!sql[0]?.startsWith("SELECT set_config")) write();
      return 1;
    },
    $queryRaw: async (sql: TemplateStringsArray) => {
      if (sql[0]?.includes("FROM official_auctioneers")) return [];
      assert.match(sql[0] ?? "", /INSERT INTO auction_lot_dispatches/);
      write();
      return [{ id: randomUUID() }];
    },
  };
  const client = {
    $transaction: async (work: (executor: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient;
  const repository = new PrismaAuctionLotDispatchRepository(client);

  await assert.rejects(repository.createDispatch({
    scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]),
    tenantId: ACTOR.tenantId, branchId: BRANCH_ID, eventId: randomUUID(), auctioneerId: randomUUID(),
    auctioneerSnapshot: { branchId: BRANCH_ID },
    recipientEmail: "auctioneer@test.invalid", actorId: ACTOR.userId,
  }), { statusCode: 404, reason: "auctioneer_not_found" });
  assert.equal(write.mock.callCount(), 0);
});

function completeRepository(overrides: Partial<AuctionLotDispatchRepository> = {}): AuctionLotDispatchRepository {
  return {
    findEvent: async (_tenantId: string, eventId: string) => ({ id: eventId, branchId: BRANCH_ID }),
    findAuctioneer: async (_tenantId: string, auctioneerId: string) => ({ id: auctioneerId, branchId: null, status: "ACTIVE", email: "auctioneer@test.invalid" }),
    createDispatch: async () => ({ id: randomUUID() }),
    listDispatches: async () => [],
    findDispatch: async () => undefined,
    listAuthorizedCopyEmails: async () => [],
    createSendAttempt: async () => ({ attemptId: randomUUID(), attemptNo: 1 }),
    ...overrides,
  };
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
        assert.deepEqual({ status: allowed.status, reason: allowed.reason }, { status: 503, reason: "lot_mail_provider_unavailable" }, `${role}/${action} foi bloqueado apesar da chave efetiva`);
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

test("T-E09/reenvio: pacote retirado não escreve e pacote corrente cria tentativa", async () => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const eventId = randomUUID();
  const dispatchId = randomUUID();
  const attemptId = randomUUID();
  const writes: string[] = [];
  let withdrawn = true;
  const repository = new PrismaAuctionLotDispatchRepository({
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work({
      $queryRaw: async (sql: TemplateStringsArray, ...params: unknown[]) => {
        const statement = sql.join("?");
        if (statement.includes("FOR UPDATE")) return [{ status: "SENT" }];
        if (statement.includes("FOR SHARE OF p")) {
          assert.deepEqual(params, [ACTOR.tenantId, dispatchId]);
          return [];
        }
        if (statement.includes("withdrawn_at")) {
          assert.deepEqual(params.slice(-2), [ACTOR.tenantId, dispatchId]);
          return [{ package_outdated: withdrawn, live_payment: false }];
        }
        if (statement.includes("max(attempt_no)")) return [{ attempt_no: 2 }];
        if (statement.includes("INSERT INTO auction_lot_dispatch_attempts")) {
          writes.push("attempt");
          return [{ id: attemptId }];
        }
        throw new Error(`Consulta inesperada no reenvio: ${statement}`);
      },
      $executeRaw: async (sql: TemplateStringsArray) => {
        const statement = sql.join("?").trim();
        if (!statement.startsWith("SELECT set_config")) writes.push(statement);
        return 1;
      },
    }),
  } as unknown as PrismaClient);
  repository.findDispatch = async () => ({
    id: dispatchId, tenantId: ACTOR.tenantId, eventId, eventBranchId: BRANCH_ID, branchId: BRANCH_ID,
    auctioneerId: randomUUID(), recipientEmail: "auctioneer@test.invalid", status: "SENT", version: 1,
    artifactRef: "artifact", itemCount: 2, vehicleYardIds: [], createdAt: new Date(), updatedAt: new Date(),
  });
  repository.listAuthorizedCopyEmails = async () => [];
  const service = new AuctionLotDispatchService(repository, SCOPE_READER, { providerAvailable: true });
  const resend = () => service.send(ACTOR, eventId, dispatchId, {}, true);

  await assert.rejects(resend, {
    statusCode: 409, code: "LOT_DISPATCH_PACKAGE_OUTDATED", reason: "lot_dispatch_package_outdated",
    message: "Prepare um novo pacote com os veículos que restaram antes de reenviar.",
  });
  assert.deepEqual(writes, []);

  withdrawn = false;
  const attempt = await resend();
  assert.equal(attempt.attemptId, attemptId);
  assert.equal(attempt.attemptNo, 2);
  assert.equal(writes.filter((write) => write === "attempt").length, 1);
});
