// B-LEG-M02-12 (12d) — escolher o transportador da autorização de transporte: a folha montada de verdade, com o fetch como
// único dublê (receita de `patios-documentos-saida-live.test.tsx`). Todos os dados são fictícios.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { toImpoundDocumentDto, toImpoundDocumentListDto } from "../../src/modules/impound/impound.document.dto";
import type { ImpoundDocumentType, ImpoundProcessDocument } from "../../src/modules/impound/impound.document.types";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

let objectUrlSeq = 0;
const urlStatics = URL as unknown as { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void };
urlStatics.createObjectURL = () => {
  objectUrlSeq += 1;
  return `blob:logo-${objectUrlSeq}`;
};
urlStatics.revokeObjectURL = () => undefined;

// Decodificação do logo sob controle do teste (sem relógio): com o portão fechado, `decode()` espera.
type Gate = { promise: Promise<void>; open: () => void };
let decodeGate: Gate | null = null;
function holdDecode(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  decodeGate = { promise, open };
  return decodeGate;
}
class ControlledImage {
  src = "";
  decode(): Promise<void> {
    return decodeGate ? decodeGate.promise : Promise.resolve();
  }
}
(globalThis as unknown as { Image: unknown }).Image = ControlledImage;

// Linha do tempo: cada chamada de rede e cada `window.print()`, na ordem em que aconteceram.
let timeline: string[] = [];
/** O que estava na folha no instante de cada `window.print()`. */
let printedSheets: string[] = [];
let printWasArmed = false;
(dom.win as unknown as { print: () => void }).print = () => {
  timeline.push("PRINT");
  printWasArmed = dom.doc.body.getAttribute("data-imprimindo-termo") !== null;
  printedSheets.push(elements(dom.doc.body, (el) => el.getAttribute("data-exit-folha") !== null).map((el) => text(el)).join("|"));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ExitDocumentPrint } = await import("../src/modules/patios/processes/components/documents/ExitDocumentPrint");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

const settle = async () => {
  for (let step = 0; step < 10; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/exit-documents.json", import.meta.url), "utf8")) as {
  casos: { exemplo: { payload: Record<string, unknown> } };
};

// ================================================ Arnês ================================================

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const byAria = (root: MiniDomNode, label: string) => all(root, (el) => el.getAttribute("aria-label") === label)[0];
const buttonByText = (root: MiniDomNode, label: string) => all(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const isDisabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
const sheets = (root: MiniDomNode) => all(root, (el) => el.getAttribute("data-exit-folha") !== null);

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}


// ================================================ Arnês ================================================

const PID = "550e8400-e29b-41d4-a716-446655440000";
const OUTRO = "660e8400-e29b-41d4-a716-446655440000";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

const person = (partyId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id: `papel-${partyId}`, processId: PID, partyId, role: "TRANSPORTER", endedAt: null,
  snapshot: { displayName: name, document: null },
  party: { displayName: name, document: "********901", isActive: true, kinds: ["AUTHORIZED_TRANSPORTER"] },
  ...extra,
});
const ALFA = person("party-alfa", "Guincho Alfa");
const BETA = person("party-beta", "Guincho Beta");

type Server = {
  /** Quantos transportadores autorizados o servidor enxerga (decide a recusa sem escolha). */
  authorized: number;
  people?: unknown[] | number;
  /** Recusa da emissão COM escolha: [status, reason]; "network" derruba a rede. */
  chosen?: [number, string] | "network";
  issued?: boolean;
};

let bodies: { documentId?: string; partyId?: string }[] = [];
let gate: Promise<void> | null = null;
function hold(): () => void {
  let open!: () => void;
  gate = new Promise<void>((resolve) => (open = resolve));
  return () => {
    gate = null;
    open();
  };
}

function documentFields(processId: string) {
  const data = JSON.parse(JSON.stringify(FIX.casos.exemplo.payload)) as Record<string, any>;
  data.documentType = "TRANSPORT_AUTHORIZATION";
  data.process.id = processId;
  return data;
}
const row = (processId: string) => ({ documentId: `doc-${processId}`, documentType: "TRANSPORT_AUTHORIZATION", issuedAt: "2026-12-20T15:00:00.000Z", payload: { documentFields: documentFields(processId) } });

function installFetch(server: Server) {
  timeline = [];
  printedSheets = [];
  bodies = [];
  gate = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`).pathname;
    const processId = path.split("/")[2];
    timeline.push(`${method} ${path}`);
    if (/\/logo$/.test(path)) return apiError(404, "logo_error");
    if (path.endsWith("/parties")) {
      const people = server.people ?? [ALFA, BETA];
      return typeof people === "number" ? apiError(people, "permission_required") : json(200, { data: people });
    }
    if (method === "GET" && path.endsWith("/documents")) return json(200, { items: server.issued ? [{ ...row(processId), payload: null }] : [] });
    if (method === "GET") return json(200, { data: documentFields(processId) });
    const body = JSON.parse(String(init?.body)) as { documentId?: string; partyId?: string };
    bodies.push(body);
    if (gate) await gate;
    if (!body.documentId) {
      if (!body.partyId && server.authorized === 0) return apiError(422, "transporter_not_authorized");
      if (!body.partyId && server.authorized > 1) return apiError(422, "transporter_choice_required");
      if (body.partyId && server.chosen === "network") throw new TypeError("rede caiu");
      if (body.partyId && server.chosen) return apiError(...(server.chosen as [number, string]));
    }
    return json(201, {
      data: {
        document: row(processId),
        print: { id: "print-1", processId, documentType: "TRANSPORT_AUTHORIZATION", documentTypeLabel: "Autorização de transporte", withPersonalData: false, printedBy: "u", printedAt: "2026-12-20T15:00:00.000Z" },
      },
    });
  }) as typeof fetch;
}

const CONTEXT = { tenantId: "ten-a" };
const view = (processId = PID, context: { tenantId: string } = CONTEXT, onClose: () => void = () => undefined) =>
  h(ExitDocumentPrint, { processId, documentType: "TRANSPORT_AUTHORIZATION" as never, canVersionTransport: true, context, onClose });

async function open(server: Server) {
  installFetch(server);
  const mounted = await mount(view());
  await settle();
  return mounted;
}
const emit = (root: MiniDomNode) => press(byAria(root, "Emitir e imprimir autorização de transporte"), "Emitir e imprimir");
const dialog = (root: MiniDomNode) => byAria(root, "Escolher o transportador");
const radios = (root: MiniDomNode) => all(root, (el) => el.localName === "input" && propsOf(el).type === "radio");
const printChosen = (root: MiniDomNode) => all(dialog(root)!, (el) => el.localName === "button" && text(el).trim() === "Imprimir")[0];
async function choose(root: MiniDomNode, index: number) {
  await act(async () => (propsOf(radios(root)[index]).onChange as () => void)());
}
const parties = () => timeline.filter((entry) => entry.endsWith("/parties")).length;
const prints = () => timeline.filter((entry) => entry === "PRINT").length;

test("um transportador: imprime direto, sem janela nem lista de pessoas", async () => {
  const v = await open({ authorized: 1 });
  await emit(v.container);
  assert.equal(dialog(v.container), undefined);
  assert.equal(parties(), 0);
  assert.deepEqual(bodies, [{}]);
  assert.equal(prints(), 1);
  await v.unmount();
});

test("nenhum transportador: mensagem com o que falta no cadastro, sem janela e sem papel", async () => {
  const v = await open({ authorized: 0 });
  await emit(v.container);
  assert.match(text(v.container), /Falta um transportador autorizado neste processo\..*autorização de transporte dentro da validade/);
  assert.equal(dialog(v.container), undefined);
  assert.equal(prints(), 0);
  await v.unmount();
});

test("dois: escolhe pelo rádio, manda só o transportador escolhido e imprime", async () => {
  const outros = [
    person("party-dono", "Dono", { role: "OWNER" }),
    person("party-saiu", "Saiu", { endedAt: "2026-12-01T00:00:00.000Z" }),
    person("party-inativo", "Inativo", { party: { displayName: "Inativo", isActive: false, kinds: ["AUTHORIZED_TRANSPORTER"] } }),
    person("party-sem-marca", "Sem marca", { party: { displayName: "Sem marca", isActive: true, kinds: [] } }),
    person("party-alheio", "Alheio", { processId: OUTRO }),
  ];
  const v = await open({ authorized: 2, people: [ALFA, BETA, BETA, ...outros] });
  await emit(v.container);
  assert.ok(dialog(v.container), "janela aberta");
  assert.match(dialog(v.container)!.getAttribute("class") ?? "", /ui-modal--lg/, "paisagem");
  assert.equal(radios(v.container).length, 2, "só transportadores ativos deste processo, sem repetir");
  assert.match(text(dialog(v.container)!), /Guincho Alfa — \*{8}901.*Guincho Beta/, "documento como o servidor mandou");
  assert.equal(dom.doc.activeElement, radios(v.container)[0], "foco na primeira opção");
  assert.equal(isDisabled(printChosen(v.container)), true, "sem escolha não imprime");
  assert.equal(prints(), 0);
  assert.equal(text(v.container).includes("A impressão não foi registrada"), false);
  await choose(v.container, 1);
  await press(printChosen(v.container), "Imprimir escolhido");
  assert.deepEqual(bodies, [{}, { partyId: "party-beta" }]);
  assert.equal(prints(), 1);
  assert.equal(dialog(v.container), undefined);

  // Reimpressão do retrato guardado: não pergunta de novo.
  await press(byAria(v.container, "Imprimir autorização de transporte"), "Reimprimir");
  assert.deepEqual(bodies[2], { documentId: `doc-${PID}` });
  assert.equal(dialog(v.container), undefined);
  assert.equal(prints(), 2);
  await v.unmount();
});

test("emitir de novo com retrato guardado: pergunta e manda o escolhido, não o documento antigo", async () => {
  const v = await open({ authorized: 2, issued: false });
  await emit(v.container);
  await choose(v.container, 0);
  await press(printChosen(v.container), "Imprimir escolhido");
  await press(byAria(v.container, "Emitir de novo autorização de transporte"), "Emitir de novo");
  assert.ok(dialog(v.container));
  await choose(v.container, 1);
  await press(printChosen(v.container), "Imprimir escolhido");
  assert.deepEqual(bodies.slice(2), [{}, { partyId: "party-beta" }]);
  await v.unmount();
});

test("403 na lista de transportadores: acesso não permitido, sem Imprimir", async () => {
  const v = await open({ authorized: 2, people: 403 });
  await emit(v.container);
  assert.match(text(dialog(v.container)!), /Acesso não permitido/);
  assert.equal(printChosen(v.container), undefined);
  await v.unmount();
});

test("lista vazia na janela: diz o que falta no cadastro", async () => {
  const v = await open({ authorized: 2, people: [] });
  await emit(v.container);
  assert.match(text(dialog(v.container)!), /Nenhum transportador autorizado neste processo/);
  assert.equal(printChosen(v.container), undefined);
  await v.unmount();
});

test("403 e 409 na emissão escolhida: recusa na janela, nada impresso, dá para trocar", async () => {
  for (const [status, reason, notice] of [
    [403, "permission_required", /O seu perfil não pode emitir este documento/],
    [409, "transport_authorization_ambiguous", /Há mais de uma autorização vigente/],
    [422, "transporter_not_authorized", /O transportador escolhido não tem autorização/],
  ] as const) {
    const v = await open({ authorized: 2, chosen: [status, reason] });
    await emit(v.container);
    await choose(v.container, 0);
    await press(printChosen(v.container), "Imprimir escolhido");
    assert.match(text(dialog(v.container)!), notice, reason);
    assert.equal(isDisabled(printChosen(v.container)), false, `${reason}: pode tentar outro`);
    assert.equal(prints(), 0);
    await v.unmount();
  }
});

test("rede cai na emissão escolhida: a janela fecha, a folha avisa e relê", async () => {
  const v = await open({ authorized: 2, chosen: "network" });
  await emit(v.container);
  await choose(v.container, 0);
  const reads = () => timeline.filter((entry) => entry === `GET /impound-processes/${PID}/documents`).length;
  const before = reads();
  await press(printChosen(v.container), "Imprimir escolhido");
  assert.equal(dialog(v.container), undefined);
  assert.match(text(v.container), /A impressão não foi registrada/);
  assert.equal(reads(), before + 1);
  assert.equal(prints(), 0);
  await v.unmount();
});

test("Escape fecha a janela sem emitir; durante a emissão não fecha", async () => {
  const escape = async () => {
    await act(async () => {
      (dom.win as unknown as { dispatchEvent: (event: unknown) => void }).dispatchEvent({ type: "keydown", key: "Escape" });
    });
    await settle();
  };
  let closed = 0;
  installFetch({ authorized: 2 });
  const v = await mount(view(PID, CONTEXT, () => (closed += 1)));
  await settle();
  await emit(v.container);
  await escape();
  assert.equal(dialog(v.container), undefined);
  assert.equal(closed, 0, "a folha continua");
  assert.equal(bodies.length, 1);

  await emit(v.container);
  await choose(v.container, 0);
  const release = hold();
  await press(printChosen(v.container), "Imprimir escolhido");
  await escape();
  assert.ok(dialog(v.container), "emitindo: não fecha");
  release();
  await settle();
  assert.equal(prints(), 1);
  await v.unmount();
});

test("duplo clique não emite duas vezes", async () => {
  const twice = async (el: MiniDomElement) => {
    const click = propsOf(el).onClick as () => void;
    await act(async () => {
      click();
      click();
    });
    await settle();
  };
  const v = await open({ authorized: 2 });
  await twice(byAria(v.container, "Emitir e imprimir autorização de transporte")!);
  assert.equal(bodies.length, 1, "um pedido sem escolha");
  await choose(v.container, 0);
  await twice(printChosen(v.container)!);
  assert.equal(bodies.length, 2, "um pedido com a escolha");
  assert.equal(prints(), 1);
  await v.unmount();
});

for (const [what, processId, context] of [
  ["processo", OUTRO, CONTEXT],
  ["organização", PID, { tenantId: "ten-b" }],
] as const) {
  test(`troca de ${what}: a resposta atrasada é descartada`, async () => {
    installFetch({ authorized: 2 });
    let root!: { render: (node: unknown) => void; unmount: () => void };
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    root = createRoot(container as unknown as Element) as never;
    await act(async () => root.render(view()));
    await settle();
    await emit(container);
    await choose(container, 0);
    const release = hold();
    await press(printChosen(container), "Imprimir escolhido");
    await act(async () => root.render(view(processId, context)));
    await settle();
    release();
    await settle();
    assert.equal(prints(), 0, "o retrato do anterior não vai para o papel");
    assert.equal(dialog(container), undefined);
    assert.equal(byAria(container, "Emitir de novo autorização de transporte"), undefined, "nada do anterior na folha");
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  });
}

test("T-12D-03 — reimprime a versão selecionada, mesmo com uma versão posterior", async () => {
  installFetch({ authorized: 1, issued: true });
  const baseFetch = globalThis.fetch;
  let returnedVersion: number | undefined;
  globalThis.fetch = async (input, init) => {
    if (init?.method !== "POST") {
      if (String(input).endsWith("/documents")) {
        const { payload: _payload, ...metadata } = row(PID);
        return json(200, { items: [
          { ...metadata, version: 2, issuedAt: "2026-12-21T15:00:00.000Z" },
          { ...metadata, version: 1 },
        ] });
      }
      return baseFetch(input, init);
    }
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    const version = returnedVersion ?? body.version ?? 2;
    const raw = row(PID);
    const fields = raw.payload.documentFields;
    fields.process.vehiclePlate = version === 1 ? "ANT1A11" : "NOV2B22";
    return json(201, { data: {
      document: { ...raw, version },
      qrCode: "codigo-opaco-da-fixture",
      print: { id: "print-historico", processId: PID, documentType: "TRANSPORT_AUTHORIZATION", printedBy: "u" },
    } });
  };
  const mounted = await mount(h(ExitDocumentPrint, {
    processId: PID,
    documentType: "TRANSPORT_AUTHORIZATION",
    context: CONTEXT,
    canVersionTransport: true,
    initialDocumentId: `doc-${PID}`,
    ...{ initialDocumentVersion: 1 },
    onClose: () => undefined,
  }));
  try {
    await settle();
    await press(byAria(mounted.container, "Imprimir autorização de transporte"), "Reimprimir a versão 1");
    assert.deepEqual(bodies, [{ documentId: `doc-${PID}`, version: 1 }]);
    assert.equal(prints(), 1);
    assert.match(printedSheets[0], /ANT1A11/);
    assert.match(printedSheets[0], /Versão 1/);
    assert.equal(printWasArmed, true, "o papel só fica disponível durante a impressão registrada");
    assert.equal(dom.doc.body.getAttribute("data-imprimindo-termo"), null);
    assert.ok(byAria(mounted.container, "Código da autorização de transporte"));
    assert.doesNotMatch(printedSheets[0], /codigo-opaco-da-fixture/);
    assert.doesNotMatch(printedSheets[0], /NOV2B22/);
    returnedVersion = 2;
    await press(byAria(mounted.container, "Imprimir autorização de transporte"), "Resposta com outra versão");
    assert.equal(prints(), 1, "uma resposta de outra versão não imprime");
    assert.match(text(mounted.container), /Não foi possível confirmar a impressão/);
  } finally {
    await mounted.unmount();
    globalThis.fetch = baseFetch;
  }
});
