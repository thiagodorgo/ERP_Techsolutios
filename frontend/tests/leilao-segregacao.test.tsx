// B-GRV-LEILAO-SEGREGACAO (F3) — quem registrou o arremate vê o botão de consumar desligado e o motivo; para os outros
// a etapa é a de sempre. Arnês do painel: tests/leilao-revenda-painel-live.test.tsx.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toAuctionViewDto } from "../../src/modules/auction/auction.dto";
import type { AuctionView as ServerAuctionView } from "../../src/modules/auction/auction.types";
import { elements, installMiniDom, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuctionPanel } = await import("../src/modules/patios/auction/components/AuctionPanel");
const { auctionActionErrorMessage } = await import("../src/modules/patios/auction/auction.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const at = new Date("2026-12-20T12:00:00.000Z");
const TENANT_ID = "org-segregacao";
const AUTHOR_ID = "7d3a1f52-0c1e-4a55-9d55-1f0a7c9be001";
const NOTICE = "Você registrou este arremate. A confirmação do pagamento precisa ser feita por outra pessoa com acesso ao leilão, de qualquer pátio da organização.";
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

function auctionedView(closeBlockedReason: ServerAuctionView["closeBlockedReason"]): ServerAuctionView {
  const base = { tenantId: TENANT_ID, processId: "proc-1", createdAt: at, updatedAt: at };
  return {
    attempts: [{ ...base, id: "at-1", roundNumber: 1, outcome: "SOLD", soldAmount: "9000.00", winnerRef: "ARREMATANTE-1", saleNoteReference: "NOTA-1", recordedBy: AUTHOR_ID }],
    edicts: [{ ...base, id: "ed-1", roundNumber: 1, classification: "CONSERVED", edictReference: "ED-1", publishedAt: at, businessDays: 15, status: "LOTTED" }],
    strikeCount: 0, maxAttempts: 2, status: "AUCTIONED", resalePending: false, custodySeq: 9, closeBlockedReason,
  };
}

type Sent = { method: string; path: string; body: unknown };

async function mount(auction: ServerAuctionView, permissions: string[], closeError?: { status: number; reason: string }) {
  dom.storage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: TENANT_ID, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant",
  }));
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      sent.push({ method, path: String(input), body: JSON.parse(String(init?.body)) });
      if (closeError) {
        return new Response(JSON.stringify({ error: { code: "AUCTION_PERMISSION_DENIED", reason: closeError.reason, message: "recusado" } }), {
          status: closeError.status, headers: { "content-type": "application/json" },
        });
      }
    }
    return new Response(JSON.stringify(toAuctionViewDto(auction, false)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const process = {
    id: "proc-1", vehiclePlate: "ABC1D23", vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1", status: auction.status,
    statusLabel: "Arrematado", enteredAt: at.toISOString(), frozenAt: at.toISOString(), originAuthority: "Autoridade municipal", custodySeqHead: 9,
    createdAt: at.toISOString(), updatedAt: at.toISOString(), vehicleChassis: null, vehicleRenavam: null, vehicleBrand: "Fiat", vehicleModel: "Uno",
    vehicleColor: null, vehicleYear: null, unidentifiedReason: null, originAgentName: null, authorityCaseNumber: null, incidentReportNumber: null,
    legalBasis: null, serviceOrderId: null, custodyHashHead: null,
  };
  const panel = h(AuctionPanel, { process, context: { tenantId: TENANT_ID, branchId: "fil-1", permissions }, onDone() {} });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  return {
    container, sent,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const button = (container: MiniDomNode, name: string) =>
  elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? text(el).trim()) === name)[0];

async function press(container: MiniDomNode, name: string) {
  const target = button(container, name);
  assert.ok(target, `botão ${name}`);
  await act(async () => (propsOf(target).onClick as () => void)());
  await settle();
}

const OPERATOR = ["impound:read", "impound:transition", "auction:record_result"];

test("D9d: condução externa oculta Marcar elegível mesmo com permissão de gestão", async () => {
  const view = { ...auctionedView(null), status: "ACTIVE_CUSTODY", attempts: [], edicts: [] } as ServerAuctionView;
  const page = await mount(view, [...OPERATOR, "auction:manage"]);
  try { assert.equal(button(page.container, "Marcar elegível a leilão"), undefined); }
  finally { await page.unmount(); }
});

test("D6: atalho do edital só aparece com a permissão do cadastro", async () => {
  const writer = await mount(auctionedView(null), [...OPERATOR, "impound:update"]);
  try { assert.ok(elements(writer.container, (node) => node.localName === "a" && (node.getAttribute("href") ?? "").includes("edital=ed-1"))[0]); }
  finally { await writer.unmount(); }
  const reader = await mount(auctionedView(null), OPERATOR);
  try { assert.equal(elements(reader.container, (node) => node.localName === "a" && (node.getAttribute("href") ?? "").includes("edital="))[0], undefined); }
  finally { await reader.unmount(); }
});

test("segregacao: aviso e botao desligado para quem arrematou", async () => {
  const mine = await mount(auctionedView("self_confirmation_forbidden"), OPERATOR);
  try {
    const seen = text(mine.container);
    assert.equal(propsOf(button(mine.container, "Consumar leilão")!).disabled, true, "consumar desligado");
    assert.ok(button(mine.container, "Volta ao pátio"), "o autor pode declarar falta de pagamento, sem confirmar a própria venda");
    assert.ok(seen.includes(NOTICE), "o motivo aparece");
    assert.doesNotMatch(seen, /self_|forbidden|closeBlocked|tenant/i, "sem código interno");
    assert.ok(!seen.includes(AUTHOR_ID), "sem identificador de quem registrou");
  } finally {
    await mine.unmount();
  }
  const theirs = await mount(auctionedView(null), OPERATOR);
  try {
    assert.equal(propsOf(button(theirs.container, "Consumar leilão")!).disabled, false, "para os outros, igual a hoje");
    assert.ok(!text(theirs.container).includes("Você registrou este arremate"));
  } finally {
    await theirs.unmount();
  }
  // Sem permissão de resultado: só leitura, sem botão e sem aviso.
  const reader = await mount(auctionedView("self_confirmation_forbidden"), ["impound:read"]);
  try {
    assert.equal(button(reader.container, "Consumar leilão"), undefined);
    assert.ok(!text(reader.container).includes("Você registrou este arremate"));
  } finally {
    await reader.unmount();
  }
});

test("segregacao: a recusa do servidor vira a mesma frase, e a de arremate sem autor diz a saida", async () => {
  const mounted = await mount(auctionedView(null), OPERATOR, { status: 403, reason: "self_confirmation_forbidden" });
  try {
    await press(mounted.container, "Consumar leilão");
    await press(mounted.container, "Confirmar consumação");
    assert.deepEqual(mounted.sent.map(({ body }) => body), [{ round_number: 1, payment_confirmed: true }]);
    assert.ok(text(mounted.container).includes(NOTICE));
  } finally {
    await mounted.unmount();
  }
  const orphan = auctionActionErrorMessage("sale_author_unknown", 409);
  assert.match(orphan, /peça o acerto ao suporte/);
  assert.doesNotMatch(orphan, /sale_|autor_|409/);
});

test("P01-UI-1 · volta ao pátio confirma o efeito e envia rodada e leitura do servidor", async () => {
  const mounted = await mount(auctionedView("self_confirmation_forbidden"), OPERATOR);
  try {
    const open = button(mounted.container, "Volta ao pátio"); assert.ok(open);
    await act(async () => open.click());
    assert.match(text(mounted.container), /volta.*custódia.*diárias voltam a contar/i);
    assert.deepEqual(mounted.sent, []);
    const confirm = button(mounted.container, "Confirmar volta ao pátio"); assert.ok(confirm);
    await act(async () => confirm.click());
    assert.equal(mounted.sent.length, 1);
    assert.deepEqual(mounted.sent[0].body, { round_number: 2, custody_seq: 9 });
  } finally {
    await mounted.unmount();
  }
});

// P-LEVRAZOES-2512 — a retirada pelo arrematante também recusa quem registrou a venda; a frase não pode ser a genérica.
test("segregacao: a recusa da retirada por quem registrou o arremate diz o que fazer", async () => {
  const { auctionActionErrorMessage } = await import("../src/modules/patios/auction/auction.adapter");
  assert.equal(
    auctionActionErrorMessage("self_pickup_forbidden", 403),
    "Você registrou este arremate. A retirada do veículo precisa ser registrada por outra pessoa com acesso ao leilão.",
  );
});

test("P01-UI-3 · dinheiro recebido explica por que a volta foi recusada", () => {
  assert.match(auctionActionErrorMessage("auction_money_received", 409), /Já houve recebimento.*volta ao pátio/i);
});
