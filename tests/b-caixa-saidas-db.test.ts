import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { deriveBusinessDate, parseBusinessDate } from "../src/config/business-time.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaAttachmentRepository } from "../src/modules/attachments/attachment-prisma.repository.js";
import { PrismaCashOutLimitUow, PrismaCashOutPaymentUow, PrismaFinancialCashSessionUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";
import { CashOutLimitService } from "../src/modules/financial-cash-sessions/cash-out-limit.js";
import { CashOutReviewService } from "../src/modules/financial-cash-sessions/cash-out-review.service.js";
import { CashOutPaymentService, type CashOutPaymentUow } from "../src/modules/financial-cash-sessions/cash-out-payment.service.js";
import { PrismaFinancialEntryRepository, RlsPrismaAccountReader, RlsPrismaFinancialEntryRepository } from "../src/modules/financial-entries/financial-entry-prisma.repository.js";
import { FinancialEntryService } from "../src/modules/financial-entries/financial-entry.service.js";
import { RlsPrismaFinancialPeriodCloseRepository } from "../src/modules/financial-titles/financial-title-prisma.repository.js";
import { PrismaFinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow-prisma.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const url = process.env.DATABASE_URL?.trim();
assert.ok(url, "DATABASE_URL é obrigatória para o teste de banco");
const admin = createPrismaClient(url);
let role: EphemeralRole | undefined;
const tenants: string[] = [];

// O job `backend` só migra: Gestor e Administrador globais nascem do provisionamento do deploy (idempotente, sob trava).
before(() => {
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: process.env, stdio: "pipe" });
});

after(async () => {
  try {
    for (const tenant of tenants) {
      await admin.financialEntry.updateMany({ where: { tenant_id: tenant, cash_out_request_id: { not: null } }, data: { cash_out_request_id: null } });
      await admin.cashOutRequest.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialEntry.deleteMany({ where: { tenant_id: tenant } });
      await admin.tenantSetting.deleteMany({ where: { tenant_id: tenant } });
      await admin.attachment.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialCashSession.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialAccountYard.deleteMany({ where: { tenant_id: tenant } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenant } });
      await admin.yard.updateMany({ where: { tenant_id: tenant }, data: { financial_account_id: null } });
      await admin.yard.deleteMany({ where: { tenant_id: tenant } });
      await admin.branch.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialAccount.deleteMany({ where: { tenant_id: tenant } });
    }
    await cleanupIdentityFixture(admin, tenants);
  } finally {
    await role?.drop();
    await admin.$disconnect();
  }
}, { timeout: 120_000 });

test("T-CAIXA-FILA-SNAPSHOT: página e total preservam o estado da fila durante a autorização", { timeout: 120_000 }, async () => {
  role ??= await createEphemeralRole(admin, url);
  const slug = `cashout-snapshot-${randomUUID()}`;
  const org = await createOrgWithUser(admin, { name: "Operador", slug, email: `${slug}@example.test`, password: "SenhaForte#123", roleKey: "legacy_release_operator" });
  tenants.push(org.tenantId);
  const yard = await admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(admin, org.tenantId), name: "Patio", address: "Endereco" } });
  const account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa" } });
  await admin.financialAccountYard.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id } });
  const session = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id, opening_amount: 100, opened_by: org.userId } });
  const manager = await admin.user.create({ data: { tenant_id: org.tenantId, name: "Gestor", email: `manager-${slug}@example.test`, status: "active" } });
  await admin.userAccessScope.createMany({ data: [org.userId, manager.id].map((userId) => ({
    tenant_id: org.tenantId, user_id: userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId,
  })) });
  const waiting = await admin.cashOutRequest.create({ data: {
    tenant_id: org.tenantId, yard_id: yard.id, cash_session_id: session.id, requested_by: org.userId,
    kind: "withdrawal", destination: "Banco", responsible_name: "Responsavel", amount: 10,
    status: "pending", client_action_id: randomUUID(),
  } });
  const actor = { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] } as const;
  const managerActor = { ...actor, userId: manager.id };
  const review = new CashOutReviewService(new PrismaCashOutPaymentUow(role.client));
  assert.deepEqual(await review.listPending(actor, { offset: "10" }), { items: [], total: 1, limit: 50, offset: 10 });

  let signalPageRead!: () => void;
  const pageRead = new Promise<void>((resolve) => { signalPageRead = resolve; });
  const approval = pageRead.then(() => review.approve(managerActor, waiting.id));
  const reader = role.client.$extends({
    query: {
      cashOutRequest: {
        async findMany({ args, query }) {
          const rows = await query(args);
          signalPageRead();
          await approval;
          return rows;
        },
        async count({ args, query }) {
          await approval;
          return query(args);
        },
      },
      user: {
        // A consulta SQL única já devolveu a página quando o serviço busca o nome do solicitante.
        async findMany({ args, query }) {
          if (args.select?.name) {
            signalPageRead();
            await approval;
          }
          return query(args);
        },
      },
    },
  });
  const page = await new CashOutReviewService(new PrismaCashOutPaymentUow(reader as unknown as PrismaClient)).listPending(actor, {});
  assert.equal((await approval).status, "paid");
  assert.deepEqual({ ids: page.items.map((item) => item.id), total: page.total }, { ids: [waiting.id], total: 1 });
  assert.deepEqual(await review.listPending(actor, {}), { items: [], total: 0, limit: 50, offset: 0 });
});

test("pagamento atômico, concorrência por gaveta e destino, reenvio e posse do comprovante", { timeout: 120_000 }, async () => {
  const grants = await admin.$queryRaw<Array<{ role_key: string; permission_key: string }>>`
    SELECT r.key AS role_key, p.key AS permission_key FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
     WHERE r.tenant_id IS NULL AND p.key IN ('charging:cash_out', 'charging:cash_out_approve')
     ORDER BY r.key, p.key
  `;
  assert.deepEqual(grants.map((row) => `${row.role_key}:${row.permission_key}`), [
    "legacy_release_operator:charging:cash_out", "legacy_unit_manager:charging:cash_out", "legacy_unit_manager:charging:cash_out_approve",
    "legacy_yard_supervisor:charging:cash_out", "legacy_yard_supervisor:charging:cash_out_approve", "manager:charging:cash_out",
    "manager:charging:cash_out_approve", "tenant_admin:charging:cash_out", "tenant_admin:charging:cash_out_approve",
  ]);
  const index = await admin.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'cash_out_requests_paid_day_idx'`;
  assert.equal(index.length, 1);
  assert.equal(index[0]?.indexdef.replace(/\s+/g, " ").trim(), "CREATE INDEX cash_out_requests_paid_day_idx ON public.cash_out_requests USING btree (tenant_id, yard_id, COALESCE(approved_at, requested_at)) WHERE ((status = 'paid'::text) AND (deleted_at IS NULL))");
  role ??= await createEphemeralRole(admin, url);
  const slug = `cashout-${randomUUID()}`;
  const org = await createOrgWithUser(admin, { name: "Operador", slug, email: `${slug}@example.test`, password: "SenhaForte#123", roleKey: "legacy_release_operator" });
  tenants.push(org.tenantId);
  const yard = await admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(admin, org.tenantId), name: "Patio", address: "Endereco" } });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa" } });
  const otherAccount = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa 2" } });
  await admin.financialAccountYard.createMany({
    data: [account, otherAccount].map(({ id }) => ({ tenant_id: org.tenantId, yard_id: yard.id, account_id: id })),
  });
  const session = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id, opening_amount: 50, opened_by: org.userId } });
  const session2 = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: otherAccount.id, opening_amount: 100, opened_by: org.userId } });
  const actor = { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] } as const;
  const service = new CashOutPaymentService(new PrismaCashOutPaymentUow(role.client));
  const withdrawal = (amount: string, destination: string, action = randomUUID()) => ({ kind: "withdrawal", amount, destination, responsible_name: "Responsavel", client_action_id: action });

  const one = withdrawal("40.00", "Banco");
  const two = withdrawal("40.00", "Banco");
  const race = await Promise.allSettled([service.register(actor, session.id, one), service.register(actor, session.id, two)]);
  assert.equal(race.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(race.filter((x) => x.status === "rejected" && x.reason.reason === "cash_out_insufficient_drawer").length, 1);
  assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId } }), 1);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, cash_session_id: session.id } }), 1);
  const winning = race[0]?.status === "fulfilled" ? one : two;
  const replay = await service.register(actor, session.id, winning);
  assert.equal(replay.status, "paid");
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, cash_session_id: session.id } }), 1);

  // Duas contas do mesmo pátio: a soma diária deve serializar além da trava da sessão.
  const session3Account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa 3" } });
  await admin.financialAccountYard.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: session3Account.id } });
  const session3 = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: session3Account.id, opening_amount: 100, opened_by: org.userId } });
  const destinationPrefix = "A".repeat(198);
  const split = await Promise.all([
    service.register(actor, session2.id, withdrawal("10.00", `${destinationPrefix}    B`)),
    service.register(actor, session3.id, withdrawal("10.00", "Outro destino")),
  ]);
  assert.deepEqual(split.map((x) => x.status).sort(), ["paid", "pending"]);
  const savedDestination = await admin.cashOutRequest.findUniqueOrThrow({
    where: { tenant_id_id: { tenant_id: org.tenantId, id: split[0].id } },
    select: { destination: true },
  });
  assert.equal(savedDestination.destination, `${destinationPrefix} B`);

  // Pedido de ontem, aprovado hoje, integra a soma de pagamentos de hoje.
  const waiting = split.find((item) => item.status === "pending");
  assert.ok(waiting);
  await admin.cashOutRequest.update({ where: { tenant_id_id: { tenant_id: org.tenantId, id: waiting.id } }, data: { requested_at: new Date(Date.now() - 48 * 60 * 60 * 1000) } });
  const limit = new CashOutLimitService(new PrismaCashOutLimitUow(role.client));
  await limit.write(actor, { limit_cents: 10000 });
  const manager = await admin.user.create({ data: { tenant_id: org.tenantId, name: "Gestor", email: `manager-${slug}@example.test`, status: "active" } });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: manager.id, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const managerActor = { ...actor, userId: manager.id };
  const review = new CashOutReviewService(new PrismaCashOutPaymentUow(role.client));
  const pendingPage = await review.listPending(actor, {});
  assert.ok(pendingPage.items.some((item) => item.id === waiting.id));
  assert.ok(pendingPage.items.every((item) => item.yardId === yard.id));
  const hiddenYard = await admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(admin, org.tenantId), name: "Outro patio", address: "Endereco" } });
  await assert.rejects(review.listPending(actor, { yard_id: hiddenYard.id }), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  await assert.rejects(review.approve(actor, waiting.id), (error: unknown) => (error as { reason?: string }).reason === "cash_out_self_approval_forbidden");
  assert.equal((await review.approve(managerActor, waiting.id)).status, "paid");
  const subsequent = await service.register(actor, session3.id, withdrawal("50.00", "MERCADO   CENTRAL"));
  assert.equal(subsequent.status, "pending");
  const approvedRow = await admin.cashOutRequest.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org.tenantId, id: waiting.id } } });
  assert.equal(approvedRow.approved_by, manager.id);
  assert.ok(approvedRow.approved_at);

  // Os próximos pagamentos começam em outro dia de negócio.
  const yesterday = new Date(Date.now() - 48 * 60 * 60 * 1000);
  await admin.cashOutRequest.updateMany({ where: { tenant_id: org.tenantId }, data: { requested_at: yesterday, approved_at: yesterday } });
  // Espaço Unicode e diferença de caixa atravessam as duas contas.
  await limit.write(actor, { limit_cents: 5000 });
  const unicodeA = await service.register(actor, session2.id, withdrawal("30.00", "SİMİT\u00a0  CENTRAL"));
  const unicodeB = await service.register(actor, session3.id, withdrawal("30.00", "SİMİT CENTRAL"));
  assert.deepEqual([unicodeA.status, unicodeB.status], ["paid", "pending"]);
  assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: unicodeA.id } })).destination, "SİMİT CENTRAL");
  await limit.write(actor, { limit_cents: 10000 });

  const receipt = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session2.id, file_url: "fixture", metadata: {}, uploaded_by: org.userId } });
  const expense = (action: string) => ({ kind: "expense", amount: "1.00", destination: "Diversos", description: "Material", client_action_id: action, receipt: receipt.id });
  const receiptRace = await Promise.allSettled([service.register(actor, session2.id, expense(randomUUID())), service.register(actor, session2.id, expense(randomUUID()))]);
  assert.equal(receiptRace.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(receiptRace.filter((x) => x.status === "rejected" && x.reason.reason === "cash_out_receipt_not_found").length, 1);
  assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId, receipt_id: receipt.id } }), 1);

  // Mesma resposta para ausente, organização, sessão ou usuário incorretos, sem gravar pedido/lançamento.
  const otherSlug = `cashout-other-${randomUUID()}`;
  const other = await createOrgWithUser(admin, { name: "Outra org", slug: otherSlug, email: `${otherSlug}@example.test`, password: "SenhaForte#123", roleKey: "legacy_release_operator" });
  tenants.push(other.tenantId);
  const foreignReceipt = await admin.attachment.create({ data: { tenant_id: other.tenantId, entity_type: "financial_cash_session", entity_id: session2.id, file_url: "fixture", metadata: {}, uploaded_by: org.userId } });
  const wrongSession = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session3.id, file_url: "fixture", metadata: {}, uploaded_by: org.userId } });
  const wrongUser = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session2.id, file_url: "fixture", metadata: {}, uploaded_by: randomUUID() } });
  const nonStored = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session2.id, file_url: "fixture", metadata: {}, uploaded_by: org.userId, status: "pending_review" } });
  const beforeRequests = await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId } });
  const beforeEntries = await admin.financialEntry.count({ where: { tenant_id: org.tenantId } });
  for (const badId of [randomUUID(), foreignReceipt.id, wrongSession.id, wrongUser.id, nonStored.id, receipt.id]) {
    await assert.rejects(service.register(actor, session2.id, { ...expense(randomUUID()), receipt: badId }), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 && (error as { reason?: string }).reason === "cash_out_receipt_not_found");
  }
  assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId } }), beforeRequests);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId } }), beforeEntries);

  const pendingReceipt = await admin.attachment.create({
    data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session2.id,
      file_url: "fixture", metadata: {}, uploaded_by: org.userId },
  });
  assert.ok(await new RlsPrismaAttachmentRepository(role.client).requestPurge(org.tenantId, pendingReceipt.id));
  await assert.rejects(
    service.register(actor, session2.id, { ...expense(randomUUID()), receipt: pendingReceipt.id }),
    { statusCode: 404, reason: "cash_out_receipt_not_found" },
  );
  assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId } }), beforeRequests);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId } }), beforeEntries);

  // Delete e vínculo disputam a MESMA linha; jamais devem confirmar juntos.
  const concurrentReceipt = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session2.id, file_url: "fixture", metadata: {}, uploaded_by: org.userId } });
  const attachments = new RlsPrismaAttachmentRepository(role.client);
  const concurrent = await Promise.allSettled([
    service.register(actor, session2.id, { ...expense(randomUUID()), receipt: concurrentReceipt.id }),
    attachments.requestPurge(org.tenantId, concurrentReceipt.id),
  ]);
  const payment = concurrent[0];
  const deletion = concurrent[1];
  assert.ok(payment && deletion);
  if (payment.status === "fulfilled") {
    assert.equal(deletion.status, "rejected");
    if (deletion.status === "rejected") assert.equal(deletion.reason.reason, "attachment_retained_by_cash_out");
    const retained = await admin.attachment.findUniqueOrThrow({ where: { id: concurrentReceipt.id } });
    assert.equal(retained.deleted_at, null);
    assert.equal(retained.purge_requested_at, null);
    assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId, receipt_id: concurrentReceipt.id } }), 1);
  } else {
    assert.equal(payment.reason.reason, "cash_out_receipt_not_found");
    assert.equal(deletion.status, "fulfilled");
    assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId, receipt_id: concurrentReceipt.id } }), 0);
    const discarded = await admin.attachment.findUniqueOrThrow({ where: { id: concurrentReceipt.id } });
    assert.ok(discarded.purge_requested_at);
    assert.equal(discarded.deleted_at, null);
  }

  // T-09: movimento e detalhe identificam a saída sem duplicar o lançamento.
  assert.ok(replay.entryId);
  const posted = await admin.financialEntry.findUniqueOrThrow({ where: { id: replay.entryId } });
  const dayStart = parseBusinessDate(deriveBusinessDate(posted.created_at));
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  await new PrismaFinancialCashSessionUow(role.client).run(org.tenantId, async (tx) => {
    const movements = await tx.findDayRows(org.tenantId, [yard.id], dayStart, dayEnd, {}, 100, 0);
    const matching = movements.rows.filter((item) => item.id === replay.entryId);
    assert.equal(matching.length, 1);
    assert.equal(matching[0]?.cashOutRequestId, replay.id);
    assert.equal(matching[0]?.destination, "Banco");
    assert.equal(matching[0]?.requestedBy, org.userId);
    const receipts = await tx.findReceiptRows(org.tenantId, session.id, 100, 0);
    const receipt = receipts.find((item) => item.id === replay.entryId);
    assert.equal(receipt?.cashOutRequestId, replay.id);
    assert.equal(receipt?.destination, "Banco");
  });

  // T-07: a saída e seu dono chegam do Prisma; rollback após as DUAS escritas preserva o estado anterior.
  assert.ok(replay.entryId);
  const originalId = replay.entryId;
  const mapped = await new PrismaFinancialEntryRepository(role.client).findById(org.tenantId, originalId);
  // Este reader direto não instala contexto RLS; a leitura com o cliente administrador testa o mapeamento.
  assert.equal(mapped, undefined);
  const mappedAdmin = await new PrismaFinancialEntryRepository(admin).findById(org.tenantId, originalId);
  assert.equal(mappedAdmin?.cashOutRequestId, replay.id);
  const realUnit = new PrismaCashOutPaymentUow(role.client);
  const failingUnit: CashOutPaymentUow = {
    run: <T>(tenant: string, work: Parameters<CashOutPaymentUow["run"]>[1]) => realUnit.run(tenant, (tx) => work({
      ...tx,
      markCashOutReversed: async (...args) => {
        await tx.markCashOutReversed(...args);
        throw new Error("falha após cancelar");
      },
    })) as Promise<T>,
  };
  const failAfterWrites = new CashOutPaymentService(failingUnit);
  await assert.rejects(failAfterWrites.reverse(actor, replay.id, { reason: "Correção necessária" }), /falha após cancelar/);
  assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: replay.id } })).status, "paid");
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, reversal_of: originalId } }), 0);

  // Concorrência real: uma contrapartida e um cancelamento; o perdedor recebe 409.
  const reversals = await Promise.allSettled([
    service.reverse(actor, replay.id, { reason: "Correção necessária" }),
    service.reverse(actor, replay.id, { reason: "Correção necessária" }),
  ]);
  assert.equal(reversals.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(reversals.filter((item) => item.status === "rejected" && item.reason.reason === "already_reversed").length, 1);
  const counters = await admin.financialEntry.findMany({ where: { tenant_id: org.tenantId, reversal_of: originalId } });
  assert.equal(counters.length, 1);
  assert.equal(counters[0]?.direction, "in");
  assert.equal(counters[0]?.payment_method, "cash");
  assert.equal(counters[0]?.cash_session_id, session.id);
  assert.equal(Number(counters[0]?.amount), 40);
  assert.equal(counters[0]?.created_by, org.userId);
  assert.match(counters[0]?.description ?? "", /Motivo: Correção necessária/);
  assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: replay.id } })).status, "cancelled");
  assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: originalId } })).deleted_at, null);
  const sessionEntries = await admin.financialEntry.findMany({ where: { tenant_id: org.tenantId, cash_session_id: session.id } });
  const net = sessionEntries.reduce((sum, entry) => sum + (entry.direction === "in" ? Number(entry.amount) : -Number(entry.amount)), 0);
  assert.equal(Number(session.opening_amount) + net, 50);

  // As duas portas disputam o MESMO original; o banco só admite uma contrapartida.
  const cross = await service.register(actor, session2.id, withdrawal("1.00", "Outro destino"));
  assert.equal(cross.status, "paid");
  assert.ok(cross.entryId);
  const financial = new FinancialEntryService(
    new RlsPrismaFinancialEntryRepository(role.client),
    new RlsPrismaFinancialPeriodCloseRepository(role.client),
    new RlsPrismaAccountReader(role.client),
    async () => { throw new Error("saída não é título"); },
    async () => new PrismaFinancialUnitOfWork(role!.client),
    async () => ({ findActiveByLinkedEntry: async () => undefined }),
  );
  await assert.rejects(financial.delete(actor, cross.entryId), (error: unknown) => (error as { reason?: string }).reason === "cash_out_entry_immutable");
  await assert.rejects(financial.reverse(actor, cross.entryId, {}), (error: unknown) => (error as { reason?: string }).reason === "cash_out_reverse_use_cashier");
  const crossRace = await Promise.allSettled([
    financial.reverse(actor, cross.entryId, { reason: "Correção financeira" }),
    service.reverse(actor, cross.id, { reason: "Correção no balcão" }),
  ]);
  assert.equal(crossRace.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(crossRace.filter((item) => item.status === "rejected" && item.reason.reason === "cash_out_reverse_use_cashier").length, 1);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, reversal_of: cross.entryId } }), 1);

  // Fechar o MESMO caixa impede balcão e não altera valores congelados.
  const anotherPaid = split.find((item) => item.status === "paid");
  assert.ok(anotherPaid?.cashSessionId);
  await admin.financialCashSession.update({ where: { id: anotherPaid.cashSessionId }, data: { status: "closed", expected_amount: 70, counted_amount: 70, difference_amount: 0, closed_by: org.userId, closed_at: new Date() } });
  const frozen = await admin.financialCashSession.findUniqueOrThrow({ where: { id: anotherPaid.cashSessionId } });
  await assert.rejects(service.reverse(actor, anotherPaid.id, { reason: "Correção necessária" }), (error: unknown) => (error as { reason?: string }).reason === "cash_session_closed");
  const stillFrozen = await admin.financialCashSession.findUniqueOrThrow({ where: { id: anotherPaid.cashSessionId } });
  assert.deepEqual(stillFrozen, frozen);
  assert.ok(anotherPaid.entryId);
  const reopened = await admin.financialCashSession.create({ data: {
    tenant_id: org.tenantId, yard_id: yard.id, account_id: frozen.account_id, opening_amount: 70, opened_by: org.userId,
  } });
  await assert.rejects(financial.reverse(actor, anotherPaid.entryId, { reason: "Correção após fechamento" }), (error: unknown) => (error as { reason?: string }).reason === "cash_out_reverse_use_cashier");
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, reversal_of: anotherPaid.entryId } }), 0);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, cash_session_id: reopened.id } }), 0);
  assert.deepEqual(await admin.financialCashSession.findUniqueOrThrow({ where: { id: frozen.id } }), frozen);

});

// ============================================================================
// D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA — a correção é ação EXCLUSIVA do
// contexto Financeiro: saída paga de gaveta JÁ FECHADA é estornada por rota
// própria (motivo 3–500 + ator autenticado), o contra-lançamento nasce FORA
// da gaveta (sem sessão) e o fechamento (totais congelados) não muda. O
// estorno do balcão na sessão aberta segue intocado.
// ============================================================================

type HttpReply = { status: number; body: any };

async function fixtureCorrecao(prefix: string) {
  role ??= await createEphemeralRole(admin, url);
  const slug = `${prefix}-${randomUUID()}`;
  const org = await createOrgWithUser(admin, { name: "Operador", slug, email: `${slug}@example.test`, password: "SenhaForte#123", roleKey: "legacy_release_operator" });
  tenants.push(org.tenantId);
  const yard = await admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(admin, org.tenantId), name: "Patio", address: "Endereco" } });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa" } });
  await admin.financialAccountYard.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id } });
  const session = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id, opening_amount: 50, opened_by: org.userId } });
  // O Financeiro (perfil canônico `finance`) é PESSOA DISTINTA do autor da saída — M-CAIXA-CORRIGE-CARIMBO.
  // O papel de sistema global `finance` (provisionado no before) traz `financial_entries:reverse` em role_permissions.
  const financeUser = await admin.user.create({ data: { tenant_id: org.tenantId, name: "Financeiro", email: `fin-${slug}@example.test`, status: "active" } });
  const financeRole = await admin.role.findFirstOrThrow({ where: { key: "finance", tenant_id: null } });
  await admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: financeUser.id, role_id: financeRole.id } });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: financeUser.id, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const balcaoActor = { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] } as const;
  const service = new CashOutPaymentService(new PrismaCashOutPaymentUow(role.client));
  const register = (amount: string, destination: string) =>
    service.register(balcaoActor, session.id, { kind: "withdrawal", amount, destination, responsible_name: "Responsavel", client_action_id: randomUUID() });
  return { org, slug, yard, account, session, financeUser, balcaoActor, service, register };
}

/** Porta HTTP mínima real: portão de sessão + RBAC persistente + o router do bloco (resolvers padrão). */
async function startCorrecaoHttp() {
  role ??= await createEphemeralRole(admin, url);
  (globalThis as { prisma?: unknown }).prisma = role.client;
  const [{ default: express }, auth, cashOut] = await Promise.all([
    import("express"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/financial-cash-sessions/cash-out.routes.js"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", auth.attachAuthenticatedActor(), cashOut.createCashOutRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = (userId: string, tenantId: string, email: string, roles: readonly string[]) =>
    auth.signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: [...roles] });
  const post = async (path: string, accessToken: string, body: unknown): Promise<HttpReply> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: text }; }
  };
  return { server, token, post };
}

const fecharGaveta = async (sessionId: string, closedBy: string) => {
  await admin.financialCashSession.update({ where: { id: sessionId }, data: { status: "closed", expected_amount: 40, counted_amount: 40, difference_amount: 0, closed_by: closedBy, closed_at: new Date() } });
  return admin.financialCashSession.findUniqueOrThrow({ where: { id: sessionId } });
};

test("T-CAIXA-CORRIGE-FECHADO: rota financeira estorna saída paga de sessão fechada com motivo, ator e lançamento inverso fora da gaveta", { timeout: 180_000 }, async () => {
  const fx = await fixtureCorrecao("corrige-fechado");
  const http = await startCorrecaoHttp();
  try {
    const paidA = await fx.register("20.00", "Banco");
    const paidB = await fx.register("10.00", "Outro destino");
    assert.deepEqual([paidA.status, paidB.status], ["paid", "paid"]);
    assert.ok(paidA.entryId && paidB.entryId);
    const frozen = await fecharGaveta(fx.session.id, fx.org.userId);
    const finToken = await http.token(fx.financeUser.id, fx.org.tenantId, `fin-${fx.slug}@example.test`, ["finance"]);

    const correction = await http.post(`/api/v1/yard-cash-sessions/cash-outs/${paidA.id}/finance-reverse`, finToken, { reason: "Lançamento duplicado na gaveta" });
    assert.equal(correction.status, 200, JSON.stringify(correction.body));
    assert.equal(correction.body.data.status, "cancelled");
    assert.ok(correction.body.data.counterEntryId);

    // Contra-lançamento: FORA da gaveta, ligado ao original, autor = o financeiro AUTENTICADO (não o autor da saída), motivo gravado.
    const counter = await admin.financialEntry.findUniqueOrThrow({ where: { id: correction.body.data.counterEntryId } });
    assert.equal(counter.direction, "in");
    assert.equal(counter.payment_method, "cash");
    assert.equal(counter.cash_session_id, null);
    assert.equal(counter.reversal_of, paidA.entryId);
    assert.equal(Number(counter.amount), 20);
    assert.notEqual(fx.financeUser.id, fx.org.userId);
    assert.equal(counter.created_by, fx.financeUser.id); // M-CAIXA-CORRIGE-CARIMBO morre aqui
    assert.match(counter.description ?? "", /Motivo: Lançamento duplicado na gaveta/);
    assert.equal(counter.yard_id, fx.yard.id);
    assert.equal(counter.account_id, fx.account.id);

    // O original permanece, o pedido fica estornado e o fechamento congelado é idêntico, campo a campo.
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: paidA.entryId } })).deleted_at, null);
    assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: paidA.id } })).status, "cancelled");
    assert.deepEqual(await admin.financialCashSession.findUniqueOrThrow({ where: { id: fx.session.id } }), frozen);
    // A gaveta fechada guarda só os lançamentos originais (saída A + saída B); o inverso não entrou nela.
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, cash_session_id: fx.session.id } }), 2);

    // Atomicidade: falha depois do cancelamento desfaz TUDO — pedido segue pago e nenhum contra-lançamento fica.
    const realUnit = new PrismaCashOutPaymentUow(role!.client);
    const failingUnit: CashOutPaymentUow = {
      run: <T>(tenant: string, work: Parameters<CashOutPaymentUow["run"]>[1]) => realUnit.run(tenant, (tx) => work({
        ...tx,
        markCashOutReversed: async (...args) => {
          await tx.markCashOutReversed(...args);
          throw new Error("falha após cancelar");
        },
      })) as Promise<T>,
    };
    const finActor = { tenantId: fx.org.tenantId, userId: fx.financeUser.id, roles: [], permissions: [] } as const;
    await assert.rejects(new CashOutPaymentService(failingUnit).reverseClosed(finActor, paidB.id, { reason: "Correção atômica" }), /falha após cancelar/);
    assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: paidB.id } })).status, "paid");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidB.entryId } }), 0);
    assert.deepEqual(await admin.financialCashSession.findUniqueOrThrow({ where: { id: fx.session.id } }), frozen);
  } finally {
    http.server.close();
  }
});

test("T-CAIXA-CORRIGE-RECUSA: exige sessão fechada, motivo e autorização; segunda correção recebe o conflito existente", { timeout: 180_000 }, async () => {
  const fx = await fixtureCorrecao("corrige-recusa");
  const http = await startCorrecaoHttp();
  try {
    const paidA = await fx.register("20.00", "Banco");
    const paidB = await fx.register("10.00", "Outro destino");
    assert.ok(paidA.entryId && paidB.entryId);
    const finToken = await http.token(fx.financeUser.id, fx.org.tenantId, `fin-${fx.slug}@example.test`, ["finance"]);
    const balcaoToken = await http.token(fx.org.userId, fx.org.tenantId, `${fx.slug}@example.test`, ["legacy_release_operator"]);
    const pathA = `/api/v1/yard-cash-sessions/cash-outs/${paidA.id}/finance-reverse`;
    const pathB = `/api/v1/yard-cash-sessions/cash-outs/${paidB.id}/finance-reverse`;

    // Gaveta ABERTA: a ação financeira recusa; nada é gravado.
    const openRefusal = await http.post(pathA, finToken, { reason: "Ainda aberto" });
    assert.equal(openRefusal.status, 409);
    assert.equal(openRefusal.body.error.reason, "cash_session_open");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidA.entryId } }), 0);

    // Controle: o balcão continua autorizado na sessão aberta, e o inverso dele VOLTA para a gaveta.
    const balcao = await fx.service.reverse(fx.balcaoActor, paidA.id, { reason: "Correção no balcão" });
    assert.equal(balcao.status, "cancelled");
    assert.ok(balcao.counterEntryId);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: balcao.counterEntryId } })).cash_session_id, fx.session.id);

    // Pedido acima do limite fica pendente; o fechamento o aceita, mas a correção exige saída PAGA.
    const limit = new CashOutLimitService(new PrismaCashOutLimitUow(role!.client));
    await limit.write(fx.balcaoActor, { limit_cents: 500 });
    const pending = await fx.register("10.00", "Terceiro destino");
    assert.equal(pending.status, "pending");
    const frozen = await fecharGaveta(fx.session.id, fx.org.userId);

    // Autorização: o perfil do balcão (sem financial_entries:reverse) não entra na ação financeira.
    assert.equal((await http.post(pathB, balcaoToken, { reason: "Tentativa do balcão" })).status, 403);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidB.entryId } }), 0);

    // Motivo obrigatório, 3–500 caracteres, sem campos estranhos.
    assert.equal((await http.post(pathB, finToken, {})).status, 422);
    assert.equal((await http.post(pathB, finToken, { reason: "ab" })).status, 422);
    assert.equal((await http.post(pathB, finToken, { reason: "x".repeat(501) })).status, 422);
    assert.equal((await http.post(pathB, finToken, { reason: "Motivo válido", extra: 1 })).status, 422);
    assert.equal((await http.post(pathB, finToken, { reason: "   " })).status, 422);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidB.entryId } }), 0);

    // Saída não paga (pendente na gaveta fechada): 409, nada gravado.
    const unpaid = await http.post(`/api/v1/yard-cash-sessions/cash-outs/${pending.id}/finance-reverse`, finToken, { reason: "Pedido pendente" });
    assert.equal(unpaid.status, 409);
    assert.equal(unpaid.body.error.reason, "cash_out_not_paid");

    // Duas correções AO MESMO TEMPO: uma estorna, a outra recebe o conflito existente, sem lançamento extra.
    const race = await Promise.all([http.post(pathB, finToken, { reason: "Correção um" }), http.post(pathB, finToken, { reason: "Correção dois" })]);
    assert.deepEqual(race.map((item) => item.status).sort((x, y) => x - y), [200, 409]);
    assert.equal(race.find((item) => item.status === 409)?.body.error.reason, "already_reversed");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidB.entryId } }), 1);
    assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: paidB.id } })).status, "cancelled");

    // Segunda correção da saída já estornada no balcão: o MESMO conflito existente, sem lançamento extra.
    const repeat = await http.post(pathA, finToken, { reason: "De novo" });
    assert.equal(repeat.status, 409);
    assert.equal(repeat.body.error.reason, "already_reversed");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidA.entryId } }), 1);

    // Alcance de pátio no servidor: o financeiro sem alcance não vê a saída (404, não 409).
    await admin.userAccessScope.deleteMany({ where: { tenant_id: fx.org.tenantId, user_id: fx.financeUser.id } });
    const outOfScope = await http.post(`/api/v1/yard-cash-sessions/cash-outs/${pending.id}/finance-reverse`, finToken, { reason: "Sem alcance" });
    assert.equal(outOfScope.status, 404);
    assert.equal(outOfScope.body.error.reason, "cash_out_not_found");

    // Em toda a rodada de recusas o fechamento congelado ficou intacto.
    assert.deepEqual(await admin.financialCashSession.findUniqueOrThrow({ where: { id: fx.session.id } }), frozen);
  } finally {
    http.server.close();
  }
});

// CONCERTO G1 (j1saidaerradafechada-2712) — D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA é literal: SÓ o
// Financeiro corrige. A chave financial_entries:reverse sozinha não basta (tenant_admin também a recebe
// por role_permissions): a rota exige um dos perfis do Financeiro — `finance` (canônico) ou
// `legacy_finance` (o Financeiro trazido do sistema antigo). Qualquer outro perfil, mesmo com a chave,
// recebe 403 com motivo próprio (`finance_profile_required`); sem a chave, vale o 403 do portão existente.
test("T-CAIXA-CORRIGE-PERFIL: finance e legacy_finance corrigem; tenant_admin com a chave e gestor sem ela recebem 403", { timeout: 180_000 }, async () => {
  const fx = await fixtureCorrecao("corrige-perfil");
  const http = await startCorrecaoHttp();
  try {
    const limit = new CashOutLimitService(new PrismaCashOutLimitUow(role!.client));
    await limit.write(fx.balcaoActor, { limit_cents: 100_000 });
    // A gaveta abre com R$ 50: quatro retiradas de R$ 10 cabem no numerário (o limite do dia foi elevado).
    const paidFin = await fx.register("10.00", "Banco");
    const paidLegacy = await fx.register("10.00", "Conta");
    const paidAdmin = await fx.register("10.00", "Outro destino");
    const paidGestor = await fx.register("10.00", "Quarto destino");
    assert.deepEqual([paidFin.status, paidLegacy.status, paidAdmin.status, paidGestor.status], ["paid", "paid", "paid", "paid"]);
    assert.ok(paidFin.entryId && paidLegacy.entryId && paidAdmin.entryId && paidGestor.entryId);
    const frozen = await fecharGaveta(fx.session.id, fx.org.userId);

    // Usuário com papel de sistema global (tenant_id null, provisionado no before) e alcance de pátio.
    const usuarioComPapelGlobal = async (key: string, name: string) => {
      const user = await admin.user.create({ data: { tenant_id: fx.org.tenantId, name, email: `${key}-${fx.slug}@example.test`, status: "active" } });
      const globalRole = await admin.role.findFirstOrThrow({ where: { key, tenant_id: null } });
      await admin.userRoleAssignment.create({ data: { tenant_id: fx.org.tenantId, user_id: user.id, role_id: globalRole.id } });
      await admin.userAccessScope.create({ data: { tenant_id: fx.org.tenantId, user_id: user.id, scope_type: "YARD", yard_id: fx.yard.id, created_by: fx.org.userId, updated_by: fx.org.userId } });
      return user;
    };
    const legacyUser = await usuarioComPapelGlobal("legacy_finance", "Financeiro Antigo");
    const orgAdmin = await usuarioComPapelGlobal("tenant_admin", "Administrador");
    const gestor = await usuarioComPapelGlobal("manager", "Gestor");
    const tokenDe = async (user: { id: string; email: string }, key: string) => http.token(user.id, fx.org.tenantId, user.email, [key]);
    const caminho = (id: string) => `/api/v1/yard-cash-sessions/cash-outs/${id}/finance-reverse`;

    // tenant_admin TEM financial_entries:reverse, mas não é perfil do Financeiro: 403 com motivo próprio, nada gravado.
    const adminReply = await http.post(caminho(paidAdmin.id), await tokenDe(orgAdmin, "tenant_admin"), { reason: "Tentativa do administrador" });
    assert.equal(adminReply.status, 403);
    assert.equal(adminReply.body.error.reason, "finance_profile_required");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidAdmin.entryId } }), 0);
    assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: paidAdmin.id } })).status, "paid");

    // manager (gestor) nem tem a chave: 403 do portão existente (permission_required), nada gravado.
    const gestorReply = await http.post(caminho(paidGestor.id), await tokenDe(gestor, "manager"), { reason: "Tentativa do gestor" });
    assert.equal(gestorReply.status, 403);
    assert.equal(gestorReply.body.error.reason, "permission_required");
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, reversal_of: paidGestor.entryId } }), 0);
    assert.equal((await admin.cashOutRequest.findUniqueOrThrow({ where: { id: paidGestor.id } })).status, "paid");

    // legacy_finance — o Financeiro do sistema antigo: autorizado; inverso com a SUA autoria, fora da gaveta.
    const legacyReply = await http.post(caminho(paidLegacy.id), await tokenDe(legacyUser, "legacy_finance"), { reason: "Correção do Financeiro antigo" });
    assert.equal(legacyReply.status, 200, JSON.stringify(legacyReply.body));
    assert.equal(legacyReply.body.data.status, "cancelled");
    const legacyCounter = await admin.financialEntry.findUniqueOrThrow({ where: { id: legacyReply.body.data.counterEntryId } });
    assert.equal(legacyCounter.created_by, legacyUser.id);
    assert.equal(legacyCounter.cash_session_id, null);
    assert.equal(legacyCounter.reversal_of, paidLegacy.entryId);

    // finance — perfil canônico: autorizado, mesmo desenho (autoria do financeiro autenticado, fora da gaveta).
    const finReply = await http.post(caminho(paidFin.id), await tokenDe(fx.financeUser, "finance"), { reason: "Correção do Financeiro" });
    assert.equal(finReply.status, 200, JSON.stringify(finReply.body));
    assert.equal(finReply.body.data.status, "cancelled");
    const finCounter = await admin.financialEntry.findUniqueOrThrow({ where: { id: finReply.body.data.counterEntryId } });
    assert.equal(finCounter.created_by, fx.financeUser.id);
    assert.equal(finCounter.cash_session_id, null);
    assert.equal(finCounter.reversal_of, paidFin.entryId);

    // O fechamento congelado ficou intacto e a gaveta fechada guarda só os 4 lançamentos originais.
    assert.deepEqual(await admin.financialCashSession.findUniqueOrThrow({ where: { id: fx.session.id } }), frozen);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: fx.org.tenantId, cash_session_id: fx.session.id } }), 4);
  } finally {
    http.server.close();
  }
});
