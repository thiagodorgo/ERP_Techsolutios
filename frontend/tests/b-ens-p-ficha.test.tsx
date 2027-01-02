import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";
import { fixtureMenuResponse } from "./helpers/fixture-menu";

// A ficha para quem cuida do veículo: pátio e vaga vêm no próprio processo, a entrada só informada aparece com esse nome,
// o que foi gravado é dito, e a conferência da custódia não se repete à toa. Rede dublada no contrato do servidor.
process.env.TZ = "America/Sao_Paulo";
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

type Json = Record<string, any>;
const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const TENANT_ID = "org-ficha";
const ID = "proc-ficha-1";
// O Operador de Pátio não lê o cadastro de Pátios nem o de tipos de veículo.
const OPERATOR = ["impound:read", "impound:allocate", "impound:transition"];
const AT = "2027-01-02T14:37:00.000Z";

type Server = { process: Json; inspection: Json | null; release: Json | null; transitions: Json[]; holds: Json[]; calls: string[] };

const base = (over: Json = {}): Json => ({
  id: ID, vehiclePlate: "ABC1D23", vehicleUnidentified: false, yardId: "patio-1", yardName: "Pátio Norte", vehicleTypeId: "tipo-1", vehicleTypeName: "Automóvel",
  currentSpot: { id: "vaga-1", code: "A-01" }, profileId: "perfil-1", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: AT, originAuthority: "Polícia Militar",
  originAgentName: "Agente de Teste", custodySeqHead: 7, custodyHashHead: "a".repeat(64), legalRestrictions: [], restrictionAlerts: [], createdAt: AT, updatedAt: AT, ...over,
});

async function onScreen(
  options: { process?: Json; permissions?: readonly string[]; inspection?: Json; release?: Json },
  run: (view: { server: Server; root: MiniDomElement; shown: () => string; button: (label: string) => MiniDomElement | undefined; press: (label: string) => Promise<void>; tick: () => Promise<void> }) => Promise<void>,
) {
  const server: Server = { process: options.process ?? base(), inspection: options.inspection ?? null, release: options.release ?? null, transitions: [], holds: [], calls: [] };
  const permissions = options.permissions ?? OPERATOR;
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const navigation = fixtureMenuResponse(input);
    if (navigation) return navigation;
    const path = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : {};
    server.calls.push(method === "GET" ? path : `${method} ${path}`);
    const route = `/impound-processes/${ID}`;
    if (path === route) return json(200, { data: server.process });
    if (path === `${route}/verify`) return json(200, { data: { processId: ID, valid: true, eventCount: server.process.custodySeqHead, headHash: server.process.custodyHashHead, brokenAt: null, checkedAt: AT } });
    if (path === `${route}/inspection`) return server.inspection ? json(200, { data: server.inspection }) : json(404, { error: { reason: "inspection_not_found" } });
    if (path === `${route}/release`) return server.release ? json(200, server.release) : json(404, { error: { reason: "release_not_found" } });
    if (path === `${route}/transitions`) {
      server.transitions.push(body);
      server.process = { ...server.process, status: body.to, enteredAt: AT, custodySeqHead: server.process.custodySeqHead + 1, custodyHashHead: "b".repeat(64) };
      return json(200, { data: server.process });
    }
    if (path === `${route}/hold` || path === `${route}/holds`) {
      server.holds.push(body);
      return json(200, { data: server.process });
    }
    if (path === `${route}/yard-checklist-comparison`) return json(200, { data: { state: "missing_entry", entryRunId: null, exitRunId: null, differences: [], acknowledgementStatus: "not_required", exitProofStatus: "missing_exit" } });
    if (path === "/yards" || path.startsWith("/yards/") || path === "/vehicle-types") return json(403, { error: { code: "FORBIDDEN" } });
    return json(200, { items: [], data: [] });
  }) as typeof fetch;
  dom.intervals.length = 0;
  const root = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const app = createRoot(root as unknown as Element);
  await act(async () => app.render(
    h(MemoryRouter, { initialEntries: [`/patios/processos/${ID}`] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
      h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) }))))))));
  await settle();
  if (await abrirTodas(root, act)) await settle();
  const button = (label: string) => elements(dom.doc.body, (el) => el.localName === "button" && text(el).trim() === label)[0];
  try {
    await run({
      server, root, button,
      shown: () => text(dom.doc.body).replace(/\s+/g, " "),
      press: async (label) => {
        const found = button(label);
        assert.ok(found, `botão ${label} em: ${text(dom.doc.body).slice(0, 900)}`);
        assert.ok(!propsOf(found).disabled, `${label} habilitado`);
        await act(async () => found.click());
        await settle();
      },
      tick: async () => {
        await act(async () => { for (const refresh of [...dom.intervals]) refresh.fn?.(); });
        await settle();
      },
    });
  } finally {
    await act(async () => app.unmount());
    dom.doc.body.removeChild(root);
  }
}

const isPrimary = (el: MiniDomElement | undefined) => /ui-button--primary/.test(el?.getAttribute("class") ?? "");

test("P1: o Operador de Pátio vê o pátio, o tipo e a vaga pelo processo, e pode mover", async () => {
  await onScreen({}, async ({ server, shown, button, press }) => {
    assert.match(shown(), /Pátio Norte · Vaga A-01/);
    assert.match(shown(), /Tipo de veículoAutomóvel/);
    assert.ok(button("Mover vaga"));
    assert.ok(!button("Mover vaga")!.hasAttribute("disabled"));
    assert.ok(!button("Alocar vaga"));
    assert.deepEqual(server.calls.filter((path) => path.startsWith("/yards") || path === "/vehicle-types"), [], "não pede o que lhe é recusado");
    await press("Mover vaga");
    assert.ok(elements(dom.doc.body, (el) => el.getAttribute("role") === "dialog").some((el) => /vaga/i.test(text(el))));
  });
});

test("P1: 'sem vaga' é resposta do servidor; vaga que não veio é dita como não lida", async () => {
  await onScreen({ process: base({ currentSpot: null }) }, async ({ shown, button }) => {
    assert.match(shown(), /Pátio Norte · Sem vaga alocada/);
    assert.ok(isPrimary(button("Alocar vaga")));
  });
  const unread = base();
  delete unread.currentSpot;
  await onScreen({ process: unread, permissions: [...OPERATOR, "yard:read"] }, async ({ shown, button }) => {
    assert.match(shown(), /Não foi possível ler a vaga/);
    assert.doesNotMatch(shown(), /Sem vaga alocada/);
    assert.ok(!button("Alocar vaga") && !button("Mover vaga"));
  });
});

test("P7: entrada só informada aparece com esse nome e não conta dias", async () => {
  await onScreen({ process: base({ status: "IN_REMOVAL", enteredAt: null, declaredEnteredAt: AT, currentSpot: null }) }, async ({ root, shown }) => {
    assert.match(shown(), /Entrada · Informada: 02\/01 11:37, confirma na chegada/);
    const days = elements(root, (el) => el.getAttribute("aria-label") === "Dias no pátio")[0]!;
    assert.match(text(days), /—/);
    assert.doesNotMatch(text(days), /\d+ dia/);
  });
  await onScreen({ process: base({ status: "CANCELLED", enteredAt: null, declaredEnteredAt: AT }) }, async ({ shown }) => assert.doesNotMatch(shown(), /confirma na chegada/));
});

test("P13 e P16: a chegada gravada é dita, e o histórico acompanha a situação do topo", async () => {
  await onScreen({ process: base({ status: "IN_REMOVAL", statusLabel: "Em remoção", enteredAt: null, currentSpot: null }) }, async ({ server, shown, press }) => {
    const readings = () => server.calls.filter((path) => path.endsWith("/custody-history")).length;
    const before = readings();
    assert.ok(before >= 1, "o histórico foi aberto");
    assert.doesNotMatch(shown(), /Chegada registrada/);
    await press("Registrar chegada ao pátio");
    assert.equal(server.transitions[0]?.to, "RECEPTION");
    assert.match(shown(), /Chegada registrada\./);
    assert.ok(readings() > before, "o histórico foi relido depois da gravação");
  });
});

test("P14: a volta automática não refaz a conferência; a gravação refaz; o selo diz de quando ela é", async () => {
  await onScreen({}, async ({ server, shown, tick }) => {
    const verified = () => server.calls.filter((path) => path.endsWith("/verify")).length;
    const details = () => server.calls.filter((path) => path === `/impound-processes/${ID}`).length;
    assert.equal(verified(), 1, "a abertura confere");
    assert.match(shown(), /Conferida em 02\/01\/2027/);
    const read = details();
    await tick();
    assert.ok(details() > read, "a volta automática relê a ficha");
    assert.equal(verified(), 1, "sem gravação nova, não confere de novo");
    server.process = { ...server.process, custodySeqHead: 8, custodyHashHead: "c".repeat(64) };
    await tick();
    assert.equal(verified(), 2, "a custódia andou: confere");
  });
  await onScreen({ process: base({ status: "IN_REMOVAL", enteredAt: null, currentSpot: null }) }, async ({ server, press }) => {
    const verified = () => server.calls.filter((path) => path.endsWith("/verify")).length;
    await press("Registrar chegada ao pátio");
    assert.ok(verified() >= 2, "gravar confere de novo");
  });
});

test("P15: com a saída autorizada, Alocar vaga deixa de ser o botão principal; o cartão diz Ofícios recebidos", async () => {
  const release = { data: { id: "lib-1", processId: ID, kind: "OWNER", status: "AUTHORIZED" }, checks: [] };
  await onScreen({ process: base({ currentSpot: null, status: "RELEASE_IN_PROGRESS" }), release }, async ({ shown, button }) => {
    assert.ok(button("Alocar vaga"));
    assert.ok(!isPrimary(button("Alocar vaga")));
    assert.match(shown(), /Ofícios recebidos/);
    assert.doesNotMatch(shown(), /Documentos recebidos/);
  });
});

test("P8 e P17: a autoridade aparece em Órgão / agente, e a tela não fala de servidor nem de transição de estado", async () => {
  const inspection = {
    inspection: { id: "v-1", processId: ID, inspectedAt: AT, completedAt: AT, signatureStatus: "SIGNED", agentName: null },
    photos: [
      { id: "f-1", downloadPath: "/x/f-1", stage: "ENTRY", position: "FRONT", status: "stored", createdAt: AT },
      { id: "f-2", downloadPath: "/x/f-2", stage: "ENTRY", position: "FRONT", status: "stored", createdAt: AT },
      { id: "f-3", downloadPath: "/x/f-3", stage: "ENTRY", position: "ROOF", status: "invalidated", createdAt: AT },
    ],
    requiredSets: ["FRONT", "ROOF"], complete: false, stages: [],
    positions: [{ stage: "ENTRY", code: "FRONT", label: "Frente do veículo", howTo: "x", recommended: false }, { stage: "ENTRY", code: "ROOF", label: "Teto", howTo: "x", recommended: false }],
  };
  const release = { data: { id: "lib-1", processId: ID, kind: "OWNER", status: "AUTHORIZED" }, checks: [{ id: "c-1", code: "YARD_EXIT_INSPECTION", required: true, ok: false, message: "x" }] };
  await onScreen({ inspection, release, permissions: ["impound:read", "checklist_runs:read"] }, async ({ shown }) => {
    assert.match(shown(), /Órgão \/ agentePolícia Militar · Agente de Teste/);
    assert.match(shown(), /Frente do veículo: 2 fotos/);
    assert.match(shown(), /Teto: sem foto/, "a foto invalidada não conta");
    assert.match(shown(), /Falta a vistoria de saída/);
    assert.match(shown(), /Situação do veículo/);
    assert.match(shown(), /Você não pode mudar a situação do veículo\./);
    assert.doesNotMatch(shown(), /Agente da vistoria/, "sem o nome, o campo não aparece");
    assert.doesNotMatch(shown(), /Sem dado do servidor|Transição de estado|\(t0\)|estado atual do processo/);
  });
});

test("P18: bloquear pede confirmação; cancelar não grava", async () => {
  await onScreen({ permissions: ["impound:read", "impound:hold"] }, async ({ server, root, shown, press }) => {
    const foundation = elements(elements(root, (el) => el.getAttribute("data-ato") === "hold" || /Bloquear processo/.test(text(el)))[0]!, (el) => el.localName === "textarea")[0]!;
    await act(async () => (propsOf(foundation).onChange as (event: unknown) => void)({ target: { value: "Ofício 12/2027" } }));
    await press("Bloquear processo");
    assert.match(shown(), /Confirma o bloqueio\?/);
    assert.match(shown(), /Fundamento: Ofício 12\/2027/);
    assert.equal(server.holds.length, 0);
    await press("Cancelar");
    assert.equal(server.holds.length, 0);
    await press("Bloquear processo");
    await press("Confirmar bloqueio");
    assert.equal(server.holds.length, 1);
    assert.equal(server.holds[0]!.foundation, "Ofício 12/2027");
  });
});
