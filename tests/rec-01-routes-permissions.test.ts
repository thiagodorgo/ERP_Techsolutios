import { recipientForStart } from "./helpers/release-recipient-start.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { ROLE_PERMISSIONS, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { runImpoundPaymentExpiry } from "../src/modules/impound-payments/impound-payment.expiry.js";
import { createImpoundPaymentRouter } from "../src/modules/impound-payments/impound-payment.routes.js";
import {
  createMemoryImpoundPaymentService,
  getMemoryImpoundPaymentRepositoryForTests,
  resetImpoundPaymentRuntimeForTests,
} from "../src/modules/impound-payments/impound-payment.service.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { ImpoundPaymentError, PAYMENT_METHODS, type PaymentConnectionPort } from "../src/modules/impound-payments/impound-payment.types.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";

// B-PATIO-REC-01 F3 — rotas da cobrança on-line, a permissão `charging:online_payment` e a allowlist do DTO. Ambiente [SB].

const ONLINE_PAYMENT = "charging:online_payment" as Permission;
const SETTLE = "charging:settle" as Permission;
const CPF = "529.982.247-25";
const OPEN = { isEnabled: async () => true };

function headers(tenantId: string, role: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": role };
}

async function call(baseUrl: string, path: string, init: { method?: string; headers: Record<string, string>; body?: unknown }) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: init.headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function listen(app: express.Express): Promise<{ baseUrl: string; server: Server }> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const { baseUrl, server } = await listen(app);
  try {
    await callback(baseUrl);
  } finally {
    await close(server);
  }
}

async function withCustomApp(service: ReturnType<typeof createMemoryImpoundPaymentService>, callback: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createImpoundPaymentRouter(async () => service));
  const { baseUrl, server } = await listen(app);
  try {
    await callback(baseUrl);
  } finally {
    await close(server);
  }
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetImpoundPaymentRuntimeForTests();
}

// Processo em liberação STANDARD com R$ 150 de remoção devida.
async function processInRelease(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta de teste", kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo", financialAccountId: account.id,
  });
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    yardId: yard.id,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: new Date(Date.now() - 8 * 60 * 60 * 1000),
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId: tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: new Date(Date.now() - 8 * 60 * 60 * 1000), actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId: randomUUID(),
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId: process.id,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: "150.00",
    totalAmount: "150.00",
    currency: "BRL",
    occurredAt: new Date(),
  });
  await createMemoryReleaseService().start({ tenantId, userId: randomUUID() }, process.id, { ...recipientForStart, recipient_name: "R" });
  return process.id;
}

// K1 (emenda §12): a porta devolve o DONO da conexão; aqui, a própria organização que pediu.
const ownPort: PaymentConnectionPort = {
  resolve: async (tenantId) => ({ ok: true, account: { scope: "organization", connectionId: randomUUID(), ownerTenantId: tenantId }, provider: "asaas", methods: PAYMENT_METHODS }),
};

function deepKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) deepKeys(item, keys);
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      keys.add(key);
      deepKeys(inner, keys);
    }
  }
  return keys;
}

test("T-DOM-13 · operator não gera cobrança on-line: 403 permission_required", async () => {
  resetAll();
  await withApp(async (baseUrl) => {
    const tenantId = randomUUID();
    const response = await call(baseUrl, `/api/v1/impound-processes/${randomUUID()}/online-payment`, {
      method: "POST",
      headers: headers(tenantId, "operator"),
      body: { payerName: "Maria", payerDocument: CPF },
    });
    assert.equal(response.status, 403, JSON.stringify(response.body));
    assert.equal((response.body.error as { reason?: string })?.reason, "permission_required");
  });
});

test("T-04 · G-01 · POST reissue retoma a confirmação tardia e devolve a nova no replay", async (t) => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await processInRelease(tenantId);
  const connectionId = randomUUID();
  let confirmed = false;
  let providerCalls = 0;
  let cancelCalls = 0;
  let rejectReservation = false;
  let failAfterClaim = false;
  let failFinalWrite = false;
  let loseFinalResponse = false;
  let confirmLate!: () => void;
  const lateReply = new Promise<void>(resolve => { confirmLate = resolve; });
  let replyDelivered!: () => void;
  const providerFinished = new Promise<void>(resolve => { replyDelivered = resolve; });
  const repo = getMemoryImpoundPaymentRepositoryForTests();
  const lock = repo.withProcessLock;
  const withProcessLock = lock.bind(repo);
  repo.withProcessLock = async (tenant, process, work) => {
    const result = await withProcessLock(tenant, process, scope => {
      let validating = false;
      return work({
        ...scope,
        validateReissue: async validate => {
          validating = true;
          try {
            await scope.validateReissue!(validate);
          } finally {
            validating = false;
          }
        },
        checkReissueConstraints: async () => {
          if (rejectReservation || (failFinalWrite && !validating)) throw new ImpoundPaymentError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
        },
      });
    });
    if (failAfterClaim && result && typeof result === "object" && "port" in result) {
      throw new ImpoundPaymentError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
    }
    if (loseFinalResponse && result && typeof result === "object" && "value" in result) {
      throw new ImpoundPaymentError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
    }
    return result;
  };
  t.after(() => { repo.withProcessLock = lock; });
  const service = createMemoryImpoundPaymentService({
    gate: OPEN,
    connections: { resolve: async () => ({ ok: true, provider: "stripe", methods: PAYMENT_METHODS,
      account: { scope: "organization", connectionId, ownerTenantId: tenantId } }) },
    ledgerInputs: {
      resolve: async ({ yardId, serviceDueCents, at }) => ({
        ok: true,
        payout: { yardActive: true, rule: null, plan: calculatePayoutPlan({
          serviceDueCents: BigInt(serviceDueCents), gatewayFeeCents: 0n, invoiceRate: "20", municipalRate: "0",
          platformMarginRate: "0", yardActive: true, profileShares: [], rule: null,
        }) },
        value: {
          yardId, serviceDueCents, chargeBusinessAt: at, platformMarginPercentage: "0",
          yardAmountCents: serviceDueCents * 0.8, managerAmountCents: serviceDueCents * 0.2,
          yardRecipientRef: "yard:server", managerRecipientRef: "manager:server",
          tariff: { id: randomUUID(), provider: "stripe", currency: "BRL", paymentMethod: "pix",
            cardRegion: "not_applicable", installmentCount: 0, fixedFeeCents: 100,
            percentageRateMicros: 0, calculationRule: "gross_up_minimum_net_v1",
            effectiveFrom: new Date("2026-01-01"), createdAt: new Date("2026-01-01"), createdBy: null },
        },
      }),
    },
    resolveCancellation: async () => ({
      getCharge: async () => {
        providerCalls += 1;
        return { status: confirmed ? "cancelled" : "pending", paidCents: 0, raw: {} };
      },
      cancelCharge: async chargeId => {
        providerCalls += 1;
        cancelCalls += 1;
        await lateReply;
        confirmed = true;
        replyDelivered();
        return { chargeId, status: "cancelled" };
      },
    }),
  });
  await withCustomApp(service, async baseUrl => {
    const path = `/api/v1/impound-processes/${processId}/online-payment`;
    const auth = headers(tenantId, "manager");
    const body = { payerName: "Maria da Silva", payerDocument: CPF, methods: ["pix"] };
    const created = await call(baseUrl, path, { method: "POST", headers: auth, body });
    assert.equal(created.status, 202);
    const prior = { ...repo.allIntentsForTests()[0]!, externalChargeId: "pi_test" };
    repo.seedIntentForTests(prior);
    const send = () => call(baseUrl, path + "/reissue", { method: "POST", headers: auth,
      body: { ...body, methods: ["pix"], intentId: prior.id, clientActionId: "retry-route" } });
    assert.equal((await send()).status, 409);
    assert.deepEqual(repo.allIntentsForTests(), [prior]);

    const checkout = {
      ...prior, externalChargeId: "cs_test", payUrl: "https://checkout.example.invalid/fixture", pixCopyPaste: "old-pix",
    };
    repo.seedIntentForTests(checkout);
    const before = () => ({
      intents: structuredClone(repo.allIntentsForTests()), refs: repo.allRefsForTests(),
      outbox: [...repo.outboxForTests()], reservations: repo.payoutReservationsForTests(),
    });
    const readInstructions = async () => {
      const response = await call(baseUrl, path, { headers: auth });
      assert.equal(response.status, 200);
      const { intent } = response.body.data as { intent: { status: string; payUrl: string | null; pixCopyPaste: string | null } };
      return [intent.status, intent.payUrl, intent.pixCopyPaste];
    };
    assert.deepEqual(await readInstructions(), ["pending", checkout.payUrl, checkout.pixCopyPaste]);
    const original = before();
    rejectReservation = true;
    assert.equal((await send()).status, 500);
    assert.deepEqual(before(), original);
    assert.equal(providerCalls, 0, "a reserva inválida impede toda chamada ao provedor");

    rejectReservation = false;
    repo.seedIntentForTests({ ...checkout, paidCents: 100 });
    assert.equal((await send()).status, 409);
    assert.equal(providerCalls, 0, "pagamento confirmado localmente impede toda chamada");
    repo.seedIntentForTests(checkout);

    failAfterClaim = true;
    assert.equal((await send()).status, 500);
    failAfterClaim = false;
    assert.equal(cancelCalls, 0);
    const waiting = before();
    const [originalIntent] = original.intents;
    const [waitingIntent] = waiting.intents;
    assert.ok(originalIntent && waitingIntent);
    assert.ok(waitingIntent.updatedAt >= originalIntent.updatedAt);
    assert.deepEqual(waiting, {
      ...original,
      intents: [{
        ...originalIntent, status: "cancel_requested", cancelReason: "cancel",
        updatedBy: auth["x-user-id"], updatedAt: waitingIntent.updatedAt,
      }],
    });
    assert.deepEqual(await readInstructions(), ["cancel_requested", null, null]);
    const competingCharge = await call(baseUrl, path, { method: "POST", headers: auth, body });
    assert.equal(competingCharge.status, 409);
    assert.equal((competingCharge.body.error as { reason?: string }).reason, "payment_already_pending");
    assert.deepEqual(before(), waiting);

    try {
      assert.equal((await send()).status, 409);
      assert.equal(cancelCalls, 1);
      assert.equal(confirmed, false);
      assert.deepEqual(before(), waiting, "o timeout conserva apenas o pedido durável");
    } finally {
      confirmLate();
      await providerFinished;
    }
    assert.equal(confirmed, true);
    assert.equal(repo.allIntentsForTests()[0]?.status, "cancel_requested");

    failFinalWrite = true;
    assert.equal((await send()).status, 500);
    failFinalWrite = false;
    assert.deepEqual(before(), waiting, "a queda no tx final não troca reserva, ref ou fila");

    // A varredura também consegue concluir a baixa existente se a rota não voltar.
    await runImpoundPaymentExpiry({
      repo,
      resolvePort: async () => ({
        getCharge: async () => ({ status: "cancelled", paidCents: 0, raw: {} }),
        cancelCharge: async () => { throw new Error("Checkout já expirado"); },
      }),
    }, tenantId, new Date(waiting.intents[0]!.updatedAt.getTime() + 5 * 60_000));
    assert.equal(repo.allIntentsForTests()[0]?.status, "cancelled");
    assert.equal(repo.payoutReservationsForTests()[0]?.[1].cancellation?.reason, "reissue");
    assert.equal(repo.outboxForTests().length, 1);

    loseFinalResponse = true;
    assert.equal((await send()).status, 500);
    loseFinalResponse = false;
    const callsAtCommit = providerCalls;
    const [result, replay] = await Promise.all([send(), send()]);
    assert.equal(result.status, 202);
    assert.equal(replay.status, 202);
    assert.deepEqual(replay.body, result.body);
    const [oldIntent, newIntent] = repo.allIntentsForTests();
    assert.deepEqual([oldIntent?.status, newIntent?.status], ["cancelled", "pending"]);
    assert.deepEqual(repo.payoutReservationsForTests().map(([id, row]) => [id, row.cancellation?.reason]), [
      [oldIntent!.id, "reissue"], [newIntent!.id, undefined],
    ]);
    assert.deepEqual(repo.outboxForTests().map(line => line.intentId), [oldIntent!.id, newIntent!.id]);
    assert.equal(cancelCalls, 1, "a confirmação tardia não dispara outro POST de cancelamento");
    assert.equal(providerCalls, callsAtCommit, "o replay usa a intenção nova sem acessar o provedor");

  });
});

test("T-12 · o POST recusa dados que só o servidor pode decidir", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await processInRelease(tenantId);
  const service = createMemoryImpoundPaymentService({ connections: ownPort, gate: OPEN });
  const repo = getMemoryImpoundPaymentRepositoryForTests();
  await withCustomApp(service, async baseUrl => {
    for (const field of ["tenantId", "split", "percentage", "account", "destination", "ruleId", "providerFeeCents", "platformMarginCents"]) {
      const response = await call(baseUrl, `/api/v1/impound-processes/${processId}/online-payment`, {
        method: "POST", headers: headers(tenantId, "manager"),
        body: { payerName: "Maria", payerDocument: CPF, methods: ["pix"], [field]: 1 },
      });
      const blockedByPaymentBoundary = field === "split";
      assert.equal(response.status, blockedByPaymentBoundary ? 422 : 400, field);
      assert.equal((response.body.error as { reason?: string }).reason,
        blockedByPaymentBoundary ? "grouped_multimeans_historical_only" : "unknown_field", field);
    }
  });
  assert.deepEqual(repo.allIntentsForTests(), []);
  assert.deepEqual(repo.allRefsForTests(), []);
  assert.deepEqual(repo.outboxForTests(), []);
  assert.deepEqual(repo.payoutReservationsForTests(), []);
});

test("T-04 · reemissão exige a permissão da emissão antes de avaliar o corpo", async () => {
  resetAll();
  await withApp(async baseUrl => {
    const path = `/api/v1/impound-processes/${randomUUID()}/online-payment/reissue`;
    const response = await call(baseUrl, path, { method: "POST", headers: headers(randomUUID(), "operator"), body: {} });
    assert.equal(response.status, 403);
    assert.equal((response.body.error as { reason?: string }).reason, "permission_required");
  });
});

test("T-DOM-14 · charging:online_payment segue charging:settle na gestão e nos admins; quem só recebe no balcão não cobra on-line", () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    if (role === "legacy_unit_authority_manager") continue;
    // Caixa do balcão (D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA): recebem ali, sem a cobrança on-line.
    if (["operator", "finance", "legacy_finance"].includes(role)) {
      assert.equal(permissions.includes(SETTLE), true, `${role}: recebe no balcão`);
      assert.equal(permissions.includes(ONLINE_PAYMENT), false, `${role}: não cobra on-line`);
      continue;
    }
    assert.equal(permissions.includes(ONLINE_PAYMENT), permissions.includes(SETTLE), `${role}: online_payment ≠ settle`);
  }
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes(ONLINE_PAYMENT), true, role);
  }
  for (const role of ["operator", "finance", "auditor", "viewer", "support", "inventory", "field_technician", "field_dispatcher", "technician"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes(ONLINE_PAYMENT), false, role);
  }
  assert.equal(ROLE_PERMISSIONS.legacy_unit_authority_manager.includes(SETTLE), false);
  assert.equal(ROLE_PERMISSIONS.legacy_unit_authority_manager.includes(ONLINE_PAYMENT), false, "M03: autoridade não quita nem recebe cobrança on-line por arrasto");
});

test("T-DOM-15 · R-ISO: processo de outra organização → 404 nas leituras e na criação, sem revelar a cobrança", async () => {
  resetAll();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const processA = await processInRelease(tenantA);
  await createMemoryImpoundPaymentService({ connections: ownPort, gate: OPEN }).create(
    { tenantId: tenantA, userId: randomUUID(), roles: ["manager"], permissions: [] },
    processA,
    { payerName: "Maria", payerDocument: CPF },
  );
  await withApp(async (baseUrl) => {
    for (const suffix of ["online-payment", "online-payments"]) {
      const response = await call(baseUrl, `/api/v1/impound-processes/${processA}/${suffix}`, { headers: headers(tenantB, "manager") });
      assert.equal(response.status, 404, `${suffix}: ${JSON.stringify(response.body)}`);
      assert.doesNotMatch(JSON.stringify(response.body), /Maria|amountCents|intent/);
    }
    const own = await call(baseUrl, `/api/v1/impound-processes/${processA}/online-payments`, { headers: headers(tenantA, "manager") });
    assert.equal(own.status, 200);
    assert.equal((own.body.data as unknown[]).length, 1);
  });
  await withCustomApp(createMemoryImpoundPaymentService({ connections: ownPort, gate: OPEN }), async (baseUrl) => {
    const response = await call(baseUrl, `/api/v1/impound-processes/${processA}/online-payment`, {
      method: "POST",
      headers: headers(tenantB, "manager"),
      body: { payerName: "Maria", payerDocument: CPF },
    });
    assert.equal(response.status, 404, JSON.stringify(response.body));
  });
});

test("T-DOM-16 · allowlist do DTO: documento mascarado; nenhuma chave de organização, conexão, grupo ou id externo", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await processInRelease(tenantId);
  await withCustomApp(createMemoryImpoundPaymentService({ connections: ownPort, gate: OPEN }), async (baseUrl) => {
    const created = await call(baseUrl, `/api/v1/impound-processes/${processId}/online-payment`, {
      method: "POST",
      headers: headers(tenantId, "manager"),
      body: { payerName: "Maria da Silva", payerDocument: CPF },
    });
    assert.equal(created.status, 202, JSON.stringify(created.body));
    // Uma intenção de GRUPO (que o REC-04 vai criar) semeada no mesmo processo: o DTO também não pode vazar os ids do grupo.
    const seeded = getMemoryImpoundPaymentRepositoryForTests().allIntentsForTests()[0]!;
    getMemoryImpoundPaymentRepositoryForTests().seedIntentForTests({
      ...seeded,
      id: randomUUID(),
      status: "cancelled",
      cancelReason: "cancel",
      account: { scope: "group", groupId: randomUUID(), groupConnectionId: randomUUID() },
      createdAt: new Date(seeded.createdAt.getTime() - 1000),
    });
    const live = await call(baseUrl, `/api/v1/impound-processes/${processId}/online-payment`, { headers: headers(tenantId, "manager") });
    const list = await call(baseUrl, `/api/v1/impound-processes/${processId}/online-payments`, { headers: headers(tenantId, "manager") });
    for (const body of [created.body, live.body, list.body]) {
      const keys = deepKeys(body);
      for (const forbidden of [
        "tenantId",
        "tenant_id",
        "externalChargeId",
        "external_charge_id",
        "connectionId",
        "paymentConnectionId",
        "groupId",
        "paymentGroupId",
        "groupConnectionId",
        "paymentGroupConnectionId",
        "account",
        "provider",
        "split",
        "token",
      ]) {
        assert.equal(keys.has(forbidden), false, `chave proibida no DTO: ${forbidden}`);
      }
      assert.doesNotMatch(JSON.stringify(body), /52998224725|529\.982\.247/);
    }
    const intent = (created.body.intent ?? {}) as Record<string, unknown>;
    assert.equal(intent.payerDocument, "***.***.***-25");
    assert.equal(intent.accountScope, "organization");
    assert.deepEqual((list.body.data as Array<{ accountScope: string }>).map((item) => item.accountScope), ["group", "organization"]);
    assert.equal(intent.amountLabel, "R$ 150,00");
    assert.equal(intent.status, "pending");
  });
});

test("T-DOM-17 · no app real, o portão PADRÃO do canal recusa: 422 channel_disabled", async () => {
  resetAll();
  await withApp(async (baseUrl) => {
    const tenantId = randomUUID();
    const response = await call(baseUrl, `/api/v1/impound-processes/${randomUUID()}/online-payment`, {
      method: "POST",
      headers: headers(tenantId, "manager"),
      body: { payerName: "Maria", payerDocument: CPF },
    });
    assert.equal((response.body.error as { reason?: string })?.reason, "channel_disabled", `expected 422 channel_disabled, got ${response.status}`);
    assert.equal(response.status, 422);

    // K3 (emenda §12, declarado): o express.json() global do app lê o corpo ANTES do roteador. JSON malformado → 400 do leitor,
    // sem eco do conteúdo e sem nada do processo. A garantia "com o canal desligado a resposta não depende do pedido" vale para
    // corpo JSON VÁLIDO (acima). Pendência P-PATIO-BODY-PARSER-ANTES-DO-PORTAO, da trilha de plataforma.
    const malformed = await fetch(`${baseUrl}/api/v1/impound-processes/${randomUUID()}/online-payment`, {
      method: "POST",
      headers: headers(tenantId, "manager"),
      body: "{",
    });
    const text = await malformed.text();
    assert.equal(malformed.status, 400, text);
    assert.doesNotMatch(text, /channel_disabled|impound|online/i);
  });
});

test("T-DOM-18 · com o canal ligado e a porta de conexão PADRÃO: 422 payment_mode_unset (sem modo, só baixa manual)", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await processInRelease(tenantId);
  await withCustomApp(createMemoryImpoundPaymentService({ gate: OPEN }), async (baseUrl) => {
    const response = await call(baseUrl, `/api/v1/impound-processes/${processId}/online-payment`, {
      method: "POST",
      headers: headers(tenantId, "manager"),
      body: { payerName: "Maria", payerDocument: CPF },
    });
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal((response.body.error as { reason?: string })?.reason, "payment_mode_unset");
  });
});
