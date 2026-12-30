import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEILAO-ENVIO-E-RETORNO (L13) — o ensaio de ponta a ponta no PostgreSQL, com login real e papel sem bypass: montar o
// lote, preparar e enviar pelos trabalhos do produto com correio FALSO, passar ao leiloeiro, ver e confirmar no portal,
// lançar o retorno, conferir, corrigir com outra pessoa e fechar o dinheiro. Nada sai da máquina.
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "ensaio-leilao-fixture-local";
process.env.PORTAL_AUCTIONEER_LINK_SECRET ??= "test-secret-with-more-than-thirty-two-bytes";

const DAY = 86_400_000;

test("L13: do lote ao resultado final no PostgreSQL, com correio falso e dinheiro conferido", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória");
  const { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario } = await import("./helpers/users-seg-desativado-sessao.js");
  const { env } = await import("../src/config/env.js");
  const previous = env.AUCTION_TERM_FROM_ENTRY_ENABLED;
  env.AUCTION_TERM_FROM_ENTRY_ENABLED = true;
  t.after(() => { env.AUCTION_TERM_FROM_ENTRY_ENABLED = previous; });
  const h = await montarSessaoReal(connectionString);
  t.after(() => desmontarSessaoReal(h));
  // Só depois da montagem: o cliente do banco destes módulos nasce com o papel sem bypass.
  const { Router } = await import("express");
  const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
  const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
  const { FakeAuctionLotMailer } = await import("../src/modules/auction/auction-lot-mailer.js");
  const { createAuctionLotOutboxConsumer, PrismaAuctionLotOutboxRepository } = await import("../src/modules/auction/auction-lot-outbox.job.js");
  const { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler } = await import("../src/modules/auction/auction-lot-send.job.js");
  const { createAuctioneerPortalRouter } = await import("../src/modules/auction/auctioneer-portal-public.routes.js");
  const { PrismaAuctioneerPortalRepository } = await import("../src/modules/auction/auctioneer-portal.repository.js");
  const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { PrismaAuctioneerPortalAccessRepository } = await import("../src/modules/letter-cadastros/auctioneer-portal-access.repository.js");
  const { createPortalApp } = await import("../src/portal-app.js");
  const { localDateStr } = await import("../src/utils/local-calendar.js");
  const { admin, client } = h;
  const [posture] = await client.$queryRaw<unknown[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

  // Organização com duas pessoas: uma monta, lança e pede; a outra confere e decide.
  const { tenantId } = await novaOrganizacao(h, "ensaio-leilao", { roleKey: "manager" });
  await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
  const role = await admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  // Enviar o lote é do administrador da organização; aqui o papel de teste recebe a permissão às claras.
  for (const permission of new Set([...ROLE_PERMISSIONS.manager, "auction:send_lot", "auction:record_return"] as const)) {
    const { id } = await ensurePermission(admin, permission);
    await admin.rolePermission.create({ data: { role_id: role.id, permission_id: id } });
  }
  const person = async (label: string) => {
    const user = await novoUsuario(h, tenantId, label, "manager");
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
    const session = await entrar(h, { tenantId, email: user.email, password: user.password });
    return { userId: user.userId, headers: { authorization: `Bearer ${session.accessToken}` } };
  };
  const monta = await person("ensaio-monta");
  const confere = await person("ensaio-confere");
  const { userId } = monta;

  // Veículo há 100 dias no pátio, com vistoria, reboque lançado e aviso ao proprietário por edital.
  const auctionOn = localDateStr(new Date(), "America/Sao_Paulo");
  const enteredAt = new Date(Date.now() - 100 * DAY - 3_600_000);
  const branchId = await insertFilialSql(admin, tenantId);
  const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" } });
  const daily = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
  const prices = await admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
  await admin.tariff.create({ data: {
    tenant_id: tenantId, price_table_id: prices.id, service_catalog_id: daily.id, name: "Diária", billing_mode: "DAILY",
    origin: "test", status: "active", is_active: true, unit_price: "40.00", currency: "BRL",
  } });
  const profile = await admin.jurisdictionProfile.create({ data: {
    tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT", required_photo_sets: ["FRONT"],
    auction_eligible_day: 60, owner_notif_days: 10, notice_edict_day: 30, daily_service_catalog_id: daily.id,
  } });
  const process_ = await admin.impoundProcess.create({ data: {
    tenant_id: tenantId, yard_id: yard.id, branch_id: branchId, profile_id: profile.id, status: "ACTIVE_CUSTODY",
    origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Sem identificação", entered_at: enteredAt,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  const processId = process_.id;
  const inspection = await admin.intakeInspection.create({ data: {
    tenant_id: tenantId, process_id: processId, inspected_at: enteredAt, completed_at: enteredAt, completed_by: userId,
    bodywork_state: "Sem avarias", paint_state: "Original", tires_state: "Bom", internal_objects: "Nenhum", missing_equipment: "Nenhum", signature_status: "ABSENT",
  } });
  await admin.attachment.create({ data: {
    tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: inspection.id,
    file_url: "https://arquivos.invalid/frente.jpg", metadata: { set: "FRONT" },
  } });
  await admin.processNotification.createMany({ data: ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"].map((kind) => ({
    tenant_id: tenantId, process_id: processId, kind, status: "ISSUED", channel: "EDICT", due_at: enteredAt, issued_at: enteredAt,
  })) });
  await admin.processCharge.create({ data: { tenant_id: tenantId, process_id: processId, kind: "REMOVAL", unit_amount: "150.00", total_amount: "150.00" } });
  const event = await admin.auctionEvent.create({ data: {
    tenant_id: tenantId, branch_id: branchId, name: "Leilão de ensaio", classification: "CONSERVED", auction_on: new Date(auctionOn),
    client_action_id: randomUUID(), created_by: userId, updated_by: userId,
  } });
  const [auctioneer] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO official_auctioneers (tenant_id, name, email, status, created_by, updated_by)
    VALUES (${tenantId}::uuid, 'Leiloeiro de ensaio', 'leiloeiro@example.invalid', 'ACTIVE', ${userId}::uuid, ${userId}::uuid) RETURNING id::text`;

  const call = async (who: typeof monta, path: string, body?: Record<string, unknown>) => {
    const answer = await requestJson(h.baseUrl, `/api/v1/auction-events/${event.id}${path}`, { method: body ? "POST" : "GET", headers: who.headers, ...(body ? { body } : {}) });
    return { status: answer.status, reason: answer.body.error?.reason, data: (answer.body.data ?? answer.body) as Record<string, any>, text: JSON.stringify(answer.body) };
  };
  const vehicle = async () => (await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId }, select: { status: true } })).status;
  const sale = () => admin.auctionAttempt.findFirst({
    where: { tenant_id: tenantId, process_id: processId, outcome: "SOLD" },
    select: { id: true, sold_amount: true, debt_snapshot_amount: true, recorded_by: true },
  });

  // 1. Montar o lote.
  const included = await call(monta, "/lots", { process_ids: [processId], classification: "CONSERVED" });
  assert.equal(included.status, 201, included.text);

  // 2. Preparar e enviar. O provedor segue desligado na rota; o ensaio liga só o serviço dele, com correio falso.
  const created = await call(monta, "/lot-dispatches", { auctioneer_id: auctioneer!.id });
  assert.equal(created.status, 201, created.text);
  const dispatchId = created.data.id as string;
  const packages = new Map<string, Buffer>();
  const packageOf = (ref: string) => { const file = packages.get(ref); assert.ok(file, "pacote ausente"); return file; };
  const store = {
    retention: "permanent" as const,
    async put({ dispatchId: id, version, filePath }: { dispatchId: string; version: number; filePath: string }) {
      const ref = `${id}/v${version}.zip`;
      packages.set(ref, await readFile(filePath));
      return { ref };
    },
    async head({ ref }: { ref: string }) { return { bytes: packageOf(ref).length }; },
    async open({ ref }: { ref: string }) { return Readable.from([packageOf(ref)]); },
    async assertPermanentRetention() {},
  };
  const scopes = new RlsUserAccessScopeRepository(client);
  const outbox = new PrismaAuctionLotOutboxRepository(client);
  const mailer = new FakeAuctionLotMailer();
  let clock = new Date();
  const work = async (withMail: boolean) => {
    clock = new Date(Math.max(Date.now(), clock.getTime()) + 1000);
    await createAuctionLotOutboxConsumer({
      repository: outbox, now: () => clock,
      prepare: createAuctionLotDispatchPrepareJobHandler({ client, store, accessScopes: scopes }),
      send: withMail ? createAuctionLotDispatchSendJobHandler({
        client, store, mailer, handOver: outbox.resumePassage, reserveDelivery: outbox.reserveDelivery.bind(outbox),
      }) : undefined,
    })(tenantId);
  };
  await work(false);
  const dispatchStatus = async () => (await admin.auctionLotDispatch.findUniqueOrThrow({ where: { id: dispatchId }, select: { status: true } })).status;
  assert.equal(await dispatchStatus(), "READY");
  const closed = await call(monta, `/lot-dispatches/${dispatchId}/send`, {});
  assert.deepEqual([closed.status, closed.reason], [503, "lot_mail_provider_unavailable"], closed.text);
  await new AuctionLotDispatchService(new PrismaAuctionLotDispatchRepository(client), scopes, { providerAvailable: true, senderDomain: "example.invalid" }, new RlsYardBranchReader(client))
    .send({ tenantId, userId }, event.id, dispatchId);
  assert.equal(await vehicle(), "ACTIVE_CUSTODY", "sem recibo do correio o veículo não passa");
  await work(true);
  assert.deepEqual(mailer.messages.map(({ to }) => to), ["leiloeiro@example.invalid"]);
  assert.equal(await dispatchStatus(), "SENT");
  assert.equal(await vehicle(), "LOTTED");

  // 3. O leiloeiro entra no portal com a chave dele, baixa o pacote e confirma.
  const secret = "s".repeat(43);
  const issued = await new PrismaAuctioneerPortalAccessRepository(client).issue({ tenantId, userId, auctioneerId: auctioneer!.id, secretHash: hashOpaqueValue(secret), validDays: 30 });
  assert.ok(typeof issued === "object", String(issued));
  const router = Router();
  router.use("/acesso", createAuctioneerPortalRouter({
    tenantId, enabled: () => true, repository: new PrismaAuctioneerPortalRepository(client), store: store as never,
    cutoverAdmission: { begin: async () => "recibo", complete: async () => undefined },
  }));
  const portal = createPortalApp({ auctioneerRouter: router }).listen(0, "127.0.0.1");
  await new Promise((resolve) => portal.once("listening", resolve));
  t.after(() => new Promise((resolve) => portal.close(resolve)));
  const visit = (path: string, fields: Record<string, string>) =>
    fetch(`http://127.0.0.1:${(portal.address() as AddressInfo).port}/portal/v1/auctioneer/acesso${path}`, { method: "POST", body: new URLSearchParams(fields) });
  const page = await (await visit("", { chave: `${issued.key.id}.${secret}` })).text();
  assert.match(page, /Leilão de ensaio/);
  const sessao = /name="sessao" value="([^"]+)"/.exec(page)?.[1] ?? "";
  assert.equal(/name="envio" value="([^"]+)"/.exec(page)?.[1], dispatchId);
  const file = Buffer.from(await (await visit("/pacote", { sessao, envio: dispatchId })).arrayBuffer());
  assert.deepEqual(file, [...packages.values()][0]);
  assert.equal((await visit("/confirmar", { sessao, envio: dispatchId })).status, 200);
  assert.equal(await dispatchStatus(), "CONFIRMED");

  // 4 e 5. Retorno lançado por uma pessoa e conferido por outra.
  const listed = await call(monta, "/return");
  const launched = await call(monta, "/return/entries", { client_action_id: randomUUID(), item_id: listed.data.items[0].item_id, sale_amount: "1500.00" });
  assert.equal(launched.status, 201, launched.text);
  assert.equal(await sale(), null);
  assert.equal((await call(monta, `/return/entries/${launched.data.id}/confirm`, {})).reason, "self_review_forbidden");
  const confirmed = await call(confere, `/return/entries/${launched.data.id}/confirm`, {});
  assert.equal(confirmed.status, 200, confirmed.text);
  const sold = (await sale())!;
  assert.deepEqual([sold.sold_amount?.toFixed(2), sold.recorded_by, await vehicle()], ["1500.00", userId, "AUCTIONED"]);
  // A dívida fotografada é a soma do que está em aberto na cobrança: diárias a R$ 40,00 e o reboque de R$ 150,00.
  const charges = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: processId, settled_at: null }, select: { kind: true, total_amount: true } });
  const debt = charges.reduce((sum, { total_amount }) => sum + Number(total_amount), 0).toFixed(2);
  assert.equal(sold.debt_snapshot_amount?.toFixed(2), debt);
  assert.ok(Number(debt) > 150 && (Number(debt) - 150) % 40 === 0, debt);

  // 6. Correção pedida por uma pessoa e decidida por outra.
  const asked = await call(monta, "/result-differences", { process_id: processId, outcome: "SOLD", sold_amount: "1800.00" });
  assert.equal(asked.status, 201, asked.text);
  const decision = { difference_ids: [asked.data.id], decision: "confirm", reason: "Valor trocado na digitação" };
  assert.equal((await call(monta, "/result-differences/decide", decision)).reason, "self_confirmation_forbidden");
  assert.equal((await sale())!.sold_amount?.toFixed(2), "1500.00");
  const decided = await call(confere, "/result-differences/decide", decision);
  assert.equal(decided.status, 200, decided.text);

  // 7. Resultado final: só o valor da venda mudou.
  const final = (await sale())!;
  assert.deepEqual([final.id, final.sold_amount?.toFixed(2), final.debt_snapshot_amount?.toFixed(2)], [sold.id, "1800.00", debt]);
  assert.equal(await vehicle(), "AUCTIONED");
  const statement = await (await createDefaultChargeService()).getStatement(
    { tenantId, userId, roles: ["manager"], permissions: [...ROLE_PERMISSIONS.manager] } as never, processId, new Date(), auctionOn);
  assert.equal(Number(statement.projection!.balance).toFixed(2), debt);
  assert.equal(mailer.messages.length, 1, "nenhum outro e-mail saiu");
});
