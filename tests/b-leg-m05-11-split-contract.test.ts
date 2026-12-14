// B-LEG-M05-11 · F1 — testes de CONTRATO da porta irmã de split contra um fake (plano §5/§8, EMENDA R2.3/R2.4).
// T-11-01..07, B1..B4, I1..I3. Exercitam o PRODUTO F1: os validadores/pré-condições/redação de
// `split-payment-provider.port.ts` e os erros fail-closed de `payment-errors.ts`. O fake (`startFakeServer`,
// 127.0.0.1:0) é a fronteira de rede: "antes da rede" é provado por `server.recorded.length` não crescer.
//
// O adaptador real (F2) e a baixa de banco (03) estão FORA desta fatia. A implementação de referência abaixo
// (`createReferenceSplitProvider`) é um DOUBLE de teste que honra o contrato e roda os validadores de produção —
// não é o adaptador Asaas nem modifica o fake compartilhado. Qualquer implementação (o adaptador F2 depois) tem de
// passar este mesmo contrato.

import assert from "node:assert/strict";
import test from "node:test";

import {
  RecipientNotEligibleError,
  SplitAmountMismatchError,
  SplitCrossTenantError,
  SplitDestinationInvalidError,
} from "../src/modules/subscription-billing/providers/payment/payment-errors.js";
import {
  assertDestinationsOwnedByTenant,
  assertSameTenant,
  assertValidSplitChargeInput,
  resolvePaidCents,
  shouldDistributeSplit,
  toPublicSplitView,
  toSplitAuditMetadata,
  type CreateSplitChargeInput,
  type RecoveryPart,
  type SplitChargeResult,
  type SplitPart,
  type SplitPaymentProviderPort,
} from "../src/modules/subscription-billing/providers/payment/split-payment-provider.port.js";
import { startFakeServer, type FakeServer } from "./helpers/fake-providers/shared.js";

const TENANT = "11111111-1111-1111-1111-111111111111";
const OTHER_TENANT = "22222222-2222-2222-2222-222222222222";
const YARD_REF = "acct_yard_opaque";
const MANAGER_REF = "acct_manager_opaque";
const FOREIGN_REF = "acct_from_other_org";
const INACTIVE_REF = "acct_manager_inactive";
// Conta de split da própria PLATAFORMA (não pertence ao tenant): E-1 isenta PLATFORM_MARGIN de assertDestinationsOwnedByTenant.
const PLATFORM_MARGIN_REF = "acct_platform_margin";

// ─── Fake provider: rede do provedor. Só responde com uma referência por requisição; grava tudo em `recorded`. ─────
async function startSplitFake(): Promise<FakeServer> {
  let seq = 0;
  return startFakeServer((req, res) => {
    seq += 1;
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ref: `${(req.url ?? "/").replace(/[^a-z]/gi, "")}_${seq}` }));
  });
}

async function providerRef(server: FakeServer, path: string): Promise<string> {
  const response = await fetch(`${server.baseUrl}${path}`, { method: "POST", body: "{}" });
  const payload = (await response.json()) as { ref: string };
  return payload.ref;
}

// Implementação de referência do contrato. Roda os validadores DE PRODUÇÃO antes de tocar o fake.
function createReferenceSplitProvider(
  server: FakeServer,
  config: {
    tenantId: string;
    ownedRefs: ReadonlySet<string>;
    eligibleRefs: ReadonlySet<string>;
    unreleasedHoldCents?: number;
  },
): SplitPaymentProviderPort & {
  confirmRecipient(chargeId: string, recipientRef: string): void;
} {
  const charges = new Map<string, { result: SplitChargeResult; credited: Set<string> }>();
  const chargeByKey = new Map<string, string>();
  const refundByKey = new Map<string, readonly RecoveryPart[]>();
  let chargeSeq = 0;

  function currentParts(chargeId: string): readonly SplitPart[] {
    const entry = charges.get(chargeId);
    if (!entry) return [];
    return entry.result.parts.map((part) =>
      entry.credited.has(part.recipientRef)
        ? { ...part, status: "CREDITED" as const, creditedCents: part.amountCents }
        : part,
    );
  }

  return {
    async createSplitCharge(input: CreateSplitChargeInput): Promise<SplitChargeResult> {
      // ANTES da rede: coerência do pedido e propriedade dos destinos pela organização autenticada.
      assertValidSplitChargeInput(input);
      // E-1: a conta de margem é da plataforma, não do tenant; assertDestinationsOwnedByTenant isenta PLATFORM_MARGIN.
      assertDestinationsOwnedByTenant(input.destinations, config.ownedRefs);
      const existingId = chargeByKey.get(input.idempotencyKey);
      if (existingId) {
        const entry = charges.get(existingId)!;
        return { ...entry.result, parts: currentParts(existingId) };
      }
      const chargeId = await providerRef(server, "/split");
      chargeSeq += 1;
      // EM-PR894-A1A2: a margem já é um destino PLATFORM_MARGIN de ENTRADA (nunca reconstruída de uma tarifa). A
      // `providerFeeCents` é a tarifa REAL do provedor (o corte dele), não vira parte de recebedor.
      const parts: SplitPart[] = input.destinations.map((destination, index) => ({
        role: destination.role,
        recipientRef: destination.recipientRef,
        allocationRef: `alloc_${chargeSeq}_${index}`,
        amountCents: destination.amountCents, // TRANSPORTE: o centavo vem pronto, nunca recalculado.
        status: "PENDING",
      }));
      const result: SplitChargeResult = { chargeId, status: "paid", parts };
      charges.set(chargeId, { result, credited: new Set() });
      chargeByKey.set(input.idempotencyKey, chargeId);
      return result;
    },

    async getSplitStatus(chargeId: string): Promise<SplitChargeResult> {
      const entry = charges.get(chargeId);
      if (!entry) throw new Error("unknown charge");
      // `paid` global NUNCA converte em CREDITED: só o crédito confirmado por recebedor credita.
      return { ...entry.result, parts: currentParts(chargeId) };
    },

    async transferBetweenRecipients(input) {
      // ANTES da rede: conta destino tem de ser da organização e apta.
      if (!config.ownedRefs.has(input.toRecipientRef) || !config.ownedRefs.has(input.fromRecipientRef)) {
        throw new SplitCrossTenantError();
      }
      if (!config.eligibleRefs.has(input.toRecipientRef)) throw new RecipientNotEligibleError();
      const transferRef = await providerRef(server, "/transfer");
      return { transferRef, status: "PENDING" };
    },

    async getTransferStatus(transferRef) {
      return { transferRef, status: "CONFIRMED", confirmedCents: 0 };
    },

    async refundSplit(input) {
      const existing = refundByKey.get(input.idempotencyKey);
      if (existing) return existing; // reenvio idempotente: um único efeito, referência estável.
      const entry = charges.get(input.chargeId);
      if (!entry) throw new SplitCrossTenantError();
      const total = entry.result.parts.reduce((acc, part) => acc + part.amountCents, 0);
      const unreleasedHold = config.unreleasedHoldCents ?? 0;
      const recoveries: RecoveryPart[] = [];
      for (const part of entry.result.parts) {
        const recoveryRef = await providerRef(server, "/refund");
        // Proporcional por recebedor; recuperação amarrada à conta DAQUELE recebedor (referência opaca).
        const recoveredCents = Math.round((part.amountCents / total) * input.refundCents);
        const holdReductionCents =
          part.role === "YARD" ? Math.min(unreleasedHold, recoveredCents) : 0;
        recoveries.push({
          role: part.role,
          recipientRef: part.recipientRef,
          amountCents: part.amountCents,
          status: "RECOVERED",
          recoveredCents,
          recoveryRef,
          holdReductionCents,
        });
      }
      refundByKey.set(input.idempotencyKey, recoveries);
      return recoveries;
    },

    async getRefundStatus(_chargeId, idempotencyKey) {
      return refundByKey.get(idempotencyKey) ?? [];
    },

    async verifyWebhook() {
      return { ok: true };
    },

    describeSplitCapabilities() {
      return {
        provider: "reference",
        split: true,
        perRecipientConfirmation: true,
        transferBetweenRecipients: true,
        proportionalRefund: true,
        pendingHomologation: [],
      };
    },

    confirmRecipient(chargeId, recipientRef) {
      charges.get(chargeId)?.credited.add(recipientRef);
    },
  };
}

function baseConfig() {
  return {
    tenantId: TENANT,
    ownedRefs: new Set([YARD_REF, MANAGER_REF, INACTIVE_REF]),
    eligibleRefs: new Set([YARD_REF, MANAGER_REF]),
  };
}

function splitInput(overrides: Partial<CreateSplitChargeInput> = {}): CreateSplitChargeInput {
  return {
    customerId: "cus_0001",
    amountCents: 10000,
    dueDate: "2026-12-20",
    externalReference: "22222222-3333-4444-5555-666666666666",
    method: "pix",
    idempotencyKey: "intent-1:create",
    tenantId: TENANT,
    intentId: "intent-1",
    destinations: [
      { role: "YARD", recipientRef: YARD_REF, amountCents: 7000 },
      { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3000 },
    ],
    providerFeeCents: 0,
    ...overrides,
  };
}

// ─── T-11-01 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-01 · parcial sem distribuicao e quitacao que cria o split uma unica vez", async () => {
  const server = await startSplitFake();
  try {
    // Parcial não distribui; só a quitação (status paid) com paidCents conhecido e igual ao esperado cria o split.
    assert.equal(shouldDistributeSplit("partially_paid", 5000, 10000), false);
    assert.equal(shouldDistributeSplit("pending", undefined, 10000), false);
    assert.equal(shouldDistributeSplit("paid", 10000, 10000), true);

    const provider = createReferenceSplitProvider(server, baseConfig());
    const first = await provider.createSplitCharge(splitInput());
    const splitPosts1 = server.recorded.filter((r) => r.path === "/split").length;
    // Reenvio com a MESMA idempotencyKey: um único split, sem segunda chamada ao provedor.
    const second = await provider.createSplitCharge(splitInput());
    const splitPosts2 = server.recorded.filter((r) => r.path === "/split").length;
    assert.equal(splitPosts1, 1, "quitacao cria o split uma unica vez");
    assert.equal(splitPosts2, 1, "reenvio nao cria segundo split");
    assert.equal(first.chargeId, second.chargeId);
  } finally {
    await server.close();
  }
});

// ─── T-11-02 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-02 · credito individual por recebedor e parte do patio nao liquidada sem credito", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    const created = await provider.createSplitCharge(splitInput());
    // paid GLOBAL não implica CREDITED: todas as partes nascem PENDING.
    assert.equal(created.status, "paid");
    for (const part of created.parts) assert.equal(part.status, "PENDING");

    provider.confirmRecipient(created.chargeId, YARD_REF);
    const after = await provider.getSplitStatus(created.chargeId);
    const yard = after.parts.find((p) => p.recipientRef === YARD_REF)!;
    const manager = after.parts.find((p) => p.recipientRef === MANAGER_REF)!;
    assert.equal(yard.status, "CREDITED");
    assert.equal(yard.creditedCents, 7000);
    assert.equal(manager.status, "PENDING", "parte sem credito confirmado nao liquida");
  } finally {
    await server.close();
  }
});

// ─── T-11-03 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-03 · acerto recusado antes da rede para conta nao apta", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, {
      ...baseConfig(),
      ownedRefs: new Set([YARD_REF, MANAGER_REF, INACTIVE_REF]),
      eligibleRefs: new Set([YARD_REF]), // MANAGER_REF não está apto
    });
    const before = server.recorded.length;
    await assert.rejects(
      () =>
        provider.transferBetweenRecipients({
          tenantId: TENANT,
          fromRecipientRef: YARD_REF,
          toRecipientRef: MANAGER_REF,
          amountCents: 1000,
          idempotencyKey: "intent-1:transfer",
        }),
      RecipientNotEligibleError,
    );
    assert.equal(server.recorded.length, before, "nenhuma chamada ao provedor antes da aptidao");
  } finally {
    await server.close();
  }
});

// ─── T-11-04 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-04 · estorno proporcional por recebedor com referencia da conta do patio", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    const created = await provider.createSplitCharge(splitInput());
    const recoveries = await provider.refundSplit({
      tenantId: TENANT,
      chargeId: created.chargeId,
      refundCents: 10000,
      idempotencyKey: "intent-1:refund",
    });
    const yard = recoveries.find((r) => r.recipientRef === YARD_REF)!;
    const manager = recoveries.find((r) => r.recipientRef === MANAGER_REF)!;
    assert.equal(yard.recoveredCents, 7000, "proporcional ao destino do patio");
    assert.equal(manager.recoveredCents, 3000);
    // Referência da recuperação amarrada à conta do recebedor, não ao tenant nem a id interno.
    assert.ok(yard.recoveryRef && yard.recoveryRef !== TENANT);
    assert.notEqual(yard.recoveryRef, manager.recoveryRef);
    for (const r of recoveries) assert.equal(r.status, "RECOVERED");
  } finally {
    await server.close();
  }
});

// ─── T-11-05 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-05 · hold nao liberado reduz ou cancela no mesmo evento do estorno", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, { ...baseConfig(), unreleasedHoldCents: 2000 });
    const created = await provider.createSplitCharge(splitInput());
    const recoveries = await provider.refundSplit({
      tenantId: TENANT,
      chargeId: created.chargeId,
      refundCents: 10000,
      idempotencyKey: "intent-1:refund",
    });
    const yard = recoveries.find((r) => r.recipientRef === YARD_REF)!;
    // A redução do hold viaja como DADO do mesmo evento (o 03 liga ao model), não como chamada autônoma.
    assert.equal(yard.holdReductionCents, 2000);
    assert.ok(yard.holdReductionCents <= (yard.recoveredCents ?? 0));
  } finally {
    await server.close();
  }
});

// ─── T-11-06 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-06 · margem em destino proprio: 2,5 por cento de 100 vira 102,50 e patio e gestora intactos", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    // Pagador paga R$102,50; pátio + gestora seguem R$100,00; margem da plataforma é R$2,50 em destino PLATFORM_MARGIN
    // próprio (EM-PR894-A1A2 §2: a margem NÃO viaja mais na tarifa — é destino de entrada com conta da plataforma).
    const withMargin = await provider.createSplitCharge(
      splitInput({
        amountCents: 10250,
        providerFeeCents: 0,
        idempotencyKey: "intent-m:create",
        destinations: [
          { role: "YARD", recipientRef: YARD_REF, amountCents: 7000 },
          { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3000 },
          { role: "PLATFORM_MARGIN", recipientRef: PLATFORM_MARGIN_REF, amountCents: 250 },
        ],
      }),
    );
    const margin = withMargin.parts.find((p) => p.role === "PLATFORM_MARGIN")!;
    const yard = withMargin.parts.find((p) => p.role === "YARD")!;
    const manager = withMargin.parts.find((p) => p.role === "MANAGER")!;
    assert.equal(margin.amountCents, 250, "PLATFORM_MARGIN em destino proprio");
    assert.equal(yard.amountCents, 7000, "patio intacto");
    assert.equal(manager.amountCents, 3000, "gestora intacta");

    // vazio/zero = sem fatia: sem destino PLATFORM_MARGIN, não há parte de margem (margem executável ZERO até o dono — §4).
    const noMargin = await provider.createSplitCharge(splitInput({ idempotencyKey: "intent-n:create" }));
    assert.equal(noMargin.parts.some((p) => p.role === "PLATFORM_MARGIN"), false);
  } finally {
    await server.close();
  }
});

// ─── T-11-07 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-07 · reenvio idempotente de estorno: um evento, um valor, referencia estavel", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    const created = await provider.createSplitCharge(splitInput());
    const refundsBefore = () => server.recorded.filter((r) => r.path === "/refund").length;
    const first = await provider.refundSplit({ tenantId: TENANT, chargeId: created.chargeId, refundCents: 10000, idempotencyKey: "intent-1:refund" });
    const n1 = refundsBefore();
    const second = await provider.refundSplit({ tenantId: TENANT, chargeId: created.chargeId, refundCents: 10000, idempotencyKey: "intent-1:refund" });
    const n2 = refundsBefore();
    assert.equal(n2, n1, "reenvio nao gera segundo efeito de rede");
    assert.deepEqual(second, first, "mesmo valor e referencia estavel");
  } finally {
    await server.close();
  }
});

// ─── T-11-B1 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-B1 · parcial sem paidCents nao divide e registra o estado", () => {
  // paidCents ausente é DESCONHECIDO, nunca 0 nem o bruto.
  assert.equal(resolvePaidCents(undefined), undefined);
  assert.equal(resolvePaidCents(-1), undefined);
  assert.equal(resolvePaidCents(500), 500);
  // Um parcial nunca distribui, mesmo sem paidCents.
  assert.equal(shouldDistributeSplit("partially_paid", undefined, 10000), false);
});

// ─── T-11-B2 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-B2 · tarifa maior que o bruto recusa o split e nenhum destino fica negativo", () => {
  // providerFeeCents acima do que fecha a soma: Σ destinos (10000) + tarifa (1) ≠ bruto (10000) → recusa.
  assert.throws(() => assertValidSplitChargeInput(splitInput({ amountCents: 10000, providerFeeCents: 1, destinations: [{ role: "YARD", recipientRef: YARD_REF, amountCents: 7000 }, { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3000 }] })), SplitAmountMismatchError);
  // Destino negativo → recusa, sem destino negativo transportado.
  assert.throws(() => assertValidSplitChargeInput(splitInput({ destinations: [{ role: "YARD", recipientRef: YARD_REF, amountCents: -1 }, { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 10001 }] })), SplitDestinationInvalidError);
});

// ─── T-11-B3 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-B3 · zero por cento em conta ativa e diferente de sem regra no shape do contrato", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    // 0% ACTIVE: split válido com destinos, sem parte de margem.
    const zeroPct = await provider.createSplitCharge(splitInput({ providerFeeCents: 0, idempotencyKey: "intent-z:create" }));
    assert.equal(zeroPct.parts.some((p) => p.role === "PLATFORM_MARGIN"), false);
    assert.equal(zeroPct.parts.length, 2);
    // "sem regra": nenhum destino → recusado (shape distinto, não colapsa com 0%).
    assert.throws(() => assertValidSplitChargeInput(splitInput({ destinations: [], amountCents: 10000, providerFeeCents: 10000 })), SplitDestinationInvalidError);
  } finally {
    await server.close();
  }
});

// ─── T-11-B4 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-B4 · centavo half-up transportado sem recalculo e a soma das partes mais a tarifa fecha o valor", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    // Centavos que vêm prontos do 01/02 (half-up já aplicado): transporte identico, sem re-arredondar.
    const input = splitInput({ amountCents: 10001, providerFeeCents: 1, idempotencyKey: "intent-h:create", destinations: [{ role: "YARD", recipientRef: YARD_REF, amountCents: 6667 }, { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3333 }] });
    assertValidSplitChargeInput(input); // Σ destinos (10000) + tarifa do provedor (1) === amount (10001)
    const result = await provider.createSplitCharge(input);
    const yard = result.parts.find((p) => p.role === "YARD")!;
    const manager = result.parts.find((p) => p.role === "MANAGER")!;
    assert.equal(yard.amountCents, 6667, "transportado sem recalculo");
    assert.equal(manager.amountCents, 3333);
    // A tarifa real do provedor é o corte DELE, não vira parte de recebedor: Σ partes + providerFeeCents === bruto.
    assert.equal(result.parts.some((p) => p.role === "PLATFORM_MARGIN"), false, "tarifa do provedor nunca vira margem");
    assert.equal(yard.amountCents + manager.amountCents + input.providerFeeCents, input.amountCents);
  } finally {
    await server.close();
  }
});

// ─── T-11-I1 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-I1 · resposta publica e auditoria sem payment_account_ref e sem tenant_id", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    const result = await provider.createSplitCharge(
      splitInput({
        amountCents: 10250,
        providerFeeCents: 0,
        destinations: [
          { role: "YARD", recipientRef: YARD_REF, amountCents: 7000 },
          { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3000 },
          { role: "PLATFORM_MARGIN", recipientRef: PLATFORM_MARGIN_REF, amountCents: 250 },
        ],
      }),
    );
    const publicJson = JSON.stringify(toPublicSplitView(result));
    const auditJson = JSON.stringify(toSplitAuditMetadata(result));
    for (const probe of [YARD_REF, MANAGER_REF, TENANT, PLATFORM_MARGIN_REF]) {
      assert.equal(publicJson.includes(probe), false, `vista publica nao vaza ${probe}`);
      assert.equal(auditJson.includes(probe), false, `auditoria nao vaza ${probe}`);
    }
    // A vista pública mantém o útil: papel, valor e estado por parte.
    assert.ok(publicJson.includes("PLATFORM_MARGIN"));
    assert.ok(publicJson.includes("7000"));
  } finally {
    await server.close();
  }
});

// ─── T-11-I2 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-I2 · destino de outra organizacao recusado antes da rede", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    const before = server.recorded.length;
    await assert.rejects(
      () =>
        provider.createSplitCharge(
          splitInput({
            idempotencyKey: "intent-x:create",
            destinations: [
              { role: "YARD", recipientRef: FOREIGN_REF, amountCents: 7000 },
              { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3000 },
            ],
          }),
        ),
      SplitCrossTenantError,
    );
    assert.equal(server.recorded.length, before, "nenhuma chamada ao provedor para destino de outra organizacao");
  } finally {
    await server.close();
  }
});

// ─── T-11-I3 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-I3 · evento de outro tenant falha fechado e nao da baixa", () => {
  // Guarda que o webhook/reconsulta (F4) usa: tenant do recurso tem de ser o do ator autenticado.
  assert.doesNotThrow(() => assertSameTenant(TENANT, TENANT));
  assert.throws(() => assertSameTenant(TENANT, OTHER_TENANT), SplitCrossTenantError);
  assert.throws(() => assertSameTenant(TENANT, undefined), SplitCrossTenantError);
});

// ─── EM-PR894-A1A2 — conserto de A1/A2 (dinheiro de terceiros). T-11-20..23. ──────────────────────────────────────

// ─── T-11-20 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-20 · contrato separa tarifa do provedor de margem da plataforma em campos distintos", () => {
  // A1 CONSERTADO: a TARIFA real do provedor viaja em `providerFeeCents` (campo próprio, validado como inteiro ≥ 0) e a
  // MARGEM da plataforma é um destino PLATFORM_MARGIN próprio. Os dois carregadores coexistem sem se confundir.
  const input = splitInput({
    amountCents: 10100,
    providerFeeCents: 100, // tarifa real do provedor (R$1,00) — o corte dele
    destinations: [
      { role: "YARD", recipientRef: YARD_REF, amountCents: 7000 },
      { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 2500 },
      { role: "PLATFORM_MARGIN", recipientRef: PLATFORM_MARGIN_REF, amountCents: 500 }, // margem (R$5,00)
    ],
  });
  // Σ destinos (7000+2500+500 = 10000) + tarifa (100) === bruto (10100): os dois campos entram, cada um uma vez.
  assert.doesNotThrow(() => assertValidSplitChargeInput(input));
  // `providerFeeCents` é validado como campo próprio: tarifa negativa → SplitDestinationInvalidError (não some na margem).
  assert.throws(
    () => assertValidSplitChargeInput(splitInput({ ...input, providerFeeCents: -1 })),
    SplitDestinationInvalidError,
  );
});

// ─── T-11-21 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-21 · invariante de soma: amountCents fecha com terceiros mais margem mais tarifa do provedor", () => {
  const owned = new Set([YARD_REF, MANAGER_REF]);
  const ok = splitInput({
    amountCents: 10100,
    providerFeeCents: 100,
    destinations: [
      { role: "YARD", recipientRef: YARD_REF, amountCents: 7000 },
      { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 2500 },
      { role: "PLATFORM_MARGIN", recipientRef: PLATFORM_MARGIN_REF, amountCents: 500 },
    ],
  });
  assert.doesNotThrow(() => assertValidSplitChargeInput(ok));
  // E-1: a conta de margem é da plataforma; assertDestinationsOwnedByTenant isenta PLATFORM_MARGIN mesmo não sendo do tenant.
  assert.doesNotThrow(() => assertDestinationsOwnedByTenant(ok.destinations, owned));
  // A tarifa do provedor conta no invariante: se ela for ignorada, a soma não fecha. Aqui o bruto que NÃO inclui a tarifa é recusado.
  assert.throws(
    () => assertValidSplitChargeInput({ ...ok, amountCents: 10000 }),
    SplitAmountMismatchError,
  );
});

// ─── T-11-22 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-22 · distribuicao exige paidCents conhecido e igual ao esperado e recusa ausente nulo ou divergente", () => {
  // A2 CONSERTADO: a guarda acopla a quitação ao VALOR pago. Fail-closed por construção.
  const X = 10000;
  assert.equal(shouldDistributeSplit("paid", X, X), true, "quitacao exata distribui");
  assert.equal(shouldDistributeSplit("paid", undefined, X), false, "paidCents ausente nao distribui");
  assert.equal(shouldDistributeSplit("paid", null as unknown as number, X), false, "paidCents nulo nao distribui");
  assert.equal(shouldDistributeSplit("paid", X - 1, X), false, "parcial (X-1) nao distribui");
  assert.equal(shouldDistributeSplit("paid", X + 1, X), false, "sobra (X+1) nao auto-distribui — E-2");
  assert.equal(shouldDistributeSplit("paid", -1, X), false, "paidCents negativo nao distribui");
  assert.equal(shouldDistributeSplit("partially_paid", X, X), false, "status != paid nunca distribui");
});

// ─── T-11-23 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-11-23 · margem zero mantem patio e gestora intactos e o invariante fecha", async () => {
  const server = await startSplitFake();
  try {
    const provider = createReferenceSplitProvider(server, baseConfig());
    // §4: margem executável ZERO até o dono decidir a base. PLATFORM_MARGIN com amountCents=0 é permitido; terceiros intactos.
    const input = splitInput({
      amountCents: 10000,
      providerFeeCents: 0,
      idempotencyKey: "intent-mz:create",
      destinations: [
        { role: "YARD", recipientRef: YARD_REF, amountCents: 7000 },
        { role: "MANAGER", recipientRef: MANAGER_REF, amountCents: 3000 },
        { role: "PLATFORM_MARGIN", recipientRef: PLATFORM_MARGIN_REF, amountCents: 0 },
      ],
    });
    assert.doesNotThrow(() => assertValidSplitChargeInput(input)); // 7000+3000+0 + 0 === 10000
    const result = await provider.createSplitCharge(input);
    const yard = result.parts.find((p) => p.role === "YARD")!;
    const manager = result.parts.find((p) => p.role === "MANAGER")!;
    const margin = result.parts.find((p) => p.role === "PLATFORM_MARGIN")!;
    assert.equal(yard.amountCents, 7000, "patio intacto com margem zero");
    assert.equal(manager.amountCents, 3000, "gestora intacta com margem zero");
    assert.equal(margin.amountCents, 0, "margem zero permitida");
  } finally {
    await server.close();
  }
});
