// B-LEG-IMPRESSOS-F2b — T-imp-02: a folha do termo de liberação no MOLDE do sistema velho (D-DONO-0512-IMPRESSOS-IGUAL-
// LEGADO). Oráculo: `tests/fixtures/impressos/release.json`, montado a partir do fonte do velho (imprLiberacao, jsPDF A4
// em pt), independente do componente. Prende a SEQUÊNCIA (grupos na ordem de desenho do velho), a GEOMETRIA (x/y da
// linha de base, corpo e peso de cada texto, as 4 réguas), o TEXTO fixo byte a byte e as variantes; e, no modal, o
// logo pela rota da filial do próprio termo (sem ler cadastro de pátio nem de filial), os estados e quem abre.
// A borda de rede (fetch) é o único dublê. Todos os dados são fictícios (repositório público).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.TZ = "UTC"; // Horas literais da fixture independem do fuso da máquina.
const dom = installMiniDom();

// Object URLs rastreados: quem criou e quem revogou.
let objectUrlSeq = 0;
const createdUrls: string[] = [];
const revokedUrls: string[] = [];
const urlStatics = URL as unknown as { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void };
urlStatics.createObjectURL = () => {
  objectUrlSeq += 1;
  const url = `blob:logo-${objectUrlSeq}`;
  createdUrls.push(url);
  return url;
};
urlStatics.revokeObjectURL = (url: string) => {
  revokedUrls.push(url);
};

// Decodificação da imagem sob controle do teste (sem relógio): enquanto o portão está fechado, `decode()` espera.
type Gate = { promise: Promise<void>; open: () => void; fail: () => void };
let decodeGate: Gate | null = null;
function holdDecode(): Gate {
  let open!: () => void;
  let fail!: () => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = () => reject(new Error("imagem ilegível"));
  });
  decodeGate = { promise, open, fail };
  return decodeGate;
}
class ControlledImage {
  src = "";
  decode(): Promise<void> {
    return decodeGate ? decodeGate.promise : Promise.resolve();
  }
}
(globalThis as unknown as { Image: unknown }).Image = ControlledImage;

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TermoLiberacaoFolha } = await import("../src/modules/patios/release/components/TermoLiberacaoFolha");
const { computeTermChargesMoldGeometry, formatTermMoney, formatTermQuantity, termChargesFitMold } = await import(
  "../src/modules/patios/release/components/termoItensTabela"
);
const { ComprovanteLiberacao } = await import("../src/modules/patios/release/components/ComprovanteLiberacao");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { getReleaseTerm } = await import("../src/modules/patios/release/release.service");
const { adaptReleaseTerm } = await import("../src/modules/patios/release/release.adapter");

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

// ================================================ Oráculo (fixture) ================================================

type Label = { key: string; text: string; x: number; y: number; valueX: number; foreign?: { text: string; x: number } };
type Element = { key: string; group: string; x: number; y: number; size: number; bold: boolean | null; text: string | null };
type Case = {
  term: Record<string, unknown> & { titleVariant: string; letterhead: { hasLogo: boolean; branchId: string | null } };
  props: { judicialBalance?: string; observation?: string; today?: string };
  expected: Record<string, string>;
  absent: string[];
};
type Fixture = {
  page: { widthPt: number; heightPt: number };
  textFillGray: number;
  order: string[];
  logo: { x: number; y: number; width: number; height: number };
  labels: Label[];
  labelFont: { size: number; bold: boolean };
  valueFont: { size: number; bold: boolean };
  elements: Element[];
  prfTitle: { key: string; x: number; y: number; text: string }[];
  rules: number[];
  ruleX: [number, number];
  declaration: string[];
  obs: { label: string; x: number; y: number; textY: number };
  amountWeight: { withoutObservation: "bold" | "normal"; withObservation: "bold" | "normal" };
  absentUntilF2c: string[];
  oldLabelsOutsideMold: string[];
  termKeys: Record<string, string[]>;
  cases: Record<string, Case>;
  chargeCases: Record<
    string,
    {
      count?: number;
      observation?: string;
      showMaxQuantity?: boolean;
      showPeriod?: boolean;
      tableBottom?: number;
      fitMold?: boolean;
      adjusted?: boolean;
      withheld?: boolean;
      name?: string;
    }
  >;
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/release.json", import.meta.url), "utf8")) as Fixture;
const GRAY = `#${FIX.textFillGray.toString(16).padStart(2, "0").repeat(3)}`;
const LETTERHEAD_KEYS = ["razao_social", "cnpj", "endereco", "telefone", "email"] as const;

// Lista fechada do DTO da F2a, copiada do T-F2a-01 (`tests/release-term.test.ts`).
const T_F2A_01_KEYS = {
  root: ["kind", "titleVariant", "issuer", "letterhead", "vehicle", "recipient", "yard", "amount", "charges", "personalDataMasked"],
  issuer: ["legalName", "document", "configured"],
  letterhead: ["source", "branchId", "hasLogo", "address", "phone", "email"],
  vehicle: ["enteredDate", "enteredTime", "origin", "removalDocumentNumber", "typeName", "plate", "brand", "model", "color", "chassis", "renavam", "ownerName", "ownerDocument"],
  recipient: ["name", "document", "documentKind", "phone"],
  yard: ["addressLine", "neighborhood", "cityState", "city"],
  amount: ["receivedTotal", "paidAt", "releasedAt"],
};

// ================================================ Arnês ================================================

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const byTermo = (root: MiniDomNode, key: string) => all(root, (el) => el.getAttribute("data-termo") === key);
const byAria = (root: MiniDomNode, label: string) => all(root, (el) => el.getAttribute("aria-label") === label)[0];
const num = (el: MiniDomElement, attr: string) => Number(el.getAttribute(attr));
const isDisabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
const termLogos = (root: MiniDomNode) => all(root, (el) => el.localName === "image" && el.getAttribute("data-branch-logo") !== null);
const printSheet = (root: MiniDomNode) => all(root, (el) => el.getAttribute("data-release-print-sheet") !== null)[0];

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

function folhaProps(name: string) {
  const c = FIX.cases[name];
  return {
    term: c.term as never,
    judicialBalance: c.props.judicialBalance,
    observation: c.props.observation,
    today: c.props.today ? new Date(c.props.today) : undefined,
  };
}

async function renderFolha(name: string, extra: Record<string, unknown> = {}) {
  return mount(h(TermoLiberacaoFolha, { ...folhaProps(name), ...extra }));
}

function chargesFor(name: string) {
  const spec = FIX.chargeCases[name];
  if (spec.withheld) return null;
  const count = spec.count ?? 0;
  return {
    items: Array.from({ length: count }, (_, index) => ({
      name: index === 0 && spec.name ? spec.name : `Item Exemplo ${index + 1}`,
      billingModeLabel: index === 0 && spec.name ? "Tipo de Cobrança" : "Diária de Pátio",
      quantity: spec.adjusted && index === 0 ? "2" : spec.name && index === 0 ? "3" : index === 0 ? "10.50" : String(index + 1),
      maxQuantity: spec.showMaxQuantity ? "30" : null,
      unitAmount: spec.adjusted && index === 0 ? "10.00" : spec.name && index === 0 ? "10.00" : "1234.56",
      total: spec.adjusted && index === 0 ? "15.00" : spec.name && index === 0 ? "30.00" : "1234.56",
      periodText: spec.showPeriod ? `01/07/2026 a ${String(index + 2).padStart(2, "0")}/07/2026` : null,
    })),
    showMaxQuantity: spec.showMaxQuantity ?? false,
    showPeriod: spec.showPeriod ?? false,
    total: "1234.56",
    currency: "BRL",
    observation: spec.observation ?? "",
  };
}

function termForCharges(name: string) {
  return { ...FIX.cases.regular.term, charges: chargesFor(name) };
}

async function renderChargeFolha(name: string) {
  const term = termForCharges(name);
  return mount(
    h(TermoLiberacaoFolha, {
      term: term as never,
      observation: (term.charges as { observation?: string } | null)?.observation ?? "",
      today: new Date("2026-07-25T12:00:00.000Z"),
    }),
  );
}

/** Um único nó com a chave; o seu texto, posição, corpo e peso. */
function single(root: MiniDomNode, key: string, caso: string): MiniDomElement {
  const found = byTermo(root, key);
  assert.equal(found.length, 1, `${caso}/${key}: exatamente um nó`);
  return found[0];
}

function assertText(el: MiniDomElement, spec: { x: number; y: number; size: number; bold: boolean; text: string }, where: string) {
  assert.equal(text(el), spec.text, `${where}: texto literal`);
  assert.equal(num(el, "x"), spec.x, `${where}: x`);
  assert.equal(num(el, "y"), spec.y, `${where}: linha de base`);
  assert.equal(num(el, "font-size"), spec.size, `${where}: corpo da fonte`);
  assert.equal(el.getAttribute("font-weight"), spec.bold ? "bold" : "normal", `${where}: peso`);
  assert.equal(el.getAttribute("fill")?.toLowerCase(), GRAY, `${where}: cinza ${FIX.textFillGray}`);
}

function expectedGroups(c: Case): string[] {
  return FIX.order.filter((group) => {
    if (group === "charges") return false; // #34–#35 só na F2c
    if (group === "obs") return !c.absent.includes("obsLabel");
    if (group === "date") return !c.absent.includes("date");
    if (group === "footnote") return !c.absent.includes("footnote");
    return true;
  });
}

/** Todo elemento do molde do caso, na coordenada e no texto do oráculo; ausentes ausentes. */
function assertMolde(root: MiniDomNode, name: string) {
  const c = FIX.cases[name];
  const caso = name;
  const [svg] = all(root, (el) => el.getAttribute("data-termo-folha") !== null);
  assert.ok(svg, `${caso}: a folha existe`);
  assert.equal(svg.getAttribute("viewBox"), `0 0 ${FIX.page.widthPt} ${FIX.page.heightPt}`, `${caso}: página A4 em pt`);
  assert.equal((propsOf(svg).style as { fontKerning?: string }).fontKerning, "none", `${caso}: font-kerning none`);
  assert.match(svg.getAttribute("font-family") ?? "", /^Helvetica/, `${caso}: Helvetica`);

  // Ordem de desenho do velho: grupos na ordem do oráculo.
  const groups = all(svg, (el) => el.getAttribute("data-termo-grupo") !== null).map((el) => el.getAttribute("data-termo-grupo"));
  assert.deepEqual(groups, expectedGroups(c), `${caso}: ordem dos grupos`);

  // Timbre: as 5 linhas do emitente, faixa 1:1 no topo da página.
  const [band] = all(svg, (el) => el.getAttribute("data-doc-letterhead") === "termo");
  assert.ok(band, `${caso}: timbre do termo`);
  assert.deepEqual([num(band, "x"), num(band, "y"), num(band, "width")], [0, 0, FIX.page.widthPt], `${caso}: faixa do timbre 1:1`);
  for (const key of LETTERHEAD_KEYS) {
    const [line] = all(band, (el) => el.getAttribute("data-campo") === key);
    assert.ok(line, `${caso}/${key}: linha do timbre`);
    assert.equal(text(line), c.expected[key], `${caso}/${key}: valor do timbre`);
  }

  // Rótulos e valores.
  for (const label of FIX.labels) {
    const labelEl = single(svg, `label:${label.key}`, caso);
    const foreign = label.foreign && c.expected[`label:${label.key}`] === label.foreign.text;
    assertText(
      labelEl,
      { x: foreign ? label.foreign!.x : label.x, y: label.y, size: FIX.labelFont.size, bold: FIX.labelFont.bold, text: c.expected[`label:${label.key}`] },
      `${caso}/rótulo ${label.key}`,
    );
    const valueEl = single(svg, `value:${label.key}`, caso);
    assertText(valueEl, { x: label.valueX, y: label.y, size: FIX.valueFont.size, bold: FIX.valueFont.bold, text: c.expected[`value:${label.key}`] }, `${caso}/valor ${label.key}`);
  }

  // Elementos fixos e variáveis.
  const isPrf = c.term.titleVariant === "PRF";
  const weight = c.absent.includes("obsLabel") ? FIX.amountWeight.withoutObservation : FIX.amountWeight.withObservation;
  for (const element of FIX.elements) {
    if (c.absent.includes(element.key)) {
      assert.equal(byTermo(svg, element.key).length, 0, `${caso}/${element.key}: ausente`);
      continue;
    }
    const prf = isPrf ? FIX.prfTitle.find((entry) => entry.key === element.key) : undefined;
    const bold = element.bold ?? weight === "bold";
    assertText(
      single(svg, element.key, caso),
      { x: prf?.x ?? element.x, y: prf?.y ?? element.y, size: element.size, bold, text: c.expected[element.key] },
      `${caso}/${element.key}`,
    );
  }
  for (const entry of FIX.prfTitle.filter((item) => item.key === "title2")) {
    if (c.absent.includes("title2")) {
      assert.equal(byTermo(svg, "title2").length, 0, `${caso}/title2: ausente`);
    } else {
      assertText(single(svg, "title2", caso), { x: entry.x, y: entry.y, size: 16, bold: true, text: c.expected.title2 }, `${caso}/title2`);
    }
  }

  // As 4 réguas, de x=20 a x=580.
  const rules = all(svg, (el) => el.getAttribute("data-termo-regua") !== null);
  assert.deepEqual(
    rules.map((el) => [num(el, "x1"), num(el, "y1"), num(el, "x2"), num(el, "y2")]),
    FIX.rules.map((y) => [FIX.ruleX[0], y, FIX.ruleX[1], y]),
    `${caso}: réguas`,
  );

  // Nada fora do oráculo: toda chave impressa está no esperado do caso.
  const printedKeys = all(svg, (el) => el.getAttribute("data-termo") !== null).map((el) => el.getAttribute("data-termo")!);
  for (const key of printedKeys) assert.ok(key in c.expected, `${caso}: ${key} não está no molde do caso`);
}

// Rede: só o dublê de fetch. `calls` registra "MÉTODO caminho".
let calls: string[] = [];
let networkGate: Promise<void> | null = null;
function holdNetwork(): () => void {
  let open!: () => void;
  networkGate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    networkGate = null;
    open();
  };
}

const PID = "550e8400-e29b-41d4-a716-446655440000";
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

type Server = { term: unknown; termStatus: number; logoStatus: number; release?: unknown };

function installFetch(server: Server) {
  calls = [];
  networkGate = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const path = new URL(`http://x${raw}`).pathname;
    calls.push(`${method} ${path}`);
    if (networkGate) await networkGate;
    if (method !== "GET") return apiError(405, "metodo_nao_previsto");
    if (path === `/impound-processes/${PID}/release/term`) {
      return server.termStatus === 200 ? json(200, { data: server.term }) : apiError(server.termStatus, "term_error");
    }
    if (path === `/impound-processes/${PID}/release` && server.release) return json(200, { data: server.release, checks: [] });
    if (/^\/branches\/[^/]+\/logo$/.test(path)) {
      if (server.logoStatus !== 200) return apiError(server.logoStatus, "logo_error");
      return new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } });
    }
    // Perfil sem leitura de cadastro: pátio e filial responderiam 403 — e não devem ser chamados.
    if (path.startsWith("/yards/") || /^\/branches\/[^/]+$/.test(path)) return apiError(403, "forbidden");
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

const PROCESS = {
  id: PID,
  vehiclePlate: "ABC1D23",
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "prof-1",
  status: "RELEASED",
  statusLabel: "Liberado",
  enteredAt: "2026-07-20T10:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Exemplo",
  custodySeqHead: 3,
  createdAt: "2026-07-20T10:00:00.000Z",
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
  custodyHashHead: "seal-head-01",
  updatedAt: "2026-07-25T15:00:00.000Z",
} as never;

const RELEASE = {
  id: "rel-1",
  processId: PID,
  kind: "STANDARD",
  kindLabel: "Restituição definitiva",
  status: "COMPLETED",
  statusLabel: "Concluída",
  authorityApprovedBy: null,
  authorityApprovedAt: "2026-07-25T13:30:00.000Z",
  authorityReference: "Ofício 0001/2026",
  authorityNote: null,
  recipientName: "Pessoa Exemplo",
  recipientDocument: "000.111.222-33",
  recipientRelationship: "OWNER",
  recipientRelationshipLabel: "Proprietário",
  releasedAt: "2026-07-25T15:00:00.000Z",
  repairDeadline: null,
  repairOverdue: false,
  settledTotal: "150.00",
  createdBy: "user-1",
  updatedBy: "user-1",
  createdAt: "2026-07-25T13:00:00.000Z",
  updatedAt: "2026-07-25T15:00:00.000Z",
};

function comprovante(extra: Record<string, unknown> = {}) {
  return h(ComprovanteLiberacao, { release: RELEASE as never, process: PROCESS, onClose: () => undefined, context: {}, ...extra });
}

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-org-termo",
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      role: "manager",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "tenant",
    }),
  );
}

// ================================================ A folha ================================================

test("T-imp-02 campos e ordem: todo elemento do molde, na coordenada e na ordem do velho, em todos os casos da fixture", async () => {
  for (const name of Object.keys(FIX.cases)) {
    const view = await renderFolha(name);
    assertMolde(view.container, name);
    await view.unmount();
  }
});

test("T-imp-02 ausências legítimas: valor vazio deixa o rótulo; sem CNPJ não sai 'CNPJ: '; judicial sem saída não tem data", async () => {
  const empty = await renderFolha("emptyValues");
  for (const key of ["removalDocumentNumber", "typeName", "renavam", "recipientPhone"]) {
    assert.equal(byTermo(empty.container, `label:${key}`).length, 1, `${key}: rótulo presente`);
    assert.equal(text(byTermo(empty.container, `value:${key}`)[0]), "", `${key}: valor vazio`);
  }
  await empty.unmount();

  const semEmitente = await renderFolha("issuerNotConfigured");
  const [cnpj] = all(semEmitente.container, (el) => el.getAttribute("data-campo") === "cnpj");
  assert.equal(text(cnpj), "", "linha do CNPJ vazia no lugar dela");
  const [band] = all(semEmitente.container, (el) => el.getAttribute("data-doc-letterhead") === "termo");
  assert.doesNotMatch(text(band), /CNPJ:/, "o timbre não imprime 'CNPJ: ' sem CNPJ");
  await semEmitente.unmount();

  const semSaida = await renderFolha("judicialNoExit");
  assert.equal(byTermo(semSaida.container, "date").length, 0, "judicial sem saída: linha de data ausente");
  assert.equal(text(byTermo(semSaida.container, "placeDate")[0]), FIX.cases.judicialNoExit.expected.placeDate, "sem saída: local e data de hoje");
  await semSaida.unmount();
});

test("T-imp-02 Obs: (#36): sai só com observação não vazia, em (30,490) e (30,500), e não depende dos itens", async () => {
  const sem = await renderFolha("withoutObservation");
  assert.equal(byTermo(sem.container, "obsLabel").length, 0, "sem observação: nem o rótulo");
  assert.equal(byTermo(sem.container, "obsText").length, 0, "sem observação: nem o texto");
  await sem.unmount();

  for (const name of ["withObservation", "observationWithoutItems"]) {
    const view = await renderFolha(name);
    const label = byTermo(view.container, "obsLabel")[0];
    const body = byTermo(view.container, "obsText")[0];
    assert.ok(label && body, `${name}: Obs: presente`);
    assert.deepEqual([num(label, "x"), num(label, "y"), text(label)], [FIX.obs.x, FIX.obs.y, FIX.obs.label], `${name}: rótulo`);
    assert.deepEqual([num(body, "x"), num(body, "y"), text(body)], [FIX.obs.x, FIX.obs.textY, FIX.cases[name].props.observation], `${name}: texto`);
    // Com observação, o valor e a data saem no peso normal (o velho herda o estilo do último texto).
    assert.equal(byTermo(view.container, "amount")[0].getAttribute("font-weight"), FIX.amountWeight.withObservation, `${name}: peso do valor`);
    await view.unmount();
  }
});

test("T-imp-02 variantes: regular, regularZero, judicial, judicialNoExit, repair, issuerPrf, issuerPrfJudicial, foreignRecipient, yardWithoutBranch, issuerNotConfigured", async () => {
  const variants = ["regular", "regularZero", "judicial", "judicialNoExit", "repair", "issuerPrf", "issuerPrfJudicial", "foreignRecipient", "yardWithoutBranch", "issuerNotConfigured"];
  for (const name of variants) {
    const c = FIX.cases[name];
    const view = await renderFolha(name);
    const root = view.container;
    assert.equal(text(byTermo(root, "amount")[0]), c.expected.amount, `${name}: valor`);
    if (c.absent.includes("date")) assert.equal(byTermo(root, "date").length, 0, `${name}: sem data`);
    else assert.equal(text(byTermo(root, "date")[0]), c.expected.date, `${name}: data`);
    assert.equal(byTermo(root, "footnote").length, c.absent.includes("footnote") ? 0 : 1, `${name}: rodapé do recibo`);
    assert.equal(byTermo(root, "subtitle").length, c.absent.includes("subtitle") ? 0 : 1, `${name}: subtítulo judicial`);
    assert.equal(text(byTermo(root, "label:recipientDocument")[0]), c.expected["label:recipientDocument"], `${name}: rótulo do documento de quem retira`);
    for (const key of LETTERHEAD_KEYS) {
      assert.equal(text(all(root, (el) => el.getAttribute("data-campo") === key)[0]), c.expected[key], `${name}/${key}`);
    }
    await view.unmount();
  }
});

test("T-imp-02 título pelo DTO: PRF → as duas linhas da PRF; DEFAULT e valor desconhecido → título comum; PRF judicial sem subtítulo", async () => {
  const [prf1, prf2] = FIX.prfTitle;
  for (const name of ["issuerPrf", "issuerPrfJudicial"]) {
    const view = await renderFolha(name);
    const t1 = byTermo(view.container, "title1")[0];
    const t2 = byTermo(view.container, "title2")[0];
    assert.deepEqual([num(t1, "x"), num(t1, "y"), text(t1)], [prf1.x, prf1.y, prf1.text], `${name}: linha 1 da PRF`);
    assert.deepEqual([num(t2, "x"), num(t2, "y"), text(t2)], [prf2.x, prf2.y, prf2.text], `${name}: linha 2 da PRF`);
    assert.doesNotMatch(text(view.container), /REMOVIDO AO PÁTIO/, `${name}: nenhum título comum`);
    assert.equal(byTermo(view.container, "subtitle").length, 0, `${name}: sem subtítulo judicial`);
    await view.unmount();
  }
  const common = FIX.elements.find((element) => element.key === "title1")!;
  for (const name of ["regular", "unknownTitleVariant"]) {
    const view = await renderFolha(name);
    const t1 = byTermo(view.container, "title1");
    assert.equal(t1.length, 1, `${name}: nunca folha sem título`);
    assert.deepEqual([num(t1[0], "x"), num(t1[0], "y"), text(t1[0])], [common.x, common.y, common.text], `${name}: título comum`);
    assert.equal(byTermo(view.container, "title2").length, 0, `${name}: sem a 2ª linha da PRF`);
    await view.unmount();
  }
});

test("T-imp-02 declaração: as 6 linhas, byte a byte, nas 6 coordenadas", async () => {
  const view = await renderFolha("regular");
  FIX.declaration.forEach((line, index) => {
    const el = byTermo(view.container, `declaration${index + 1}`)[0];
    assert.ok(el, `linha ${index + 1} presente`);
    assert.equal(text(el), line, `linha ${index + 1} byte a byte`);
    assert.deepEqual([num(el, "x"), num(el, "y"), num(el, "font-size"), el.getAttribute("font-weight")], [30, 615 + 12 * index, 10, "normal"], `linha ${index + 1}: posição`);
  });
  await view.unmount();
});

test("declaração justificada: as linhas chegam à margem direita, e a última de cada parágrafo não é esticada", async () => {
  const { textWidth } = await import("../src/lib/metrica-helvetica");
  const view = await renderFolha("regular");
  FIX.declaration.forEach((raw, index) => {
    const line = raw.trimEnd();
    const spacing = Number(byTermo(view.container, `declaration${index + 1}`)[0].getAttribute("word-spacing") ?? 0);
    if (index === 2 || index === 5) assert.equal(spacing, 0, `linha ${index + 1}: fim de parágrafo`);
    else {
      assert.ok(spacing > 0 && spacing < 9, `linha ${index + 1}: ajuste ${spacing}`);
      assert.ok(Math.abs(textWidth(line, 10) + spacing * (line.split(" ").length - 1) - 535.28) < 0.1, `linha ${index + 1}: margem direita`);
    }
  });
  await view.unmount();
});

// Emenda 6 (D-6): no velho, o tamanho 10 da declaração continua valendo até o rodapé do recibo.
test("T-imp-02 rodapé do recibo: 10 pt, mesma fonte e cor da declaração (Emenda 6)", async () => {
  const view = await renderFolha("regular");
  const footnote = byTermo(view.container, "footnote")[0];
  const declaration = byTermo(view.container, "declaration1")[0];
  assert.ok(footnote, "rodapé presente");
  assert.ok(declaration, "declaração presente");
  assert.equal(num(footnote, "font-size"), 10, "rodapé: corpo 10 pt");
  assert.deepEqual(
    [footnote.getAttribute("font-size"), footnote.getAttribute("font-weight"), footnote.getAttribute("fill"), footnote.getAttribute("font-family")],
    [declaration.getAttribute("font-size"), declaration.getAttribute("font-weight"), declaration.getAttribute("fill"), declaration.getAttribute("font-family")],
    "rodapé: mesmo corpo, peso, cor e família da declaração",
  );
  assert.deepEqual([num(footnote, "x"), num(footnote, "y")], [30, 800], "rodapé: posição sem mudança");
  await view.unmount();
});

test("T-F2cw-01 itens cobrados: título e cabeçalho seguem o molde", async () => {
  const view = await renderChargeFolha("items1");
  const title = single(view.container, "chargesTitle", "items1");
  assert.deepEqual([num(title, "x"), num(title, "y"), num(title, "font-size"), title.getAttribute("font-weight"), text(title)], [30, 355, 12, "bold", "Itens Cobrados"]);
  const headers = all(view.container, (el) => el.getAttribute("data-charge-section") === "header");
  assert.deepEqual(headers.map(text), ["Item", "Tipo de Cobrança", "Quantidade", "Val.Unit.", "Val.Total"]);
  assert.ok(headers.every((el) => el.getAttribute("text-anchor") === "start"), "cabeçalhos à esquerda");
  await view.unmount();
});

test("T-F2cw-02 linhas: geometria, zebra e alinhamento vêm da referência", async () => {
  for (const name of ["items1", "items5WithObservation", "items9"]) {
    const charges = chargesFor(name)!;
    const geometry = computeTermChargesMoldGeometry(charges);
    assert.equal(geometry.tableBottom, FIX.chargeCases[name].tableBottom, `${name}: fim da tabela`);
    geometry.rows.forEach((row: { y: number; height: number }, index: number) => {
      assert.deepEqual([row.y, row.height], [Number((388.05 + 18.05 * index).toFixed(2)), 18.05], `${name}: linha ${index + 1}`);
    });
    const view = await renderChargeFolha(name);
    const rows = all(view.container, (el) => el.getAttribute("data-charge-row") !== null);
    assert.equal(rows.length, FIX.chargeCases[name].count);
    assert.equal(rows[0]?.getAttribute("fill"), "rgb(245,245,245)", `${name}: primeira linha cinza`);
    await view.unmount();
  }
});

test("T-F2cw-03 colunas condicionais: 5, 6 e 7 na ordem e alinhamento do velho", () => {
  const expected = {
    items1: ["Item", "Tipo de Cobrança", "Quantidade", "Val.Unit.", "Val.Total"],
    itemsMax: ["Item", "Tipo de Cobrança", "Quantidade", "Quant.Max.", "Val.Unit.", "Val.Total"],
    itemsPeriod: ["Item", "Tipo de Cobrança", "Quantidade", "Val.Unit.", "Val.Total", "Período de Cobrança"],
    itemsMaxAndPeriod: ["Item", "Tipo de Cobrança", "Quantidade", "Quant.Max.", "Val.Unit.", "Val.Total", "Período de Cobrança"],
  } as const;
  for (const [name, columns] of Object.entries(expected)) {
    const geometry = computeTermChargesMoldGeometry(chargesFor(name)!);
    assert.deepEqual(geometry.columns, columns, `${name}: colunas`);
    assert.deepEqual(geometry.alignments, columns.map((_, index) => (index >= 2 && index <= 4 ? "right" : "left")), `${name}: alinhamentos do corpo`);
  }
});

test("T-F2cw-04 folha não calcula dinheiro nem reordena itens", async () => {
  const view = await renderChargeFolha("itemsNetAdjusted");
  const totals = all(view.container, (el) => el.getAttribute("data-charge-column") === "total");
  assert.equal(totals.some((el) => text(el) === "R$ 15,00"), true, "imprime total líquido recebido");
  assert.equal(text(view.container).includes("R$ 20,00"), false, "não multiplica quantidade por unitário");
  await view.unmount();
});

test("T-F2cw-05 itens vazios: título e somente cabeçalho", async () => {
  const view = await renderChargeFolha("itemsNone");
  assert.equal(byTermo(view.container, "chargesTitle").length, 1);
  assert.equal(all(view.container, (el) => el.getAttribute("data-charge-section") === "header").length, 5);
  assert.equal(all(view.container, (el) => el.getAttribute("data-charge-row") !== null).length, 0);
  await view.unmount();
});

test("T-F2cw-06 itens ocultos: sem bloco na folha e aviso fora dela", async () => {
  const term = termForCharges("chargesWithheld");
  const folha = await mount(h(TermoLiberacaoFolha, { term: term as never }));
  assert.equal(byTermo(folha.container, "chargesTitle").length, 0);
  assert.equal(byTermo(folha.container, "obsLabel").length, 0);
  await folha.unmount();
  const modal = await mount(comprovante({ term }));
  assert.match(text(modal.container), /Os itens cobrados não aparecem para o seu perfil/);
  await modal.unmount();

  const withObservation = await mount(comprovante({ term: termForCharges("items5WithObservation") }));
  assert.match(text(withObservation.container), /Estadia e remoção cobradas conforme o contrato administrativo\./);
  await withObservation.unmount();
});

test("T-F2cw-07 adaptador, formatos, observação e predicado da faixa", () => {
  assert.equal(formatTermMoney("1234.56"), "R$ 1.234,56");
  assert.equal(formatTermQuantity("3"), "3");
  assert.equal(formatTermQuantity("10.50"), "10,50");
  for (const name of ["items1", "items5WithObservation", "items9", "itemsNone"]) assert.equal(termChargesFitMold(chargesFor(name)!), true, name);
  for (const name of ["items6WithObservation", "items10", "items12", "items13", "observationLong", "nameOverflow"]) assert.equal(termChargesFitMold(chargesFor(name)!), false, name);
  const adapted = adaptReleaseTerm({ data: termForCharges("items1") });
  assert.deepEqual(adapted?.charges, chargesFor("items1"), "charges lido por allowlist");
});

test("G-3: valor redigido não vira zero no termo nem no recibo, mas zero verdadeiro continua R$ 0,00", async () => {
  const source = termForCharges("items1");
  const redacted = adaptReleaseTerm({
    data: {
      ...source,
      amount: { ...source.amount, receivedTotal: null },
      charges: source.charges
        ? {
            ...source.charges,
            total: null,
            currency: null,
            items: source.charges.items.map((item) => ({ ...item, unitAmount: null, total: null })),
          }
        : null,
    },
  });
  assert.ok(redacted);
  assert.equal(redacted.amount.receivedTotal, null, "o adaptador preserva a ausência em vez de fabricar string vazia");
  assert.equal(redacted.charges?.items[0]?.unitAmount, null);
  assert.equal(redacted.charges?.items[0]?.total, null);

  const hidden = await mount(h(TermoLiberacaoFolha, { term: redacted as never }));
  assert.match(text(hidden.container), /Valor não disponível para o seu perfil/);
  assert.doesNotMatch(text(hidden.container), /R\$ 0,00/);
  await hidden.unmount();

  const zeroTerm = { ...source, amount: { ...source.amount, receivedTotal: "0.00" }, charges: null };
  const zero = await mount(h(TermoLiberacaoFolha, { term: zeroTerm as never }));
  assert.match(text(zero.container), /Valor Recebido: R\$ (?:<!-- -->)?0,00/);
  await zero.unmount();
});

test("T-F2cw-08 items6WithObservation: descida e rodapé na segunda folha", async () => {
  const geometry = computeTermChargesMoldGeometry(chargesFor("items6WithObservation")!);
  assert.deepEqual([geometry.tableBottom, geometry.observation?.labelY, geometry.observation?.lineYs, geometry.followersDelta], [496.35, 508.05, [518.05], 18.05]);
  const view = await renderChargeFolha("items6WithObservation");
  assert.equal(all(view.container, (el) => el.getAttribute("data-termo-folha") !== null).length, 2);
  assert.equal(num(single(view.container, "amount", "items6WithObservation"), "y"), 593.05);
  assert.equal(num(single(view.container, "footnote", "items6WithObservation"), "y"), 50);
  await view.unmount();
});

test("T-F2cw-09 items10: sem Obs, rodapé na segunda folha", async () => {
  const geometry = computeTermChargesMoldGeometry(chargesFor("items10")!);
  assert.deepEqual([geometry.tableBottom, geometry.followersDelta], [568.55, 18.05]);
  const view = await renderChargeFolha("items10");
  assert.equal(num(single(view.container, "amount", "items10"), "y"), 593.05);
  assert.equal(num(single(view.container, "footnote", "items10"), "y"), 50);
  await view.unmount();
});

test("T-F2cw-10 items12: legendas e rodapé passam à segunda folha", async () => {
  const view = await renderChargeFolha("items12");
  assert.equal(num(single(view.container, "signatureLineLeft", "items12"), "y"), 804.15);
  assert.equal(num(single(view.container, "signatureLeft", "items12"), "y"), 50);
  assert.equal(num(single(view.container, "footnote", "items12"), "y"), 88);
  await view.unmount();
});

test("T-F2cw-11 items13: todos os itens e rabo completo na segunda folha", async () => {
  const view = await renderChargeFolha("items13");
  assert.equal(all(view.container, (el) => el.getAttribute("data-charge-row") !== null).length, 13);
  assert.equal(num(single(view.container, "placeDate", "items13"), "y"), 772.2);
  assert.equal(num(single(view.container, "signatureLineLeft", "items13"), "y"), 50);
  assert.equal(num(single(view.container, "signatureLeft", "items13"), "y"), 62);
  assert.equal(num(single(view.container, "footnote", "items13"), "y"), 100);
  await view.unmount();
});

test("T-F2cw-12 observationLong: duas linhas e seguidores deslocados", async () => {
  const geometry = computeTermChargesMoldGeometry(chargesFor("observationLong")!);
  assert.deepEqual(geometry.observation?.lineYs, [500, 509.2]);
  assert.equal(geometry.followersDelta, 9.2);
  const view = await renderChargeFolha("observationLong");
  assert.equal(all(view.container, (el) => el.getAttribute("data-termo") === "obsText").length, 2);
  assert.equal(num(single(view.container, "amount", "observationLong"), "y"), 584.2);
  assert.equal(num(single(view.container, "footnote", "observationLong"), "y"), 809.2);
  await view.unmount();
});

test("T-F2cw-13 nameOverflow: célula quebrada cresce sem mover o molde", () => {
  const geometry = computeTermChargesMoldGeometry(chargesFor("nameOverflow")!);
  assert.deepEqual(geometry.columnWidths.map((value: number) => Number(value.toFixed(2))), [466.7, 24.37, 17.1, 13.51, 13.61]);
  assert.deepEqual([geometry.rows[0]?.height, geometry.tableBottom, geometry.followersDelta], [82.45, 470.5, 0]);
});

// ================================================ O modal ================================================

test("T-imp-02 rota real: GET /impound-processes/<id>/release/term, e a fixture tem exatamente as chaves do DTO da F2a", async () => {
  assert.deepEqual(FIX.termKeys, T_F2A_01_KEYS, "termKeys da fixture = lista fechada do T-F2a-01");
  for (const [name, c] of Object.entries(FIX.cases)) {
    const term = c.term as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(term), T_F2A_01_KEYS.root, `${name}: chaves da raiz`);
    for (const block of ["issuer", "letterhead", "vehicle", "recipient", "yard", "amount"] as const) {
      assert.deepEqual(Object.keys(term[block]), T_F2A_01_KEYS[block], `${name}: chaves de ${block}`);
    }
  }
  installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: 200 });
  const term = await getReleaseTerm({}, PID);
  assert.deepEqual(calls, [`GET /impound-processes/${PID}/release/term`]);
  assert.deepEqual(term, FIX.cases.regular.term, "o termo chega como o servidor mandou");

  // 404 (processo de outra organização ou inexistente) vira estado de erro, sem dado.
  installFetch({ term: null, termStatus: 404, logoStatus: 200 });
  const view = await mount(comprovante());
  await settle();
  assert.match(text(view.container), /Não foi possível carregar o termo de liberação/);
  assert.equal(printSheet(view.container), undefined, "sem dado, sem folha");
  await view.unmount();
});

test("T-imp-02 logo: uma chamada à imagem da filial do termo, nenhuma ao cadastro; Imprimir só depois de decodificar; sem logo ou falha → caixa vazia", async () => {
  installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: 200 });
  printCalls = 0;
  const decode = holdDecode();
  const view = await mount(comprovante());
  await settle();
  assert.deepEqual(calls, [`GET /impound-processes/${PID}/release/term`, "GET /branches/fil-a/logo"], "termo + imagem, nada de /yards nem /branches/<id>");
  assert.equal(isDisabled(byAria(view.container, "Imprimir comprovante")), true, "imagem ainda decodificando: Imprimir bloqueado");
  assert.equal(termLogos(view.container).length, 0, "nada de imagem antes de decodificar");
  decode.open();
  await settle();
  decodeGate = null;
  const printButton = byAria(view.container, "Imprimir comprovante");
  assert.equal(isDisabled(printButton), false, "imagem decodificada: Imprimir liberado");
  const [logo] = termLogos(view.container);
  assert.ok(logo, "o logo está na folha");
  assert.equal(logo.getAttribute("href"), createdUrls[createdUrls.length - 1]);
  assert.deepEqual([num(logo, "x"), num(logo, "y"), num(logo, "width"), num(logo, "height")], [FIX.logo.x, FIX.logo.y, FIX.logo.width, FIX.logo.height], "caixa (20,15) 70×70");
  assert.equal(logo.getAttribute("aria-label"), "Logo de Remoção Exemplo Ltda");
  await press(printButton, "Imprimir comprovante");
  assert.equal(printCalls, 1);
  const shown = logo.getAttribute("href")!;
  await view.unmount();
  assert.ok(revokedUrls.includes(shown), "fechar revoga a URL do logo");

  for (const name of ["withoutObservation", "yardWithoutBranch"]) {
    const term = name === "yardWithoutBranch" ? FIX.cases.yardWithoutBranch.term : { ...FIX.cases.regular.term, letterhead: { ...(FIX.cases.regular.term.letterhead as object), hasLogo: false } };
    installFetch({ term, termStatus: 200, logoStatus: 200 });
    const semLogo = await mount(comprovante());
    await settle();
    assert.deepEqual(calls, [`GET /impound-processes/${PID}/release/term`], `${name}: nenhuma chamada de logo`);
    assert.equal(termLogos(semLogo.container).length, 0, `${name}: caixa vazia`);
    assert.equal(isDisabled(byAria(semLogo.container, "Imprimir comprovante")), false, `${name}: Imprimir liberado`);
    await semLogo.unmount();
  }

  for (const status of [500, 404]) {
    installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: status });
    const falha = await mount(comprovante());
    await settle();
    assert.ok(calls.includes("GET /branches/fil-a/logo"), `${status}: tentou a imagem`);
    assert.equal(termLogos(falha.container).length, 0, `${status}: caixa vazia`);
    assert.equal(isDisabled(byAria(falha.container, "Imprimir comprovante")), false, `${status}: Imprimir liberado`);
    await falha.unmount();
  }

  installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: 200 });
  const ilegivel = holdDecode();
  const decodeFalha = await mount(comprovante());
  await settle();
  ilegivel.fail();
  await settle();
  decodeGate = null;
  assert.equal(termLogos(decodeFalha.container).length, 0, "imagem ilegível: caixa vazia");
  assert.equal(isDisabled(byAria(decodeFalha.container, "Imprimir comprovante")), false, "imagem ilegível: Imprimir liberado");
  assert.ok(revokedUrls.includes(createdUrls[createdUrls.length - 1]), "imagem ilegível: URL revogada");
  await decodeFalha.unmount();
});

test("T-imp-02 máscara: a folha imprime o valor mascarado recebido e o aviso fica fora da folha", async () => {
  const masked = FIX.cases.masked;
  installFetch({ term: masked.term, termStatus: 200, logoStatus: 200 });
  const view = await mount(comprovante());
  await settle();
  const sheet = printSheet(view.container);
  assert.ok(sheet, "a folha está no modal");
  for (const key of ["value:ownerDocument", "value:recipientPhone"]) {
    assert.equal(text(byTermo(sheet, key)[0]), masked.expected[key], `${key}: o valor mascarado, como chegou`);
  }
  assert.match(text(view.container), /Alguns dados pessoais estão ocultos para o seu perfil/);
  assert.doesNotMatch(text(sheet), /ocultos para o seu perfil/, "o aviso não é impresso");
  await view.unmount();
});

test("T-imp-02 nada fora do molde: a folha impressa não tem os rótulos antigos, que seguem no modal fora da impressão", async () => {
  const view = await mount(comprovante({ term: FIX.cases.regular.term }));
  await settle();
  const sheet = printSheet(view.container);
  assert.ok(sheet, "a folha está no modal");
  assert.equal(all(sheet, (el) => el.getAttribute("data-termo-folha") !== null).length, 1, "a folha real está dentro do recorte de impressão");
  for (const old of FIX.oldLabelsOutsideMold) assert.ok(!text(sheet).includes(old), `fora do molde na folha: ${old}`);
  const outside = text(view.container).replace(text(sheet), "");
  for (const kept of ["Autoridade solicitante", "Relação com o veículo", "Referência do ato da autoridade", "Autorizada em", "Restituição definitiva"]) {
    assert.ok(outside.includes(kept), `continua visível no modal: ${kept}`);
  }
  assert.doesNotMatch(text(view.container), /\btenant\b|titleVariant|DEFAULT/i, "sem termo técnico na tela");
  await view.unmount();
});

test("T-imp-02 estados (B10): carregando, erro com 'Tentar de novo', acesso não permitido e emitente não cadastrado", async () => {
  installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: 200 });
  const release = holdNetwork();
  const loading = await mount(comprovante());
  assert.ok(byAria(loading.container, "Carregando o termo de liberação"), "carregando");
  assert.equal(isDisabled(byAria(loading.container, "Imprimir comprovante")), true, "carregando: Imprimir bloqueado");
  release();
  await settle();
  assert.ok(printSheet(loading.container), "carregou: a folha aparece");
  await loading.unmount();

  const server: Server = { term: FIX.cases.regular.term, termStatus: 500, logoStatus: 200 };
  installFetch(server);
  const error = await mount(comprovante());
  await settle();
  assert.match(text(error.container), /Não foi possível carregar o termo de liberação/);
  assert.equal(printSheet(error.container), undefined);
  server.termStatus = 200;
  const retry = all(error.container, (el) => el.localName === "button" && text(el).includes("Tentar de novo"))[0];
  await press(retry, "Tentar de novo");
  assert.ok(printSheet(error.container), "tentar de novo relê o termo");
  await error.unmount();

  installFetch({ term: null, termStatus: 403, logoStatus: 200 });
  const forbidden = await mount(comprovante());
  await settle();
  assert.match(text(forbidden.container), /Acesso não permitido/);
  assert.equal(printSheet(forbidden.container), undefined);
  assert.equal(isDisabled(byAria(forbidden.container, "Imprimir comprovante")), true);
  await forbidden.unmount();

  const semEmitente = await mount(comprovante({ term: FIX.cases.issuerNotConfigured.term }));
  await settle();
  assert.match(text(semEmitente.container), /Dados da empresa não cadastrados/);
  assert.doesNotMatch(text(printSheet(semEmitente.container)), /não cadastrados/, "o aviso não é impresso");
  await semEmitente.unmount();
});

test("T-imp-02 quem abre: sem release:process o botão do comprovante não existe; com ela, existe e abre o termo", async () => {
  const mountPanel = () =>
    mount(
      h(
        MemoryRouter,
        null,
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LiberacaoPanel, { process: PROCESS, statement: null, context: {}, onDone: () => undefined })))),
      ),
    );
  seed(["impound:read"]);
  installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: 200, release: RELEASE });
  const without = await mountPanel();
  await settle();
  assert.ok(calls.includes(`GET /impound-processes/${PID}/release`), "o painel carregou a liberação");
  assert.equal(byAria(without.container, "Abrir comprovante de liberação"), undefined, "sem release:process: sem botão");
  await without.unmount();

  seed(["impound:read", "release:process"]);
  installFetch({ term: FIX.cases.regular.term, termStatus: 200, logoStatus: 200, release: RELEASE });
  const withIt = await mountPanel();
  await settle();
  const open = byAria(withIt.container, "Abrir comprovante de liberação");
  assert.ok(open, "com release:process: o botão existe");
  await press(open, "Abrir comprovante de liberação");
  assert.ok(calls.includes(`GET /impound-processes/${PID}/release/term`), "abriu o termo");
  assert.ok(printSheet(withIt.container), "a folha do termo está no modal");
  await withIt.unmount();
});

// ======================================== B-LEG-M09-05 — revogar a autorização ========================================
// Estorno/revogação da liberação autorizada (decisão do dono Q2: aprovador DIFERENTE, com permissão própria). O backend
// já faz a reversão append-only (POST /release/revert, `release:revert` + `impound:transition`); aqui se prova só a ação
// de UI: quem vê o cartão, a URL e o corpo do clique, as recusas em PT-BR e o painel de volta à custódia ativa.

const PROCESS_IN_PROGRESS = { ...(PROCESS as unknown as Record<string, unknown>), status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento" };
const RELEASE_AUTHORIZED = {
  ...RELEASE,
  status: "AUTHORIZED",
  statusLabel: "Autorizada",
  authorityApprovedBy: "user-aprovador",
  releasedAt: null,
  settledTotal: null,
};
const REVERT_BUTTON = "Revogar autorização da autoridade";
const REVERT_PATH = `/impound-processes/${PID}/release/revert`;

type RevertServer = {
  release: Record<string, unknown> | null;
  processStatus: string;
  revert: { readonly status: number; readonly reason?: string };
  bodies: unknown[];
};

// Dublê da rede da revogação: a escrita do caminho de reversão é montada aqui (o `installFetch` acima recusa todo
// método não-leitura com 405). Sucesso = o backend real: a liberação sai dos status ativos (GET → 404) e o processo
// volta a ACTIVE_CUSTODY.
function installRevertFetch(server: RevertServer) {
  calls = [];
  networkGate = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const path = new URL(`http://x${raw}`).pathname;
    calls.push(`${method} ${path}`);
    if (method === "POST" && path === REVERT_PATH) {
      server.bodies.push(JSON.parse(String(init?.body ?? "{}")));
      if (server.revert.status !== 200) return apiError(server.revert.status, server.revert.reason ?? "erro");
      const revoked = { ...server.release, status: "REVOKED" };
      server.release = null;
      server.processStatus = "ACTIVE_CUSTODY";
      return json(200, { data: revoked, checks: [] });
    }
    if (method !== "GET") return apiError(405, "metodo_nao_previsto");
    if (path === `/impound-processes/${PID}/release`) {
      return server.release ? json(200, { data: server.release, checks: [] }) : apiError(404, "release_not_found");
    }
    if (path.endsWith("/legacy-billed-period")) return json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

// O processo vem do pai; `onDone` é o pai relendo o processo (aqui, o status que o dublê do servidor guarda).
function RevertHarness({ server }: { readonly server: RevertServer }) {
  const [status, setStatus] = React.useState(server.processStatus);
  return h(LiberacaoPanel, {
    process: { ...PROCESS_IN_PROGRESS, status } as never,
    statement: null,
    context: {},
    onDone: () => setStatus(server.processStatus),
  });
}

function revertServer(overrides: Partial<RevertServer> = {}): RevertServer {
  return { release: { ...RELEASE_AUTHORIZED }, processStatus: "RELEASE_IN_PROGRESS", revert: { status: 200 }, bodies: [], ...overrides };
}

async function mountRevert(server: RevertServer) {
  installRevertFetch(server);
  const view = await mount(
    h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(RevertHarness, { server }))))),
  );
  await settle();
  return view;
}

const byId = (root: MiniDomNode, id: string) => all(root, (el) => el.getAttribute("id") === id)[0];

async function typeInto(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } });
  });
}

async function fillRevert(root: MiniDomNode, reference: string, reason: string) {
  await typeInto(byId(root, "release-revert-reference"), reference);
  await typeInto(byId(root, "release-revert-reason"), reason);
}

const DUAL = ["impound:read", "release:revert", "impound:transition"];

test("T-J1-01 Cartão de revogação só com a dupla permissão", async () => {
  seed(DUAL);
  const both = await mountRevert(revertServer());
  assert.ok(calls.includes(`GET /impound-processes/${PID}/release`), "o painel carregou a liberação");
  assert.ok(byAria(both.container, REVERT_BUTTON), "com release:revert + impound:transition: o cartão aparece");
  assert.match(text(both.container), /Revogar a autorização/);
  await both.unmount();

  for (const [caso, permissions] of [
    ["só release:revert", ["impound:read", "release:revert"]],
    ["só impound:transition", ["impound:read", "impound:transition"]],
    // Admin de plataforma: o `can` da UI lhe devolve tudo, mas `release:revert` é bloqueada para os admins no backend
    // (born-block M01 + revogação 20261217020000). Sem a chave literal na sessão, nada de cartão.
    ["admin sem a chave literal", ["impound:read", "impound:transition", "platform:tenants:read"]],
  ] as const) {
    seed(permissions);
    const view = await mountRevert(revertServer());
    assert.ok(calls.includes(`GET /impound-processes/${PID}/release`), `${caso}: o painel carregou a liberação`);
    assert.equal(byAria(view.container, REVERT_BUTTON), undefined, `${caso}: o cartão não aparece`);
    assert.doesNotMatch(text(view.container), /Revogar a autorização/, `${caso}: nada do cartão no DOM`);
    await view.unmount();
  }

  // Sem autorização registrada não há o que revogar: nem com as duas chaves.
  seed(DUAL);
  const notApproved = await mountRevert(revertServer({ release: { ...RELEASE_AUTHORIZED, status: "IN_PROGRESS", authorityApprovedAt: null } }));
  assert.equal(byAria(notApproved.container, REVERT_BUTTON), undefined, "sem authorityApprovedAt: sem cartão");
  await notApproved.unmount();
});

const REVERT_REFUSALS: readonly (readonly [number, string, RegExp])[] = [
  [409, "release_authority_self_revert", /aprovador diferente/],
  [409, "release_authority_decision_missing", /Não há autorização da autoridade registrada/],
  [409, "release_already_revoked", /já foi revogada/],
  [400, "release_reason_required", /Informe o motivo da revogação/],
  [400, "release_reason_too_long", /motivo da revogação deve ter no máximo 500/],
  [400, "release_reference_required", /Informe a referência do ato/],
  [400, "release_reference_too_long", /referência do ato deve ter no máximo 120/],
  [422, "fiscal_rito_required", /rito fiscal/],
];

test("T-J1-02 Recusas do estorno viram mensagem PT-BR", async () => {
  for (const [status, reason, expected] of REVERT_REFUSALS) {
    seed(DUAL);
    const server = revertServer({ revert: { status, reason } });
    const view = await mountRevert(server);
    await fillRevert(view.container, "Ofício 0002/2026", "Ordem judicial suspendeu a restituição.");
    await press(byAria(view.container, REVERT_BUTTON), REVERT_BUTTON);
    assert.ok(calls.includes(`POST ${REVERT_PATH}`), `${reason}: o clique chamou a revogação`);
    const shown = text(view.container);
    assert.match(shown, expected, `${reason}: frase PT-BR específica`);
    assert.doesNotMatch(shown, new RegExp(reason), `${reason}: a razão técnica não vaza`);
    assert.doesNotMatch(shown, /O estado do processo mudou|Não foi possível concluir a ação de liberação/, `${reason}: não cai no genérico`);
    assert.ok(byAria(view.container, REVERT_BUTTON), `${reason}: o cartão continua (a recusa não muda o estado)`);
    await view.unmount();
  }
});

test("T-J1-03 Clique confirma e volta a processo em custódia ativa", async () => {
  seed(DUAL);
  const server = revertServer();
  const view = await mountRevert(server);

  // Referência e motivo são obrigatórios: com um deles vazio, o botão não dispara.
  await fillRevert(view.container, "   ", "Ordem judicial suspendeu a restituição.");
  assert.equal(isDisabled(byAria(view.container, REVERT_BUTTON)), true, "referência vazia: botão bloqueado");
  await fillRevert(view.container, "Ofício 0002/2026", "");
  assert.equal(isDisabled(byAria(view.container, REVERT_BUTTON)), true, "motivo vazio: botão bloqueado");
  assert.equal(calls.filter((call) => call.startsWith("POST")).length, 0, "nada foi enviado");
  assert.equal(String(propsOf(byId(view.container, "release-revert-reference")!).maxLength), "120");
  assert.equal(String(propsOf(byId(view.container, "release-revert-reason")!).maxLength), "500");

  await fillRevert(view.container, " Ofício 0002/2026 ", " Ordem judicial suspendeu a restituição. ");
  await press(byAria(view.container, REVERT_BUTTON), REVERT_BUTTON);
  assert.deepEqual(
    calls.filter((call) => call.startsWith("POST")),
    [`POST ${REVERT_PATH}`],
    "uma chamada, na URL /release/revert",
  );
  assert.deepEqual(server.bodies.map((body) => ({ ...(body as Record<string, unknown>), client_action_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String((body as Record<string, unknown>).client_action_id)) })), [{ reason: "Ordem judicial suspendeu a restituição.", reference: "Ofício 0002/2026", client_action_id: true }], "corpo { reason, reference, client_action_id UUID }");
  const getsAfter = calls.slice(calls.indexOf(`POST ${REVERT_PATH}`) + 1);
  assert.ok(getsAfter.includes(`GET /impound-processes/${PID}/release`), "a liberação foi relida depois do clique");
  assert.equal(byAria(view.container, REVERT_BUTTON), undefined, "o cartão sai");
  assert.ok(byAria(view.container, "Iniciar liberação"), "o painel voltou ao estágio start (custódia ativa)");
  await view.unmount();
});

// B-LEG-M01-05 (fatia 05c, D6) — o servidor exige `client_action_id` UUID na revogação desde o trem #1005; sem ele, todo
// pedido dava 400 `invalid_client_action_id`. O cartão cria o id UMA vez e o repete em todo reenvio do mesmo cartão.
test("B-LEG-M09-05 — revogar: corpo { reason, reference, client_action_id } com UUID e o mesmo id no reenvio", async () => {
  seed(DUAL);
  const server = revertServer({ revert: { status: 503, reason: "service_unavailable" } });
  const view = await mountRevert(server);
  await fillRevert(view.container, "Ofício 0003/2026", "Ordem judicial suspendeu a restituição.");
  await press(byAria(view.container, REVERT_BUTTON), REVERT_BUTTON);
  assert.ok(byAria(view.container, REVERT_BUTTON), "a falha mantém o cartão para reenviar");
  server.revert = { status: 200 };
  await press(byAria(view.container, REVERT_BUTTON), REVERT_BUTTON);
  assert.equal(server.bodies.length, 2, "dois envios do mesmo cartão");
  const [first, second] = server.bodies as Record<string, unknown>[];
  assert.match(String(first!.client_action_id), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "client_action_id é UUID");
  assert.deepEqual(first, { reason: "Ordem judicial suspendeu a restituição.", reference: "Ofício 0003/2026", client_action_id: first!.client_action_id }, "corpo exato");
  assert.equal(second!.client_action_id, first!.client_action_id, "o reenvio repete o mesmo id");
  assert.equal(byAria(view.container, REVERT_BUTTON), undefined, "o segundo envio revogou");
  await view.unmount();

  // As duas recusas da idempotência viram frase de negócio, sem o código interno.
  for (const [status, reason, expected] of [
    [400, "invalid_client_action_id", /Recarregue o dossiê e tente de novo/],
    [409, "revert_client_action_payload_mismatch", /já foi registrado com outros dados/],
  ] as const) {
    seed(DUAL);
    const refused = await mountRevert(revertServer({ revert: { status, reason } }));
    await fillRevert(refused.container, "Ofício 0004/2026", "Motivo da revogação.");
    await press(byAria(refused.container, REVERT_BUTTON), REVERT_BUTTON);
    const shown = text(refused.container);
    assert.match(shown, expected, `${reason}: frase de negócio`);
    assert.doesNotMatch(shown, new RegExp(reason), `${reason}: o código interno não vaza`);
    await refused.unmount();
  }
});

test("B05-D01: comprovante de reparo imprime data e hora da saída em todas as variantes", async () => {
  const releasedAt = new Date(2026, 11, 30, 15, 22, 11).toISOString();
  for (const titleVariant of ["DEFAULT", "PRF"]) {
    for (const receivedTotal of [null, "0.00", "150.00"]) {
      const base = Object.values(FIX.cases)[0]!.term;
      const term = { ...base, kind: "FOR_REPAIR", titleVariant, charges: null, amount: { receivedTotal, paidAt: "2026-01-01T00:00:00Z", releasedAt } };
      const view = await mount(h(TermoLiberacaoFolha, { term: term as never, judicialBalance: receivedTotal }));
      assert.match(text(view.container), /Data da Saída: 30\/12\/2026 às 15:22:11/);
      assert.doesNotMatch(text(view.container), /Data do Recebimento/);
      await view.unmount();
    }
  }
});
