import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { ProcessDetail } from "../src/modules/patios/processes/processes.types";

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

const TENANT_ID = "ten-industrial-01";
const BRANCH_ID = "fil-sp-01";

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: BRANCH_ID,
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderLeiloes(permissions: readonly string[], entry = "/patios/leiloes"): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={[entry]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <LeiloesPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

function buildProcess(): ProcessDetail {
  return {
    id: "proc-1",
    vehiclePlate: "ABC1D23",
    vehicleUnidentified: false,
    yardId: "yard-1",
    profileId: "prof-1",
    status: "AUCTION_ELIGIBLE",
    statusLabel: "Elegível a leilão",
    enteredAt: "2026-04-01T08:00:00.000Z",
    frozenAt: null,
    originAuthority: "Autoridade solicitante municipal",
    custodySeqHead: 5,
    createdAt: "2026-04-01T08:00:00.000Z",
    vehicleChassis: null,
    vehicleRenavam: null,
    vehicleBrand: "Fiat",
    vehicleModel: "Uno",
    vehicleColor: null,
    vehicleYear: null,
    unidentifiedReason: null,
    originAgentName: null,
    authorityCaseNumber: null,
    incidentReportNumber: null,
    legalBasis: null,
    serviceOrderId: null,
    custodyHashHead: null,
    updatedAt: "2026-04-01T08:00:00.000Z",
  };
}

async function renderPanel(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { AuctionPanel } = await import("../src/modules/patios/auction/components/AuctionPanel");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/patios/processos/proc-1"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <AuctionPanel process={buildProcess()} context={{ tenantId: TENANT_ID, branchId: BRANCH_ID, permissions: [...permissions] }} onDone={() => {}} />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

// ── Leilões /patios/leiloes (B-LEG-M06-01 01c) — cabeçalho padrão + aba "Veículos no funil" ─────────────────────────
test("leilões: cabeçalho + subtítulo + busca lateral + as 6 etapas do funil (PageHeader, funil vivo)", async () => {
  const html = await renderLeiloes(["impound:read"], "/patios/leiloes?aba=veiculos");
  assert.match(html, /Leilões/);
  assert.match(html, /Os leilões da organização/);
  assert.doesNotMatch(html, /leiloes-filtros/, "a busca do funil fica na barra lateral, sem cartão de filtro");
  // As 6 etapas do funil (estáticas; a contagem vem do servidor, "—" sem dado).
  assert.match(html, /Elegíveis/);
  assert.match(html, /Em preparação/);
  assert.match(html, /Loteados/);
  assert.match(html, /Arrematados/);
  assert.match(html, /Encerrados/);
  assert.match(html, /Reciclagem/);
});

test("leilões: estado vazio honesto (D-007) — modo mock não fabrica processos em leilão", async () => {
  const html = await renderLeiloes(["impound:read"], "/patios/leiloes?aba=veiculos");
  assert.match(html, /Nenhum processo em leilão/);
  assert.doesNotMatch(html, /ABC-?1234|proc-1/);
});

test("leilões: white-label — nunca 'tenant' nem 'polícia'; §allowlist não vaza tenant_id/branchId", async () => {
  const html = await renderLeiloes(["impound:read"], "/patios/leiloes?aba=veiculos");
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
  assert.doesNotMatch(html, new RegExp(TENANT_ID));
  assert.doesNotMatch(html, new RegExp(BRANCH_ID));
});

// ── AuctionPanel no dossiê — estados denied/indisponível + white-label ───────────────────────────────────────────
test("painel: acesso-negado (sem impound:read) mostra 'Sem acesso ao leilão'", async () => {
  const html = await renderPanel([]);
  assert.match(html, /Sem acesso ao leilão/);
  assert.doesNotMatch(html, /\btenant\b/i);
});

test("painel: com impound:read em modo mock — empty honesto (D-007: não fabrica leilão)", async () => {
  const html = await renderPanel(["impound:read"]);
  assert.match(html, /Leilão indisponível/);
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
  assert.doesNotMatch(html, new RegExp(TENANT_ID));
});

test("LD11 · contrato visual do leilão sem lance usa serviço próprio e mensagens PT-BR seguras", async () => {
  const service = await import("../src/modules/patios/auction/auction.service");
  const { shouldShowDesertedAfterLot } = await import("../src/modules/patios/auction/components/AuctionPanel");
  const { auctionActionErrorMessage, defaultRoundForStage } = await import("../src/modules/patios/auction/auction.adapter");
  const view = {
    status: "AUCTION_ELIGIBLE",
    strikeCount: 1,
    resalePending: false,
    custodySeq: 5,
    attempts: [{ roundNumber: 1, outcome: "DESERTED" }],
    edicts: [{ roundNumber: 1, status: "CLOSED" }, { roundNumber: 2, status: "DESIGNATED" }],
  } as Parameters<typeof defaultRoundForStage>[0];
  assert.deepEqual(
    {
      servico: typeof (service as Record<string, unknown>).recordDesertedAfterLot,
      corpo: service.buildDesertedAfterLotBody({ roundNumber: 3, custodySeq: 5, notes: "Sem lance" }),
      exibe: [shouldShowDesertedAfterLot("lotted", true, { resalePending: false }), shouldShowDesertedAfterLot("lotted", true, { resalePending: true }), shouldShowDesertedAfterLot("lotted", false, { resalePending: false })],
      rodada: defaultRoundForStage(view, "eligible"),
      lote: auctionActionErrorMessage("deserted_round_not_lotted"),
      resultado: auctionActionErrorMessage("deserted_round_has_result"),
      preparo: auctionActionErrorMessage("prep_round_has_result"),
      atraso: auctionActionErrorMessage("attempt_round_not_new"),
      conflito: auctionActionErrorMessage("auction_round_conflict"),
    },
    {
      servico: "function",
      corpo: { round_number: 3, custody_seq: 5, notes: "Sem lance" },
      exibe: [true, false, false],
      rodada: 2,
      lote: "Esta rodada não é a que está em leilão. Atualize a página e confira.",
      resultado: "Esta rodada já tem resultado registrado. Se o arrematante não pagou, registre o novo lote.",
      preparo: "Esta rodada já foi a leilão. Registre o edital de uma rodada nova.",
      atraso: "Já existe resultado numa rodada de número igual ou maior. Registre na rodada nova.",
      conflito: "Já existe resultado numa rodada de número igual ou maior. Registre na rodada nova.",
    },
  );
});
