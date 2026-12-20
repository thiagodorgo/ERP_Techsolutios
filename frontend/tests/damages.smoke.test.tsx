import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { Damage } from "../src/modules/fleet/damages/damages.types";

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();

  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  const windowStub = {
    localStorage,
    addEventListener: (event: string, listener: EventListener) => {
      const eventListeners = listeners.get(event) ?? new Set<EventListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    removeEventListener: (event: string, listener: EventListener) => {
      listeners.get(event)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, "window", { configurable: true, value: windowStub });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) },
  });

  return { clear: () => storage.clear(), localStorage };
}

const browser = installBrowserTestGlobals();

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderDanos(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { DanosPage } = await import("../src/modules/fleet/damages/pages/DanosPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/fleet/damages"]}>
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

test("danos page renderiza cabeçalho, ação de registrar, tira de totais e estado vazio (D-007)", async () => {
  const html = await renderDanos(["damages:read", "damages:create", "damages:update"]);

  assert.match(html, /Danos/);
  assert.match(html, /Registrar dano/);
  // Tira de totais sempre presente (renderiza mesmo vazio).
  assert.match(html, /Total de danos/);
  assert.match(html, /Registrados/);
  assert.match(html, /Em tratativa/);
  assert.match(html, /Resolvidos/);
  // Chips/opções de gravidade PT-BR.
  assert.match(html, /Grave/);
  assert.match(html, /Nenhum dano encontrado/);
  // D-007: modo mock não fabrica linhas.
  assert.doesNotMatch(html, /dam-1|veh-1/);
});

test("danos page esconde 'Registrar dano' sem permissão de criação", async () => {
  const html = await renderDanos(["damages:read"]);

  assert.match(html, /Danos/);
  assert.match(html, /Nenhum dano encontrado/);
  assert.doesNotMatch(html, /Registrar dano/);
});

// B-FROTA-DANO-APROVACAO (CA-15) — dano em garagem (`no_driver`) abre o formulário com o sentinela de garagem.
function makeGarageDamage(): Damage {
  return {
    id: "dam-garage",
    vehicleId: "veh-1",
    workOrderId: null,
    responsibleOperatorProfileId: null,
    disposition: "none",
    discountStatus: "no_driver",
    discountProposedAmount: null,
    discountProposedInstallments: null,
    discountProposedFirstDueDate: null,
    discountDecidedBy: null,
    discountDecidedAt: null,
    discountDecisionReason: null,
    data: "2026-06-01",
    gravidade: "leve",
    descricao: "Risco na porta",
    status: "registrado",
    tipo: null,
    origem: null,
    objeto: null,
    identificacaoObjeto: null,
    analiseInterna: null,
    custoEstimado: null,
    custoReal: null,
    statementDebit: null,
    isActive: true,
    attachments: [],
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:00:00.000Z",
  };
}

test("[CA-15] formulário exige motorista e esconde o desconto em garagem", async () => {
  process.env.VITE_USE_MOCKS = "true";
  const { DamageFormModal } = await import("../src/modules/fleet/damages/components/DamageFormModal");

  const html = renderToString(
    <DamageFormModal
      damage={makeGarageDamage()}
      vehicles={[]}
      workOrders={[]}
      operatorProfiles={[]}
      context={{ permissions: ["damages:update"] }}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );

  // Motorista obrigatório + opção "Em garagem — sem motorista" (garagem selecionada no dano `no_driver`).
  assert.match(html, /Motorista/);
  assert.match(html, /Em garagem — sem motorista/);
  // CA-15 — em garagem, a proposta de desconto (valor/parcelas/1º venc.) somem.
  assert.doesNotMatch(html, /Profissional \(R\$\)/);
  assert.doesNotMatch(html, /Parcelas do desconto/);
  assert.doesNotMatch(html, /Data do 1º desconto/);
});
