import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { Damage } from "../src/modules/fleet/damages/damages.types";

// B-FROTA-DANO-APROVACAO F2 (CA-16) — tela Frota · Danos, opção A da referência aprovada
// `docs/claude-code-handoff/screen-refs/frota-danos-3opcoes.reference.html`: bloco "Aguardando decisão" que filtra,
// selo da decisão na linha, detalhe com "Cobrar do motorista" e "Não cobrar" (só para quem tem
// `damages:approve_discount`; desligados para quem registrou), "Proposta" × "Lançado", erros em PT-BR.
// O servidor continua decidindo (403/409/422); a tela só esconde, desliga e explica.

const REGISTRANTE = "user-registrante";
const ADMIN = "user-admin";

function makeDamage(overrides: Partial<Damage> = {}): Damage {
  return {
    id: "dam-1",
    vehicleId: "veh-1",
    workOrderId: null,
    responsibleOperatorProfileId: "op-1",
    disposition: "none",
    discountStatus: "pending",
    discountProposedAmount: 1500,
    discountProposedInstallments: 5,
    discountProposedFirstDueDate: "2027-01-10T00:00:00.000Z",
    discountDecidedBy: null,
    discountDecidedAt: null,
    discountDecisionReason: null,
    data: "2026-12-16T00:00:00.000Z",
    gravidade: "grave",
    descricao: "Porta lateral amassada ao engatar veículo",
    status: "registrado",
    tipo: null,
    origem: null,
    objeto: null,
    identificacaoObjeto: null,
    analiseInterna: null,
    custoEstimado: 6500,
    custoReal: 6200,
    statementDebit: null,
    isActive: true,
    attachments: [],
    createdBy: REGISTRANTE,
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

async function renderPanel(damage: Damage, canApproveDiscount: boolean, currentUserId: string | null): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  const { DamageDiscountDecisionPanel } = await import("../src/modules/fleet/damages/components/DamageDetailModal");
  return renderToString(
    <DamageDiscountDecisionPanel
      damage={damage}
      responsibleName="Carlos Pereira"
      canApproveDiscount={canApproveDiscount}
      currentUserId={currentUserId}
      context={{ permissions: canApproveDiscount ? ["damages:approve_discount"] : [] }}
      onDecided={() => {}}
    />,
  );
}

function buttonTag(html: string, label: string): string {
  const match = html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}(?:(?!</button>).)*</button>`, "s"));
  assert.ok(match, `botão "${label}" não encontrado`);
  return match[0];
}

test("[CA-16] painel de decisão só para quem pode e desligado para o registrante", async () => {
  // Admin (com a permissão) que NÃO registrou: os dois botões ativos.
  const admin = await renderPanel(makeDamage(), true, ADMIN);
  assert.doesNotMatch(buttonTag(admin, "Cobrar do motorista"), /disabled=""/);
  assert.doesNotMatch(buttonTag(admin, "Não cobrar"), /disabled=""/);
  assert.match(admin, /Aguardando decisão/);
  assert.match(admin, /Proposta/);
  assert.doesNotMatch(admin, /Quem registrou o dano não decide o desconto/);

  // Registrante COM a permissão: botões desligados, com a explicação.
  const registrante = await renderPanel(makeDamage(), true, REGISTRANTE);
  assert.match(buttonTag(registrante, "Cobrar do motorista"), /disabled=""/);
  assert.match(buttonTag(registrante, "Não cobrar"), /disabled=""/);
  assert.match(registrante, /Quem registrou o dano não decide o desconto/);

  // Sem a permissão: nenhum botão de decisão; só o aviso de que aguarda o administrador.
  const semPermissao = await renderPanel(makeDamage(), false, ADMIN);
  assert.doesNotMatch(semPermissao, /Cobrar do motorista/);
  assert.doesNotMatch(semPermissao, />Não cobrar</);
  assert.match(semPermissao, /Aguardando a decisão do administrador/);
  assert.match(semPermissao, /Nada foi lançado no extrato/);

  // Decidido (aprovado com ajuste): Proposta e Lançado separados, sem botões.
  const aprovado = await renderPanel(
    makeDamage({
      discountStatus: "approved",
      discountDecidedBy: ADMIN,
      discountDecidedAt: "2026-12-17T13:20:00.000Z",
      statementDebit: { totalAmount: 1200, installmentTotal: 4, firstDueDate: "2027-02-10T00:00:00.000Z", hasSettled: false },
    }),
    true,
    ADMIN,
  );
  assert.match(aprovado, /Cobrança aprovada/);
  assert.match(aprovado, /Proposta/);
  assert.match(aprovado, /Lançado/);
  assert.match(aprovado, /1\.500,00/);
  assert.match(aprovado, /1\.200,00/);
  assert.doesNotMatch(aprovado, /Cobrar do motorista/);

  // Não cobrado: motivo visível, nada lançado.
  const naoCobrado = await renderPanel(
    makeDamage({ discountStatus: "rejected", discountDecidedBy: ADMIN, discountDecidedAt: "2026-12-17T13:20:00.000Z", discountDecisionReason: "Desgaste natural da lona." }),
    true,
    ADMIN,
  );
  assert.match(naoCobrado, /Não cobrado/);
  assert.match(naoCobrado, /Desgaste natural da lona\./);
  assert.doesNotMatch(naoCobrado, /Lançado/);

  // Em garagem: sem motorista, não há desconto.
  const garagem = await renderPanel(makeDamage({ discountStatus: "no_driver", responsibleOperatorProfileId: null, discountProposedAmount: null, discountProposedInstallments: null, discountProposedFirstDueDate: null }), true, ADMIN);
  assert.match(garagem, /Sem motorista, não há desconto/);
  assert.doesNotMatch(garagem, /Cobrar do motorista/);
});

test("[CA-16] bloco Aguardando decisão filtra e a linha leva o selo da decisão", async () => {
  const { countDamagesByDiscountFilter, filterDamagesByDiscount, getDamageDiscountLabel, DAMAGE_DISCOUNT_FILTERS } = await import(
    "../src/modules/fleet/damages/damages.adapter"
  );
  const rows = [
    makeDamage({ id: "a", discountStatus: "pending" }),
    makeDamage({ id: "b", discountStatus: "approved" }),
    makeDamage({ id: "c", discountStatus: "rejected" }),
    makeDamage({ id: "d", discountStatus: "no_driver", responsibleOperatorProfileId: null }),
    makeDamage({ id: "e", discountStatus: "pending" }),
    makeDamage({ id: "f", discountStatus: "legacy" }),
  ];
  assert.deepEqual(filterDamagesByDiscount(rows, "aguardando").map((d) => d.id), ["a", "e"]);
  assert.deepEqual(filterDamagesByDiscount(rows, "aprovada").map((d) => d.id), ["b"]);
  assert.deepEqual(filterDamagesByDiscount(rows, "nao_cobrado").map((d) => d.id), ["c"]);
  assert.deepEqual(filterDamagesByDiscount(rows, "sem_motorista").map((d) => d.id), ["d"]);
  assert.equal(filterDamagesByDiscount(rows, undefined).length, 6);
  assert.equal(countDamagesByDiscountFilter(rows, "aguardando"), 2);
  assert.equal(DAMAGE_DISCOUNT_FILTERS.aguardando, "Aguardando decisão do administrador");

  assert.equal(getDamageDiscountLabel("pending"), "Aguardando decisão");
  assert.equal(getDamageDiscountLabel("approved"), "Cobrança aprovada");
  assert.equal(getDamageDiscountLabel("rejected"), "Não cobrado");
  assert.equal(getDamageDiscountLabel("no_driver"), "Sem motorista");
  // Sem termo técnico na UI (§3): nenhum rótulo é o token cru.
  for (const status of ["legacy", "no_driver", "pending", "approved", "rejected"] as const) {
    assert.doesNotMatch(getDamageDiscountLabel(status), /legacy|no_driver|pending|approved|rejected/);
  }
});

test("[CA-16] cobrar vem pré-preenchido com a proposta e não cobrar exige motivo", async () => {
  const { buildDiscountChargeDraft, buildDiscountDecisionPayload, validateDiscountChargeDraft, validateDiscountWaiveReason } = await import(
    "../src/modules/fleet/damages/damages.adapter"
  );
  const draft = buildDiscountChargeDraft(makeDamage());
  assert.deepEqual(draft, { amount: "1.500,00", installmentTotal: "5", firstDueDate: "2027-01-10", confirmed: false });
  assert.equal(validateDiscountChargeDraft(draft), "Marque a confirmação do lançamento no extrato.");
  assert.equal(validateDiscountChargeDraft({ ...draft, amount: "", confirmed: true }), "Informe o valor a descontar.");
  assert.equal(validateDiscountChargeDraft({ ...draft, installmentTotal: "0", confirmed: true }), "Informe as parcelas (de 1 a 60).");
  assert.equal(validateDiscountChargeDraft({ ...draft, firstDueDate: "", confirmed: true }), "Informe a data do 1º desconto.");
  assert.equal(validateDiscountChargeDraft({ ...draft, confirmed: true }), null);

  assert.deepEqual(buildDiscountDecisionPayload("act-1", { kind: "charge", draft: { ...draft, amount: "1.250,50", confirmed: true } }), {
    client_action_id: "act-1",
    decision: "charge",
    amount: "1250.50",
    installment_total: 5,
    first_due_date: "2027-01-10",
  });
  assert.deepEqual(buildDiscountDecisionPayload("act-2", { kind: "waive", reason: "  Desgaste natural.  " }), {
    client_action_id: "act-2",
    decision: "waive",
    reason: "Desgaste natural.",
  });

  assert.equal(validateDiscountWaiveReason("  "), "Escreva o motivo, com pelo menos 3 caracteres.");
  assert.equal(validateDiscountWaiveReason("ab"), "Escreva o motivo, com pelo menos 3 caracteres.");
  assert.equal(validateDiscountWaiveReason("x".repeat(501)), "O motivo tem no máximo 500 caracteres.");
  assert.equal(validateDiscountWaiveReason("Desgaste natural."), null);
});

test("[CA-16] erros 403/409/422 da decisão viram mensagem PT-BR", async () => {
  const { interpretDamageDecisionError } = await import("../src/modules/fleet/damages/damages.adapter");
  const cases: Array<[number, string, RegExp]> = [
    [403, "damage_discount_self_approval", /Quem registrou o dano não decide o desconto/],
    [403, "damage_discount_own_debit", /motorista do dano não decide o próprio desconto/],
    [409, "damage_discount_not_pending", /já foi decidido/],
    [409, "client_action_conflict", /já foi decidido/],
    [409, "damage_inactive", /desativado/],
    [422, "discount_reason_required", /motivo/],
    [422, "discount_terms_required", /valor, as parcelas e a data do 1º desconto/],
    [422, "responsible_amount_exceeds_total", /não pode passar do Valor Total/],
    [422, "damage_total_required", /Valor Total do dano/],
  ];
  for (const [status, reason, expected] of cases) {
    const message = interpretDamageDecisionError({ status, reason, message: "Conflito de dados. Recarregue e tente novamente." });
    assert.match(message, expected, `${status} ${reason}`);
    assert.doesNotMatch(message, /_/, `${reason}: termo técnico na mensagem`);
  }
  // 403 sem motivo = sem permissão (genérico, PT-BR).
  assert.match(interpretDamageDecisionError({ status: 403 }), /permissão para decidir/);
});

test("[CA-16] tela de Danos: blocos que filtram, Aguardando decisão e estados (padrão A)", async () => {
  const html = await renderDanos(["damages:read", "damages:create", "damages:update", "damages:approve_discount"], "/fleet/damages?desconto=aguardando");
  assert.match(html, /Aguardando decisão/);
  assert.match(html, /cobrar ou não do motorista/);
  // O bloco filtra (botão com aria-pressed), não abre janela.
  assert.match(html, /aria-label="Aguardando decisão[^"]*" aria-pressed="true"/);
  assert.doesNotMatch(html, /aria-haspopup="dialog"/);
  // O filtro ativo aparece acima da lista e sai com um clique.
  assert.match(html, /Filtro: Aguardando decisão do administrador/);
  assert.match(html, /aria-label="Limpar o filtro da lista"/);
  // Estado vazio (§7) com o filtro.
  assert.match(html, /Nenhum dano encontrado/);
  // Sem termo técnico na UI.
  assert.doesNotMatch(html, /discount|pending|no_driver|tenant/i);
});

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  const windowStub = {
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: windowStub });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) },
  });
  return { clear: () => storage.clear(), localStorage };
}

async function renderDanos(permissions: readonly string[], url: string): Promise<string> {
  const browser = installBrowserTestGlobals();
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { DanosPage } = await import("../src/modules/fleet/damages/pages/DanosPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Organização Exemplo",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Pátio Modelo",
      role: "Administrador",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );

  return renderToString(
    <MemoryRouter initialEntries={[url]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <DanosPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}
