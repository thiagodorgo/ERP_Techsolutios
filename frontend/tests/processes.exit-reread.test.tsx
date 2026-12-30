import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-SAIDA-SEM-AUTORIZACAO — a ficha RELÊ o processo depois do ato e mostra a situação nova: o servidor grava
// `status = "TRANSFERRED_OUT"` (`src/modules/impound/impound-prisma.repository.ts:2454`) e o GET devolve "Transferido"
// (`src/modules/impound/impound.dto.ts:129`). Depois do "Registrar saída", "Registrar saída" e "Alocar vaga" não valem
// mais e somem; a ficha mostra "Transferido". A releitura vem do `onDone` da ficha (`ProcessoDossiePage.tsx`).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-saida";
const PROCESS_ID = "proc-saida-1";
const PERMISSIONS = ["impound:read", "impound:allocate", "yard:read", "impound:transition", "release:approve", "release:process", "charging:read", "screen:impound_charges"];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = () => json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });

function detail(status: "ACTIVE_CUSTODY" | "TRANSFERRED_OUT", statusLabel: string) {
  return {
    data: {
      id: PROCESS_ID,
      vehiclePlate: "SAI1D23",
      vehicleChassis: null,
      vehicleBrand: "Fiat",
      vehicleModel: "Strada",
      vehicleColor: "Branca",
      vehicleYear: 2022,
      vehicleTypeId: null,
      yardId: null,
      profileId: "prof-1",
      branchId: null,
      uopId: null,
      status,
      statusLabel,
      enteredAt: "2026-10-01T12:00:00.000Z",
      frozenAt: null,
      originAuthority: "Departamento de Trânsito",
      legalBasis: null,
      custodySeqHead: 4,
      financialInstitutionId: null,
      financialInstitutionName: null,
      legalRestrictions: [],
      operationalProfile: null,
      vehicleUnidentified: false,
      restrictionAlerts: [],
    },
  };
}

/** Depois do POST …/exits, o processo sai do pátio: a releitura devolve o estado REAL que o servidor grava. */
let exited = false;
/** true = o teste faz a saída por ORDEM JUDICIAL (lista de mandado + POST /judicial-exit); false = outro destino. */
let judicialExit = false;
/** O ato que a leitura da ficha devolve depois da saída; null = ficha sem o campo. */
let persistedExit: Record<string, unknown> | null = null;
const baseCalls: string[] = [];
const posts: string[] = [];
let detailStatus: "ACTIVE_CUSTODY" | "TRANSFERRED_OUT" = "ACTIVE_CUSTODY";
let detailLabel = "Custódia ativa";

function installFetch() {
  baseCalls.length = 0;
  posts.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const path = new URL(`http://x${url}`).pathname;
    const base = `/impound-processes/${PROCESS_ID}`;
    const method = init?.method ?? "GET";
    if (path === base) {
      if (method === "GET") {
        baseCalls.push(url);
        const body = detail(exited ? "TRANSFERRED_OUT" : "ACTIVE_CUSTODY", exited ? "Transferido" : "Custódia ativa");
        const document = { id: "doc-1", documentType: judicialExit ? "mandado" : "oficio", fileName: "guardado.pdf", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: "Pessoa de teste" };
        const exitView = exited ? (persistedExit ? { exitAct: { ...persistedExit, document } } : {}) : { exitDocuments: [document] };
        return json(200, { data: { ...body.data, ...exitView } });
      }
      return notFound();
    }
    if (path === `${base}/exits` && method === "POST") {
      posts.push(url);
      exited = true;
      return json(200, {
        data: {
          id: "saida-1",
          processId: PROCESS_ID,
          kind: "OTHER_DESTINATION",
          destinationType: "AUTHORITY",
          destinationLabel: "Órgão público",
          destinationRef: null,
          destinationYardId: null,
          exitAt: "2026-12-18T12:00:00.000Z",
          recordedAt: "2026-12-18T12:00:01.000Z",
          reason: "Requisição por ofício",
          courtCaseNumber: null,
          courtName: null,
          officerName: null,
          orderReference: null,
          debtOpenAmount: null,
          termDocumentId: null,
          authorizationDocumentKind: "RELEASE_DOCUMENT",
        },
      });
    }
    if (path === `${base}/judicial-exit` && method === "POST") {
      posts.push(url);
      exited = true;
      return json(200, {
        data: {
          id: "saida-1",
          processId: PROCESS_ID,
          kind: "JUDICIAL",
          destinationType: null,
          destinationLabel: null,
          destinationRef: null,
          destinationYardId: null,
          exitAt: "2026-12-18T12:00:00.000Z",
          recordedAt: "2026-12-18T12:00:01.000Z",
          reason: null,
          courtCaseNumber: "0001234-56.2026.8.26.0100",
          courtName: "1ª Vara Cível",
          officerName: "Oficial de teste",
          officerFunctionalId: "MAT-123",
          orderReference: "Mandado 77",
          orderDocumentId: "doc-1",
          debtOpenAmount: null,
          termDocumentId: "doc-termo",
          authorizationDocumentKind: null,
        },
      });
    }
    if (path === `${base}/events` || path === `${base}/received-documents` || path === `${base}/custody-history` || path === `${base}/checklist-runs` || path === `${base}/charge-comments` || path === `${base}/notifications`) {
      return json(200, { items: [] });
    }
    if (path === `${base}/verify`) return json(200, { data: { processId: PROCESS_ID, valid: true, eventCount: 4, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } });
    if (path === `${base}/inspection`) return notFound();
    if (path === `${base}/release`) return notFound();
    if (path === `${base}/charges/statement`) return json(200, { data: { processId: PROCESS_ID, lines: [], total: "150.00", paidTotal: "0.00", balance: "150.00", currency: "BRL" } });
    if (path === `${base}/entry-composition` || path === `${base}/statement` || path === `${base}/charges`) return json(200, { data: { lines: [], balance: null, currency: "BRL" } });
    if (path === "/vehicle-types" || path === "/yards") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return notFound();
  }) as typeof fetch;
}

function seed() {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions: PERMISSIONS, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

async function mount() {
  seed();
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [`/patios/processos/${PROCESS_ID}`] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })),
              h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })))))),
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const field = (container: MiniDomNode, name: string) => elements(container, (el) => el.getAttribute("data-campo") === name)[0];
const byText = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).includes(label));

async function press(el: MiniDomElement | undefined, stopPropagation = false) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo não encontrado");
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  const setter = (onChange ?? propsOf(el.parentNode as never).onChange) as ((ev: unknown) => void) | undefined;
  assert.equal(typeof setter, "function");
  await act(async () => setter!({ target: { value }, currentTarget: { value } }));
  await settle();
}

async function submit(container: MiniDomNode) {
  const form = elements(container, (el) => el.localName === "form" && el.getAttribute("data-modal") === "registrar-saida")[0];
  assert.ok(form, "formulário do modal");
  const onSubmit = propsOf(form!).onSubmit as (ev: unknown) => void;
  await act(async () => onSubmit({ preventDefault() {} }));
  await settle();
}

test("depois da saída, a ficha relê o processo e some o que não vale mais (Registrar saída e Alocar vaga)", async () => {
  exited = false;
  detailStatus = "ACTIVE_CUSTODY";
  detailLabel = "Custódia ativa";
  const { container, unmount } = await mount();
  try {
    // Antes: ficha em custódia, com os dois gestos.
    assert.ok(elements(container, (el) => el.getAttribute("data-acao") === "abrir-saida")[0], "Registrar saída aparece");
    assert.ok(byText(container, "Alocar vaga")[0], "Alocar vaga aparece");
    assert.match(text(container), /Custódia ativa/);

    // Abre o modal e registra a saída.
    await press(elements(container, (el) => el.getAttribute("data-acao") === "abrir-saida")[0]);
    assert.ok(elements(container, (el) => el.getAttribute("data-modal") === "registrar-saida")[0], "o modal abriu");

    const doc = elements(container, (el) => el.getAttribute("data-documento-id") === "doc-1")[0];
    assert.ok(doc, "documento guardado na lista do modal");
    const onChange = propsOf(doc).onChange as ((ev: unknown) => void) | undefined;
    await act(async () => onChange?.({}));
    await settle();
    await type(field(container, "authorityReference"), "Ofício 123/2026");
    await type(field(container, "reason"), "Veículo reivindicado pelo órgão");
    await submit(container);

    // Depois: a ficha relê (novo GET do detalhe) e o servidor devolve TRANSFERRED_OUT.
    assert.ok(posts.length >= 1, "o ato chegou ao servidor");
    assert.ok(baseCalls.filter((call) => call === `/impound-processes/${PROCESS_ID}`).length >= 2, "a ficha relê o processo depois do ato");
    assert.match(text(container), /Saída registrada/);
    assert.match(text(container), /Transferido/, "a ficha mostra a situação nova");
    assert.equal(elements(container, (el) => el.getAttribute("data-acao") === "abrir-saida").length, 0, "Registrar saída some");
    assert.equal(byText(container, "Alocar vaga").length, 0, "Alocar vaga some para um veículo que já saiu");
  } finally {
    await unmount();
  }
});

// B-SAIDA-JUDICIAL-MANDADO (cap1177) — a releitura do ato (que o #1176 provou para o outro destino) vale também para a
// ordem judicial: depois do POST …/judicial-exit a ficha relê e mostra "Saída por ordem judicial" (ProcessExitDetail),
// sem "Em custódia"/"Registrar saída"/"Alocar vaga".
test("depois da saída por ordem judicial, a ficha mostra 'Saída por ordem judicial' e some o que não vale mais", async () => {
  exited = false;
  judicialExit = true;
  const { container, unmount } = await mount();
  try {
    assert.ok(elements(container, (el) => el.getAttribute("data-acao") === "abrir-saida")[0], "Registrar saída aparece");
    assert.match(text(container), /Custódia ativa/);

    // Abre o modal, escolhe a ordem judicial, escolhe o mandado guardado e preenche os campos judiciais.
    await press(elements(container, (el) => el.getAttribute("data-acao") === "abrir-saida")[0]);
    assert.ok(elements(container, (el) => el.getAttribute("data-modal") === "registrar-saida")[0], "o modal abriu");
    const judicial = byText(container, "Ordem judicial")[0];
    assert.ok(judicial, "a escolha da ordem judicial aparece");
    await press(judicial);
    await settle();

    const radio = elements(container, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).name === "mandado")[0];
    assert.ok(radio, "mandado guardado para escolher");
    await act(async () => (propsOf(radio).onChange as () => void)());
    await settle();

    await type(field(container, "courtCaseNumber"), "0001234-56.2026.8.26.0100");
    await type(field(container, "courtName"), "1ª Vara Cível");
    await type(field(container, "officerName"), "Oficial de teste");
    await type(field(container, "officerFunctionalId"), "MAT-123");
    await type(field(container, "orderReference"), "Mandado 77");
    await submit(container);

    // Depois: a ficha relê (novo GET) e mostra o ato judicial, sem os gestos que não valem mais.
    assert.ok(posts.length >= 1, "o ato chegou ao servidor");
    assert.ok(baseCalls.filter((call) => call === `/impound-processes/${PROCESS_ID}`).length >= 2, "a ficha relê o processo depois do ato");
    assert.match(text(container), /Saída registrada/);
    assert.match(text(container), /Saída por ordem judicial/, "o ato judicial aparece na ficha");
    assert.match(text(container), /Transferido/, "a ficha mostra a situação nova");
    assert.equal(elements(container, (el) => el.getAttribute("data-acao") === "abrir-saida").length, 0, "Registrar saída some");
    assert.equal(byText(container, "Alocar vaga").length, 0, "Alocar vaga some para um veículo que já saiu");
  } finally {
    await unmount();
  }
});
test("reabrir a ficha mostra o ato gravado no servidor: documento, data e débito (sem depender da resposta da sessão)", async () => {
  exited = true;
  judicialExit = true;
  persistedExit = {
    kind: "JUDICIAL",
    destinationType: "AUTHORITY",
    destinationLabel: "Órgão público",
    exitAt: "2026-12-18T12:00:00.000Z",
    courtCaseNumber: "0001234-56.2026.8.26.0100",
    courtName: "1ª Vara Cível",
    officerName: "Oficial de teste",
    orderReference: "Mandado 77",
    orderDocumentId: "doc-1",
    debtOpenAmount: "150.00",
  };
  try {
    for (let visit = 0; visit < 2; visit++) {
      const { container, unmount } = await mount();
      try {
        const content = text(container);
        assert.match(content, /Saída por ordem judicial/, `visita ${visit}`);
        assert.match(content, /guardado\.pdf/);
        assert.match(content, /Pessoa de teste/);
        assert.match(content, /18\/12\/2026/);
        assert.match(content.replace(/\u00a0/g, " "), /R\$ 150,00 · em aberto/);
        assert.equal(posts.length, 0);
      } finally {
        await unmount();
      }
    }
  } finally {
    exited = false;
    judicialExit = false;
    persistedExit = null;
  }
});
