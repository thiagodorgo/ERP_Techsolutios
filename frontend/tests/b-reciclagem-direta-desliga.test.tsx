// B-RECICLAGEM-DIRETA-DESLIGA — com a reciclagem desligada no servidor, o painel do leilão não a oferece a ninguém e diz
// o que dá para fazer, conforme o que a pessoa pode. Arnês: leilao-segregacao.test.tsx. As permissões são as reais.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toAuctionViewDto } from "../../src/modules/auction/auction.dto";
import type { AuctionView as ServerAuctionView } from "../../src/modules/auction/auction.types";
import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";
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
const TENANT_ID = "org-reciclagem";
const OFF_MESSAGE = "A reciclagem direta está desativada. O veículo continua no pátio.";
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

type Outcome = ServerAuctionView["attempts"][number]["outcome"];
/** `deserted` rodadas sem lance, cada uma com edital; `edicts` acrescenta editais além delas. */
function view(status: ServerAuctionView["status"], deserted = 0, edicts = deserted): ServerAuctionView {
  const base = { tenantId: TENANT_ID, processId: "proc-1", createdAt: at, updatedAt: at };
  return {
    attempts: Array.from({ length: deserted }, (_, index) => ({ ...base, id: `at-${index + 1}`, roundNumber: index + 1, outcome: "DESERTED" as Outcome })),
    edicts: Array.from({ length: edicts }, (_, index) => ({
      ...base, id: `ed-${index + 1}`, roundNumber: index + 1, classification: "CONSERVED" as const, edictReference: `ED-${index + 1}`,
      publishedAt: at, businessDays: 15, status: index < deserted ? ("CLOSED" as const) : ("DESIGNATED" as const),
    })),
    strikeCount: deserted, maxAttempts: 2, status, resalePending: false, custodySeq: 4, closeBlockedReason: null,
  };
}

const ADMIN = ROLE_PERMISSIONS.tenant_admin;
const OPERATOR = ROLE_PERMISSIONS.legacy_yard_operator;
const READER = ROLE_PERMISSIONS.legacy_consultation;

type Recycling = boolean | "ausente";
async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function withPanel(auction: ServerAuctionView, permissions: readonly string[], recycling: Recycling, work: (container: MiniDomNode) => Promise<void> | void, internalConduct = true): Promise<void> {
  dom.storage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: TENANT_ID, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant",
  }));
  const headers = { "content-type": "application/json" };
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") !== "GET") {
      return new Response(JSON.stringify({ error: { code: "AUCTION_GUARD_FAILED", reason: "direct_recycling_disabled", message: "recusado" } }), { status: 409, headers });
    }
    const body = toAuctionViewDto(auction, false, recycling === true, internalConduct);
    if (recycling === "ausente") delete (body.data as { directRecyclingEnabled?: boolean }).directRecyclingEnabled; // servidor anterior à troca
    return new Response(JSON.stringify(body), { status: 200, headers });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const process = {
    id: "proc-1", vehiclePlate: "ABC1D23", vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1", status: auction.status,
    statusLabel: "Situação", enteredAt: at.toISOString(), frozenAt: null, originAuthority: "Autoridade municipal", custodySeqHead: 4,
    createdAt: at.toISOString(), updatedAt: at.toISOString(), vehicleChassis: null, vehicleRenavam: null, vehicleBrand: "Fiat", vehicleModel: "Uno",
    vehicleColor: null, vehicleYear: null, unidentifiedReason: null, originAgentName: null, authorityCaseNumber: null, incidentReportNumber: null,
    legalBasis: null, serviceOrderId: null, custodyHashHead: null,
  };
  const panel = h(AuctionPanel, { process, context: { tenantId: TENANT_ID, branchId: "fil-1", permissions: [...permissions] }, onDone() {} });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  try {
    await work(container);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const buttons = (container: MiniDomNode) =>
  elements(container, (el) => el.localName === "button").map((el) => (el.getAttribute("aria-label") ?? text(el)).trim());
async function press(container: MiniDomNode, name: string) {
  const target = elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? text(el)).trim() === name)[0];
  assert.ok(target, `botão ${name} em ${buttons(container).join(" | ")}`);
  await act(async () => (propsOf(target).onClick as () => void)());
  await settle();
}
const recyclingButtons = (container: MiniDomNode) => buttons(container).filter((name) => /recicla/i.test(name));

test("a tela nao oferece reciclar e diz o que fazer", async () => {
  for (const recycling of [false, "ausente"] as const) {
    const label = `campo ${String(recycling)}`;
    // Em custódia, como Administrador: só o caminho do leilão.
    await withPanel(view("ACTIVE_CUSTODY"), ADMIN, recycling, (container) => {
      assert.deepEqual(recyclingButtons(container), [], label);
      assert.ok(buttons(container).includes("Marcar elegível a leilão"), label);
      assert.doesNotMatch(text(container), /recicl/i, `${label}: nem o texto oferece reciclar`);
    });
    // Apto a leilão com duas rodadas sem lance, como Administrador.
    await withPanel(view("AUCTION_ELIGIBLE", 2), ADMIN, recycling, (container) => {
      const seen = text(container);
      assert.deepEqual(recyclingButtons(container), [], label);
      for (const name of ["Registrar edital", "Retirar do leilão (quitado)"]) assert.ok(buttons(container).includes(name), `${label}: ${name}`);
      assert.doesNotMatch(seen, /Reciclagem a sucata|IRREVERS/, `${label}: o cartão da sucata não aparece`);
      assert.ok(seen.includes("Duas rodadas sem lance"), label);
      assert.ok(seen.includes("A reciclagem está desativada."), label);
      assert.match(seen, /Registre o edital de uma nova rodada/);
      assert.match(seen, /só segue com o veículo classificado como Conservado\. Se ele for sucata, continua no pátio\./, "não induz a chamar sucata de conservada");
      assert.match(seen, /Se tudo foi pago, retire o veículo do leilão\./);
      assert.doesNotMatch(seen, /tenant|direct_|scrap/i, "sem termo técnico");
    });
  }

  // O Operador registra o edital, mas não retira o quitado: a frase manda pedir a quem pode.
  await withPanel(view("AUCTION_ELIGIBLE", 2), OPERATOR, false, (container) => {
    const seen = text(container);
    assert.deepEqual(recyclingButtons(container), []);
    assert.deepEqual([buttons(container).includes("Registrar edital"), buttons(container).includes("Retirar do leilão (quitado)")], [true, false]);
    assert.match(seen, /Registre o edital de uma nova rodada/);
    assert.match(seen, /Se tudo foi pago, peça ao Supervisor para retirar o veículo do leilão\./);
    assert.doesNotMatch(seen, /Se tudo foi pago, retire/);
  });
  // Quem só lê não é mandado fazer o que não pode.
  await withPanel(view("AUCTION_ELIGIBLE", 2), READER, false, (container) => {
    const seen = text(container);
    assert.deepEqual(recyclingButtons(container), []);
    assert.ok(seen.includes("A reciclagem está desativada. O veículo continua no pátio."));
    assert.doesNotMatch(seen, /Registre o edital de uma nova rodada/);
    assert.match(seen, /peça ao Supervisor/);
  });

  // A frase é só para quem está parado: com uma rodada sem lance, ou com o edital da nova rodada registrado, não aparece.
  for (const [label, auction] of [["uma rodada", view("AUCTION_ELIGIBLE", 1)], ["edital da 3ª rodada", view("AUCTION_ELIGIBLE", 2, 3)]] as const) {
    await withPanel(auction, ADMIN, false, (container) => {
      assert.doesNotMatch(text(container), /rodadas sem lance|reciclagem está desativada/, label);
      assert.deepEqual(recyclingButtons(container), [], label);
    });
  }

  // Ligada no servidor, a tela de antes volta inteira; e a recusa de uma tela aberta antes da troca sai em português.
  await withPanel(view("AUCTION_ELIGIBLE", 2), ADMIN, true, (container) => {
    assert.deepEqual(recyclingButtons(container), ["Reciclar a sucata"]);
    assert.doesNotMatch(text(container), /reciclagem está desativada/);
  });
  await withPanel(view("ACTIVE_CUSTODY"), ADMIN, true, async (container) => {
    assert.deepEqual(recyclingButtons(container), ["Reciclar por inservibilidade"]);
    assert.match(text(container), /recicle diretamente um bem inservível/);
    await press(container, "Reciclar por inservibilidade");
    const [reason] = elements(dom.doc.body, (el) => el.localName === "textarea");
    await act(async () => (propsOf(reason!).onChange as (event: unknown) => void)({ target: { value: "Laudo" } }));
    const [form] = elements(dom.doc.body, (el) => el.localName === "form");
    await act(async () => (propsOf(form!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
    assert.ok(text(container).includes(OFF_MESSAGE), text(container));
  });
  assert.equal(auctionActionErrorMessage("direct_recycling_disabled", 409), OFF_MESSAGE);
});

test("C-48: com a condução desligada, quem tem a permissão lê o motivo certo, e nenhum botão aparece", async () => {
  const cases = [
    [ADMIN, false, "A condução do leilão é externa.", []],
    [READER, false, "Você não tem permissão para conduzir o leilão deste processo.", []],
    [READER, true, "Você não tem permissão para conduzir o leilão deste processo.", []],
  ] as const;
  for (const [permissions, internalConduct, message, expected] of cases) {
    await withPanel(view("ACTIVE_CUSTODY"), permissions, false, (container) => {
      const seen = text(container);
      assert.ok(seen.includes(message), seen);
      assert.equal(seen.includes("A condução do leilão é externa."), message.startsWith("A condução"));
      assert.equal(seen.includes("Você não tem permissão"), message.startsWith("Você"));
      assert.deepEqual(buttons(container), expected);
    }, internalConduct);
  }
});
