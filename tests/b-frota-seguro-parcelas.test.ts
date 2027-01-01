// B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — agenda de parcelas do seguro da frota.
// Regras do dono: a pessoa informa a 1ª data e a quantidade; o sistema SUGERE datas e valores (resíduo de
// centavos nas primeiras parcelas — splitInsurancePremiumCentavos; dia 29/30/31 cai no último dia do mês
// curto); ela CORRIGE antes de gravar (grade informada, soma exata ao centavo); UMA conta a pagar por
// parcela, UMA VEZ SÓ; parcela paga não muda; cancelar o seguro cancela só as não pagas; mês fechado
// recusa sem gravar nada. Molde do fixture: tests/b-frota-interligada-f4.test.ts (sem banco).
// A prova com banco (corrida de dois pedidos, índice por parcela, drill da migração) é -db e roda no GitHub.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";

import { deriveCompetencia } from "../src/config/business-time.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

async function fixture(t: { after(callback: () => Promise<void>): void }, modules: string[] = ["vehicles", "finance"]) {
  const { createApp } = await import("../src/app.js");
  const { coreSaasService } = await import("../src/modules/core-saas/core-saas-singleton.js");
  const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
  const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const { getMemoryFinancialTitleRepositoryForTests, getMemoryFinancialPeriodCloseRepositoryForTests } =
    await import("../src/modules/financial-titles/financial-title.service.js");
  const { getMemoryInsurancePolicyRepositoryForTests } = await import("../src/modules/insurance-policies/insurance-policy.service.js");
  const tenant = coreSaasService.createTenant({ name: randomUUID(), modules });
  const user = coreSaasService.createUser({
    tenantId: tenant.id, name: "Administração", email: `${randomUUID()}@example.invalid`, roles: ["tenant_admin"],
  });
  const field = coreSaasService.createUser({
    tenantId: tenant.id, name: "Condutor", email: `${randomUUID()}@example.invalid`, roles: ["field_technician"],
  });
  const vehicle = await getMemoryVehicleRepositoryForTests().create({
    tenantId: tenant.id, plate: "TST4F41", model: "Viatura de teste", status: "active", isActive: true,
  });
  const server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
  const policies = getMemoryInsurancePolicyRepositoryForTests();
  const titles = getMemoryFinancialTitleRepositoryForTests();

  async function policy(valor = 1000, overrides: Record<string, unknown> = {}) {
    return policies.create({
      tenantId: tenant.id, vehicleId: vehicle.id, seguradora: "Seguradora de teste",
      numeroApolice: `AP-${randomUUID().slice(0, 6)}`,
      vigenciaInicio: new Date("2027-01-05T12:00:00Z"), vigenciaFim: new Date("2028-01-05T12:00:00Z"),
      valor, cobertura: "Colisão", status: "vigente", isActive: true, ...overrides,
    } as Parameters<typeof policies.create>[0]);
  }

  return {
    tenant, user, field, vehicle, policies, titles, policy, server,
    periods: getMemoryFinancialPeriodCloseRepositoryForTests(),
    async request(path: string, method = "GET", body?: object, as?: { tenantId?: string; userId: string; role: string }) {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`, {
        method,
        headers: {
          "content-type": "application/json", "x-tenant-id": as?.tenantId ?? tenant.id,
          "x-user-id": as.userId, "x-role": as.role,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() as Record<string, never> };
    },
    /** Títulos da apólice (inclusive retirados), por parcela. */
    async all(policyId: string) {
      const page = await titles.list({
        tenantId: tenant.id, sourceTypes: ["insurance_policy"], sourceId: policyId,
        direction: "payable", includeDeleted: true, limit: 100, offset: 0,
      });
      return [...page.items].sort((a, b) => (a.sourceInstallment ?? 0) - (b.sourceInstallment ?? 0));
    },
    async active(policyId: string) {
      return (await this.all(policyId)).filter((title) => title.deletedAt == null);
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const asAdmin = (f: Fixture) => ({ userId: f.user.id, role: "tenant_admin" });
const schedulePath = (id: string) => `/insurance-policies/${id}/payable/installments`;

// T-F4-SEGURO · CA-F4-SEGURO — 1.000,00 em três: o servidor sugere datas (fim de mês curto) e valores
// (resíduo nas primeiras), soma exata em centavos, um título por parcela identificado no índice de origem.
test("T-F4-SEGURO-1 — sugestão e lançamento: R$ 1.000,00 em 3 parcelas somam o prêmio ao centavo", async (t) => {
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  const path = schedulePath(apolice.id);

  const preview = await f.request(`${path}/preview?first_due_date=2027-01-31&installment_count=3`, "GET", undefined, asAdmin(f));
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.data, {
    totalAmount: 1000,
    installments: [
      { number: 1, label: "01/03", dueDate: "2027-01-31T00:00:00.000Z", amount: 333.34 },
      { number: 2, label: "02/03", dueDate: "2027-02-28T00:00:00.000Z", amount: 333.33 },
      { number: 3, label: "03/03", dueDate: "2027-03-31T00:00:00.000Z", amount: 333.33 },
    ],
  });
  assert.equal((await f.all(apolice.id)).length, 0); // prévia não grava

  const launched = await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f));
  assert.equal(launched.status, 201, JSON.stringify(launched.body));
  const created = await f.active(apolice.id);
  assert.equal(created.length, 3);
  assert.deepEqual(created.map((title) => title.amount), [333.34, 333.33, 333.33]);
  assert.equal(created.reduce((sum, title) => sum + Math.round(title.amount * 100), 0), 100_000); // soma exata
  assert.deepEqual(created.map((title) => title.sourceInstallment), [1, 2, 3]);
  for (const title of created) {
    assert.equal(title.sourceType, "insurance_policy");
    assert.equal(title.sourceId, apolice.id);
    assert.equal(title.direction, "payable");
    assert.equal(title.partyName, "Seguradora de teste");
    assert.equal(title.status, "open");
    assert.match(title.description ?? "", /parcela 0\d\/03/);
  }
  assert.deepEqual(created.map((title) => title.dueDate.toISOString().slice(0, 10)), ["2027-01-31", "2027-02-28", "2027-03-31"]);

  // corpo da resposta: agenda com número, rótulo, vencimento e valor — a tela não faz conta de dinheiro.
  assert.deepEqual(
    (launched.body.data as { installments: { number: number; label: string; amount: number }[] })
      .installments.map(({ number, label, amount }) => ({ number, label, amount })),
    [
      { number: 1, label: "01/03", amount: 333.34 },
      { number: 2, label: "02/03", amount: 333.33 },
      { number: 3, label: "03/03", amount: 333.33 },
    ],
  );

  // reler a agenda mostra as três parcelas em aberto.
  const listed = await f.request(path, "GET", undefined, asAdmin(f));
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.deepEqual((listed.body.data as { installments: unknown[] }).installments.length, 3);
});

// Grade CORRIGIDA pela pessoa antes de gravar: soma exata ao centavo; diferente → 422 sem gravar nada.
test("T-F4-SEGURO-2 — grade corrigida grava; soma diferente do prêmio recusa sem gravar", async (t) => {
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  const path = schedulePath(apolice.id);

  const wrong = await f.request(path, "POST", {
    installments: [
      { due_date: "2027-02-05", amount: "400.00" },
      { due_date: "2027-03-05", amount: "599.99" },
    ],
  }, asAdmin(f));
  assert.equal(wrong.status, 422, JSON.stringify(wrong.body));
  assert.equal((wrong.body as { error: { reason: string } }).error.reason, "installment_sum_mismatch");
  assert.equal((await f.all(apolice.id)).length, 0); // nada gravado

  const corrected = await f.request(path, "POST", {
    installments: [
      { due_date: "2027-02-05", amount: "400.00" },
      { due_date: "2027-03-05", amount: "600.00" },
    ],
  }, asAdmin(f));
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  const created = await f.active(apolice.id);
  assert.deepEqual(created.map((title) => [title.sourceInstallment, title.amount, title.dueDate.toISOString().slice(0, 10)]), [
    [1, 400, "2027-02-05"],
    [2, 600, "2027-03-05"],
  ]);
});

// Uma vez só: o segundo lançamento da mesma apólice é recusado enquanto houver agenda ativa.
test("T-F4-SEGURO-3 — segunda agenda com a primeira ativa é recusada (uma conta por parcela, uma vez só)", async (t) => {
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  const path = schedulePath(apolice.id);
  assert.equal((await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);

  const duplicate = await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f));
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal((duplicate.body as { error: { reason: string } }).error.reason, "source_already_launched");
  assert.equal((await f.active(apolice.id)).length, 3); // não dobrou

  // a porta antiga de título único também não cria segunda obrigação sobre a agenda.
  const single = await f.request(`/insurance-policies/${apolice.id}/payable`, "POST", {
    party_type: "other", party_name: "Seguradora de teste", amount: 1000, currency: "BRL",
    issue_date: "2027-01-05T12:00:00Z", due_date: "2027-02-05T00:00:00Z",
  }, asAdmin(f));
  assert.equal(single.status, 409, JSON.stringify(single.body));
  assert.equal((await f.active(apolice.id)).length, 3);
});

// Mês fechado recusa sem gravar nada; apólice antiga com vigência em mês fechado entra no mês aberto.
test("T-F4-SEGURO-4 — mês fechado: 422 period_closed e nenhum título; tardia posta no mês aberto", async (t) => {
  const f = await fixture(t);
  const currentPeriod = deriveCompetencia(new Date());
  const earlierPeriod = deriveCompetencia(new Date(Date.parse(`${currentPeriod}-01T12:00:00Z`) - 86_400_000));
  const apolice = await f.policy(1000, {
    vigenciaInicio: new Date(`${earlierPeriod}-08T13:00:00.000Z`),
    vigenciaFim: new Date("2028-01-05T12:00:00Z"),
  });
  const path = schedulePath(apolice.id);

  f.periods.setPeriodStatus(f.tenant.id, earlierPeriod, "closed");
  f.periods.setPeriodStatus(f.tenant.id, currentPeriod, "closed");
  const rejected = await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f));
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  assert.equal((rejected.body as { error: { reason: string } }).error.reason, "period_closed");
  assert.equal((await f.all(apolice.id)).length, 0); // nada gravado

  f.periods.setPeriodStatus(f.tenant.id, currentPeriod, "reopened");
  const posted = await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f));
  assert.equal(posted.status, 201, JSON.stringify(posted.body));
  const titles = await f.all(apolice.id);
  assert.equal(titles.length, 3);
  // fato gerador em mês fechado → contabilização no mês aberto; origem e vencimento intactos.
  for (const title of titles) assert.equal(title.competencia, currentPeriod);
  assert.deepEqual(titles.map((title) => title.dueDate.toISOString().slice(0, 10)), ["2027-01-31", "2027-02-28", "2027-03-31"]);
});

// Parcela paga não muda; cancelar o seguro cancela só as não pagas.
test("T-F4-SEGURO-5 — cancelar a apólice retira só as parcelas não pagas", async (t) => {
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  assert.equal((await f.request(schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);
  const created = await f.active(apolice.id);
  await f.titles.applyPaymentGuarded({ tenantId: f.tenant.id, financialTitleId: created[1].id, amount: 333.33 });

  const cancelled = await f.request(`/insurance-policies/${apolice.id}`, "PATCH", { status: "cancelada" }, asAdmin(f));
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal((cancelled.body as { data: { status: string } }).data.status, "cancelada");

  const remaining = await f.active(apolice.id);
  assert.deepEqual(remaining.map((title) => title.sourceInstallment), [2]); // só a paga continua de pé
  assert.equal(remaining[0].paidAmount, 333.33); // parcela paga não muda
  for (const gone of [created[0], created[2]]) {
    assert.notEqual((await f.titles.findById(f.tenant.id, gone.id))?.deletedAt, undefined);
  }

  // desativar (is_active=false) tem o mesmo efeito: só as não pagas saem.
  const outra = await f.policy(600);
  assert.equal((await f.request(schedulePath(outra.id), "POST", { first_due_date: "2027-02-10", installment_count: 2 }, asAdmin(f))).status, 201);
  const outraTitles = await f.active(outra.id);
  await f.titles.applyPaymentGuarded({ tenantId: f.tenant.id, financialTitleId: outraTitles[0].id, amount: 300 });
  assert.equal((await f.request(`/insurance-policies/${outra.id}`, "PATCH", { is_active: false }, asAdmin(f))).status, 200);
  assert.deepEqual((await f.active(outra.id)).map((title) => title.sourceInstallment), [1]);
});

// Desativação parcial é recusada: retirar a conta remove TODAS as não pagas (ou nenhuma, se todas pagas).
test("T-F4-SEGURO-6 — retirar a conta remove todas as não pagas; todas pagas → 409; sem agenda → 404", async (t) => {
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  const payable = `/insurance-policies/${apolice.id}/payable`;
  assert.equal((await f.request(schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);
  const created = await f.active(apolice.id);
  await f.titles.applyPaymentGuarded({ tenantId: f.tenant.id, financialTitleId: created[0].id, amount: 333.34 });

  const removed = await f.request(payable, "DELETE", undefined, asAdmin(f));
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const data = removed.body.data as { removed: { id: string }[]; kept: { id: string }[] };
  assert.deepEqual(data.removed.map((title) => title.id).sort(), [created[1].id, created[2].id].sort());
  assert.deepEqual(data.kept.map((title) => title.id), [created[0].id]);
  assert.deepEqual((await f.active(apolice.id)).map((title) => title.sourceInstallment), [1]);

  // só resta parcela paga: não há o que retirar.
  const allPaid = await f.request(payable, "DELETE", undefined, asAdmin(f));
  assert.equal(allPaid.status, 409, JSON.stringify(allPaid.body));
  assert.equal((allPaid.body as { error: { reason: string } }).error.reason, "fleet_cost_already_paid");

  // sem agenda ativa: 404 (como a porta única de hoje).
  const outra = await f.policy(500);
  assert.equal((await f.request(`/insurance-policies/${outra.id}/payable`, "DELETE", undefined, asAdmin(f))).status, 404);
});

// A retirada usa o mesmo alcance do lançamento: quem alcança só um pátio recebe a resposta de apólice inexistente.
test("T-F4-SEGURO-6b — pessoa não retira a agenda de apólice fora do seu pátio; a resposta é igual à de apólice inexistente", async (t) => {
  const f = await fixture(t);
  const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const outside = await getMemoryVehicleRepositoryForTests().create({ tenantId: f.tenant.id, plate: "TST6D01", model: "Viatura", status: "active", isActive: true, baseYardId: randomUUID() });
  const apolice = await f.policy(1000, { vehicleId: outside.id });
  assert.equal((await f.request(schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);

  const { InsurancePolicyService } = await import("../src/modules/insurance-policies/insurance-policy.service.js");
  const { createDefaultFinancialUnitOfWork } = await import("../src/modules/financial-uow/index.js");
  const uow = await createDefaultFinancialUnitOfWork();
  const none = new Set<string>();
  const servico = (organizationWide: boolean) => {
    const scope = { organizationWide, branchIds: none, yardIds: new Set([randomUUID()]), teamIds: none, authorityIds: none };
    const policies = new Proxy(f.policies, {
      get(target, key) {
        if (key === "findById") return async (tenantId: string, id: string, visibleTo?: string) => {
          const policy = await target.findById(tenantId, id);
          return visibleTo && !organizationWide && policy?.vehicleId === outside.id ? undefined : policy;
        };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return new InsurancePolicyService(policies, {
      payableReviewUnit: (actor, work) => uow.run(actor.tenantId, async (finance) => work(policies, finance)),
      financeUnit: (actor, work) => uow.run(actor.tenantId, async (finance) => work(policies, finance, scope)),
    });
  };
  const actor = { tenantId: f.tenant.id, userId: f.user.id, permissions: [] } as never;
  const recusa = (id: string) => servico(false).removePayableSchedule(actor, id).then(
    () => assert.fail("a retirada deveria ser recusada"),
    (error: { statusCode: number; code: string; reason: string; message: string }) => [error.statusCode, error.code, error.reason, error.message],
  );
  assert.deepEqual(await recusa(apolice.id), await recusa(randomUUID()));
  assert.equal((await recusa(apolice.id))[0], 404);
  assert.equal((await f.active(apolice.id)).length, 3, "nenhuma parcela saiu");

  assert.equal((await servico(true).removePayableSchedule(actor, apolice.id)).removed.length, 3, "quem alcança a organização inteira retira");
});

// Cancelar, desativar e mudar o valor exigem a apólice visível e, com parcelas, a conta no alcance; sem pátio, é de quem vê a empresa inteira.
test("T-F4-SEGURO-6c — quem só alcança o pátio A não mexe na apólice com parcelas de viatura do pátio B", async (t) => {
  const f = await fixture(t);
  const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const { InsurancePolicyService } = await import("../src/modules/insurance-policies/insurance-policy.service.js");
  const { createDefaultFinancialUnitOfWork } = await import("../src/modules/financial-uow/index.js");
  const uow = await createDefaultFinancialUnitOfWork();
  const none = new Set<string>();
  const [patioA, patioB] = [randomUUID(), randomUUID()];
  const viatura = (plate: string, baseYardId?: string) => getMemoryVehicleRepositoryForTests().create({
    tenantId: f.tenant.id, plate, model: "Viatura de teste", status: "active", isActive: true, baseYardId,
  });
  const [daA, daB, semBase] = [await viatura("TST6A01", patioA), await viatura("TST6B01", patioB), await viatura("TST6C01")];
  const scopedPolicies = new Proxy(f.policies, {
    get(target, key) {
      if (key === "findById") return async (tenantId: string, id: string, visibleTo?: string) => {
        const policy = await target.findById(tenantId, id);
        return visibleTo && policy?.vehicleId === daB.id ? undefined : policy;
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const servico = new InsurancePolicyService(scopedPolicies, {
    financeUnit: (actor, work) => uow.run(actor.tenantId, async (finance) => work(scopedPolicies, finance, {
      organizationWide: false, branchIds: none, yardIds: new Set([patioA]), teamIds: none, authorityIds: none,
    })),
  });
  const actor = { tenantId: f.tenant.id, userId: randomUUID(), permissions: [] } as never;
  const mudar = (id: string, body: Record<string, unknown>) => servico.update(actor, id, body).then(
    (policy) => policy,
    (error: { statusCode: number; code: string; reason: string; message: string }) => [error.statusCode, error.code, error.reason, error.message],
  );
  const lancar = async (vehicleId: string) => {
    const apolice = await f.policy(1000, { vehicleId });
    assert.equal((await f.request(schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);
    return apolice;
  };

  for (const viaturaFora of [daB, semBase]) {
    const apolice = await lancar(viaturaFora.id);
    const inexistente = await mudar(randomUUID(), { status: "cancelada" });
    for (const body of [{ status: "cancelada" }, { is_active: false }, { valor: 900 }]) {
      assert.deepEqual(await mudar(apolice.id, body), inexistente, JSON.stringify(body));
    }
    assert.equal((inexistente as unknown[])[0], 404);
    assert.equal((await f.active(apolice.id)).length, 3, "nenhuma parcela saiu");
    const atual = await f.policies.findById(f.tenant.id, apolice.id);
    assert.deepEqual([atual?.status, atual?.isActive, atual?.valor], ["vigente", true, 1000], "a apólice não mudou");
  }

  // Dentro do alcance: a viatura do pátio A. O valor segue preso às parcelas e o cancelamento as retira.
  const minha = await lancar(daA.id);
  assert.equal((await mudar(minha.id, { valor: 900 }) as unknown[])[2], "fleet_cost_linked");
  assert.equal((await mudar(minha.id, { status: "cancelada" }) as { status: string }).status, "cancelada");
  assert.equal((await f.active(minha.id)).length, 0);

  // A apólice da viatura sem base aparece; sem parcela, não há conta em jogo e o cadastro segue editável.
  const semBaseSemParcela = await f.policy(500, { vehicleId: semBase.id });
  assert.equal((await mudar(semBaseSemParcela.id, { status: "cancelada" }) as { status: string }).status, "cancelada");

  // Apólice de fora fica fechada mesmo sem parcelas.
  const semParcela = await f.policy(500, { vehicleId: daB.id });
  assert.deepEqual(await mudar(semParcela.id, { valor: 450 }), await mudar(randomUUID(), { valor: 450 }));
  assert.deepEqual(await mudar(semParcela.id, { status: "cancelada" }), await mudar(randomUUID(), { status: "cancelada" }));
});

// Valor da apólice com agenda ativa: muda só depois de retirar as parcelas não pagas.
test("T-F4-SEGURO-7 — mudar o valor com parcelas não pagas ativas é recusado", async (t) => {
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  assert.equal((await f.request(schedulePath(apolice.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);

  const blocked = await f.request(`/insurance-policies/${apolice.id}`, "PATCH", { valor: 900 }, asAdmin(f));
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal((blocked.body as { error: { reason: string } }).error.reason, "fleet_cost_linked");
  const still = await f.active(apolice.id);
  assert.deepEqual(still.map((title) => title.amount), [333.34, 333.33, 333.33]); // nada mudou

  assert.equal((await f.request(`/insurance-policies/${apolice.id}/payable`, "DELETE", undefined, asAdmin(f))).status, 200);
  const corrected = await f.request(`/insurance-policies/${apolice.id}`, "PATCH", { valor: 900 }, asAdmin(f));
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.equal((await f.request(schedulePath(apolice.id), "POST", { first_due_date: "2027-03-31", installment_count: 1 }, asAdmin(f))).status, 201);
  assert.deepEqual((await f.active(apolice.id)).map((title) => title.amount), [900]);
});

// Pedido inválido: apólice cancelada, quantidade fora de 1..99, data inválida, prêmio que não divide, prêmio zero.
test("T-F4-SEGURO-8 — recusas do lançamento parcelado", async (t) => {
  const f = await fixture(t);
  const vigente = await f.policy(1000);
  const path = schedulePath(vigente.id);

  assert.equal((await f.request(`${path}/preview?first_due_date=2027-01-31&installment_count=100`, "GET", undefined, asAdmin(f))).status, 400);
  assert.equal((await f.request(path, "POST", { first_due_date: "31/01/2027", installment_count: 3 }, asAdmin(f))).status, 400);
  assert.equal((await f.request(path, "POST", { installment_count: 3 }, asAdmin(f))).status, 400);
  assert.equal((await f.request(path, "POST", {}, asAdmin(f))).status, 400);
  assert.equal((await f.all(vigente.id)).length, 0);

  const miuda = await f.policy(0.02);
  const small = await f.request(schedulePath(miuda.id), "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f));
  assert.equal(small.status, 422, JSON.stringify(small.body));
  assert.equal((small.body as { error: { reason: string } }).error.reason, "installment_amount_too_small");

  const zero = await f.policy(0);
  assert.equal((await f.request(schedulePath(zero.id), "POST", { first_due_date: "2027-01-31", installment_count: 1 }, asAdmin(f))).status, 422);

  const cancelada = await f.policy(1000, { status: "cancelada" });
  const refused = await f.request(schedulePath(cancelada.id), "POST", { first_due_date: "2027-01-31", installment_count: 2 }, asAdmin(f));
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
  assert.equal((refused.body as { error: { reason: string } }).error.reason, "policy_not_scheduleable");
  assert.equal((await f.all(cancelada.id)).length, 0);
});

// Permissão e isolamento: sem financial_titles:create não lança; apólice de outra organização é 404.
test("T-F4-SEGURO-9 — permissão e isolamento da agenda", async (t) => {
  const { coreSaasService } = await import("../src/modules/core-saas/core-saas-singleton.js");
  const f = await fixture(t);
  const apolice = await f.policy(1000);
  const path = schedulePath(apolice.id);

  const forbidden = await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, { userId: f.field.id, role: "field_technician" });
  assert.equal(forbidden.status, 403, JSON.stringify(forbidden.body));
  assert.equal((await f.all(apolice.id)).length, 0);

  // outra organização: a apólice do primeiro tenant não existe para ela (404 uniforme, sem vazar).
  const other = coreSaasService.createTenant({ name: randomUUID(), modules: ["vehicles", "finance"] });
  const outsider = coreSaasService.createUser({
    tenantId: other.id, name: "Outra organização", email: `${randomUUID()}@example.invalid`, roles: ["tenant_admin"],
  });
  const stolen = await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, { tenantId: other.id, userId: outsider.id, role: "tenant_admin" });
  assert.equal(stolen.status, 404, JSON.stringify(stolen.body));
  assert.equal((await f.all(apolice.id)).length, 0);

  // o dono lança na própria organização.
  assert.equal((await f.request(path, "POST", { first_due_date: "2027-01-31", installment_count: 3 }, asAdmin(f))).status, 201);
});

// Sem o módulo Financeiro, cancelar a apólice continua funcionando (não há contas a cancelar).
test("T-F4-SEGURO-10 — tenant sem Financeiro cancela a apólice sem 403", async (t) => {
  const f = await fixture(t, ["vehicles"]);
  const apolice = await f.policy(1000);
  const cancelled = await f.request(`/insurance-policies/${apolice.id}`, "PATCH", { status: "cancelada" }, asAdmin(f));
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal((cancelled.body as { data: { status: string } }).data.status, "cancelada");
});
