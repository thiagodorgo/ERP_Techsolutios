import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { BranchLetterhead } = await import("../src/modules/registry/branches/components/BranchLetterhead");
const { DossiePrintDocument } = await import("../src/modules/patios/processes/components/DossiePrintDocument");
const { isDossiePrintReady } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { NotificacaoProprietarioDocument, notificacaoBodyText } = await import(
  "../src/modules/patios/notifications/components/NotificacaoProprietarioDocument"
);
const { getIssuingLetterhead } = await import("../src/modules/patios/processes/processes.service");
const { loadIssuingLetterhead, useIssuingLetterhead } = await import("../src/modules/patios/processes/useIssuingLetterhead");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440000";
const PROCESS = {
  id: PROCESS_ID,
  vehiclePlate: "ABC1D23",
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "profile-1",
  status: "ACTIVE_CUSTODY",
  statusLabel: "Custódia ativa",
  enteredAt: "2026-12-20T10:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Exemplo",
  custodySeqHead: 1,
  createdAt: "2026-12-20T10:00:00.000Z",
  vehicleChassis: "9BWZZZ000XX000000",
  vehicleRenavam: null,
  vehicleBrand: "Marca X",
  vehicleModel: "Modelo Y",
  vehicleColor: "Prata",
  vehicleYear: null,
  unidentifiedReason: null,
  originAgentName: null,
  authorityCaseNumber: null,
  incidentReportNumber: "RO-0001",
  legalBasis: "Art. 271 CTB",
  serviceOrderId: null,
  custodyHashHead: "seal-1",
  updatedAt: "2026-12-20T11:00:00.000Z",
} as never;

const LETTERHEAD = {
  source: "BRANCH",
  displayName: "Depósito Exemplo",
  cnpj: "11222333000181",
  phone: "(11) 3333-4444",
  companyEmail: "contato@example.invalid",
  address: {
    postalCode: "01001000",
    street: "Rua Exemplo",
    number: "100",
    district: "Centro",
    city: "Cidade Exemplo",
    state: "SP",
  },
} as const;

const BRANCH = {
  id: "branch-1",
  name: "Depósito Exemplo",
  code: "BR-1",
  status: "active",
  logoAttachmentId: null,
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  cnpj: LETTERHEAD.cnpj,
  tradeName: null,
  stateRegistration: null,
  phone: LETTERHEAD.phone,
  companyEmail: LETTERHEAD.companyEmail,
  postalCode: LETTERHEAD.address.postalCode,
  street: LETTERHEAD.address.street,
  number: LETTERHEAD.address.number,
  complement: null,
  district: LETTERHEAD.address.district,
  city: LETTERHEAD.address.city,
  cityIbge: null,
  state: LETTERHEAD.address.state,
  contactName: null,
  contactEmail: null,
  contactPhone: null,
  accountantName: null,
  accountantEmail: null,
  accountantPhone: null,
} as const;

const DOSSIE_PROPS = {
  process: PROCESS,
  issuedAt: "2026-12-20T12:00:00.000Z",
  orgName: "Organização Exemplo",
  yardName: "Pátio Exemplo",
  currentSpot: null,
  inspection: null,
  verify: null,
  events: [],
  statement: null,
  canReadChecklist: false,
  checklistRuns: [],
  historyItems: [],
} as const;

test("T-10: cadastros negados (403) e timbre 200 — os três documentos mostram nome, CNPJ, endereço, telefone e e-mail, sem nenhuma busca de cadastro", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://local.invalid").pathname.replace(/^\/api\/v1/, "");
    calls.push(path);
    if (path.includes("/branches/") || path.includes("/yards/")) {
      return new Response(JSON.stringify({ error: { code: "FORBIDDEN", reason: "permission_required" } }), { status: 403 });
    }
    return new Response(JSON.stringify({ data: LETTERHEAD }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const received = await getIssuingLetterhead({}, PROCESS_ID);
  assert.deepEqual(received, LETTERHEAD);
  assert.deepEqual(calls, [`/impound-processes/${PROCESS_ID}/issuing-letterhead`]);

  const state = { status: "ready", letterhead: received } as const;
  const shared = renderToString(h(BranchLetterhead, { state: { status: "unavailable" }, letterhead: received }));
  const dossier = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, issuingLetterhead: state }));
  const notification = renderToString(
    h(NotificacaoProprietarioDocument, { process: PROCESS, issuingLetterhead: state, issuedAt: "2026-12-20T12:00:00.000Z" }),
  );
  for (const output of [shared, dossier, notification]) {
    for (const expected of ["Depósito Exemplo", "11.222.333/0001-81", "Rua Exemplo", "(11) 3333-4444", "contato@example.invalid"]) {
      assert.ok(output.includes(expected), `saída contém ${expected}`);
    }
  }
});

test("T-11: o mesmo dado pelo cadastro e pelo timbre do servidor produz as mesmas linhas do cabeçalho", () => {
  const fromRegistry = renderToString(h(BranchLetterhead, { state: { status: "ready", branch: BRANCH, logoUrl: null } }));
  const fromProcess = renderToString(h(BranchLetterhead, { state: { status: "unavailable" }, letterhead: LETTERHEAD }));
  assert.equal(fromProcess, fromRegistry);
  assert.match(fromProcess, /Tel\. \(11\) 3333-4444 · contato@example\.invalid/);
});

test("T-12: o texto legal da notificação nomeia o depósito, o endereço e o telefone vindos da leitura estreita", () => {
  const body = notificacaoBodyText(PROCESS, { status: "unavailable" }, { status: "ready", letterhead: LETTERHEAD });
  assert.match(body, /no depósito Depósito Exemplo/);
  assert.match(body, /situado em Rua Exemplo, 100 · Centro · Cidade Exemplo\/SP · CEP 01001-000/);
  assert.match(body, /telefone \(11\) 3333-4444/);
});

test("T-13: Imprimir espera a decisão do timbre; 404, 500 e erro de rede liberam a impressão com o nome da organização", async () => {
  const base = {
    hasProcess: true,
    loading: false,
    historyLoaded: true,
    canReadCharging: false,
    statementLoaded: false,
    canReadChecklist: false,
    checklistLoaded: false,
    printLogo: { status: "unavailable" as const },
  };
  assert.equal(isDossiePrintReady({ ...base, issuingLetterhead: { status: "loading" } }), false);
  for (const failure of [404, 500, "network"] as const) {
    const state = await loadIssuingLetterhead({}, PROCESS_ID, {
      getIssuingLetterhead: async () => {
        throw new Error(String(failure));
      },
    });
    assert.deepEqual(state, { status: "unavailable" });
    assert.equal(isDossiePrintReady({ ...base, issuingLetterhead: state }), true);
    const html = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, issuingLetterhead: state }));
    assert.match(html, /Organização Exemplo/);
    assert.doesNotMatch(html, /Depósito Exemplo/);
  }
});

test("T-14: trocar de processo ou de contexto não conserva o timbre anterior em quadro nenhum; só leituras na rede", async () => {
  type Context = { readonly tag: string };
  type Pending = { readonly promise: Promise<typeof LETTERHEAD>; readonly resolve: (value: typeof LETTERHEAD) => void };
  const pending = new Map<string, Pending>();
  const calls: string[] = [];
  const deps = {
    getIssuingLetterhead: (context: Context, processId: string) => {
      const key = `${context.tag}:${processId}`;
      calls.push(key);
      let resolve!: (value: typeof LETTERHEAD) => void;
      const promise = new Promise<typeof LETTERHEAD>((done) => {
        resolve = done;
      });
      pending.set(key, { promise, resolve });
      return promise;
    },
  };
  const frames: { readonly tag: string; readonly processId: string; readonly status: string; readonly name: string | null }[] = [];
  function Probe({ context, processId }: { readonly context: Context; readonly processId: string }) {
    const state = useIssuingLetterhead(context, processId, deps as never);
    frames.push({ tag: context.tag, processId, status: state.status, name: state.status === "ready" ? state.letterhead.displayName : null });
    return h("span", null, state.status === "ready" ? state.letterhead.displayName : state.status);
  }
  const container = dom.doc.createElement("div") as unknown as HTMLElement;
  dom.doc.body.appendChild(container as never);
  const root = createRoot(container);
  const contextA = { tag: "A" };
  const contextB = { tag: "B" };

  await act(async () => root.render(h(Probe, { context: contextA, processId: "process-a" })));
  await act(async () => pending.get("A:process-a")!.resolve(LETTERHEAD));
  assert.match(text(container as never), /Depósito Exemplo/);

  const before = frames.length;
  await act(async () => root.render(h(Probe, { context: contextB, processId: "process-b" })));
  assert.equal(frames[before]?.status, "loading");
  assert.equal(frames[before]?.name, null, "o primeiro quadro do novo par não mostra o timbre anterior");
  assert.equal(text(container as never), "loading");
  assert.deepEqual(calls, ["A:process-a", "B:process-b"]);

  await act(async () => pending.get("B:process-b")!.resolve({ ...LETTERHEAD, displayName: "Depósito B" }));
  assert.equal(text(container as never), "Depósito B");
  await act(async () => root.unmount());
});
