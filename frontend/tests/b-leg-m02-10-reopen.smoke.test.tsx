import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-10 fatia 10d — correção de vistoria no dossiê web, nas 3 aparências aprovadas
// (`screen-refs/vistoria-correcao-3opcoes.reference.html`, EMENDA 10d-AP). Q5=A/Q6=A: a gestão reabre o checklist do guincho
// (`checklist_runs:reopen`); D-DONO-1112-CORRIGE-VISTORIA-IGUAL-AO-VELHO: quem vistoria corrige a vistoria de recepção
// (`impound:inspect`). Os testes rodam a View em SSR (padrão do módulo), os diálogos no mini-DOM do repositório e o serviço
// com o `fetch` como único dublê.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { renderToString } = await import("react-dom/server");
const { createRoot } = await import("react-dom/client");
const { VehicleDossieView, dossieTabsFor, useVistoriaCorrecaoAppearance, VISTORIA_CORRECAO_APPEARANCE_KEY } = await import(
  "../src/modules/patios/processes/components/VehicleDossieModal"
);
const { InspectionCorrectionDialog, correctionReasonError, buildInspectionVersionChain } = await import("../src/modules/patios/processes/components/InspectionSection");
const { ChecklistReopenDialog, buildVistoriaRows, vistoriaIndicators } = await import("../src/modules/patios/processes/components/ChecklistRunsPanel");
const { adaptInspectionVersionsResponse, InspectionVersionContractError } = await import("../src/modules/patios/processes/processes.adapter");
const { correctInspection, buildInspectionCorrectionBody } = await import("../src/modules/patios/processes/processes.service");
const { reopenChecklistRun, describeChecklistReopen, isBillableChecklistEvent } = await import("../src/modules/checklists/checklist-runtime.service");
const { APPEARANCE_SCREENS } = await import("../src/modules/appearance/appearance.registry");
const { defaultAppearanceFor, readScreenAppearance } = await import("../src/modules/appearance/appearance.storage");

type ViewProps = import("../src/modules/patios/processes/components/VehicleDossieModal").VehicleDossieViewProps;
type CorrectionProps = import("../src/modules/patios/processes/components/VehicleDossieModal").DossieCorrectionProps;
type InspectionVersionItem = import("../src/modules/patios/processes/processes.types").InspectionVersionItem;
type ChecklistRunSummaryItem = import("../src/modules/patios/processes/processes.types").ChecklistRunSummaryItem;
type InspectionView = import("../src/modules/patios/processes/processes.types").InspectionView;
type Appearance = import("../src/modules/appearance/appearance.storage").Appearance;

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ─── fixtures (fictícias; ids são UUID para provar que nenhum vira texto na tela) ───
const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440000";
const TENANT_ID = "7d1f0f4e-1b2a-4c3d-9e8f-0a1b2c3d4e5f";
const AUTHOR_ID = "aa11bb22-cc33-4d44-8e55-ff6677889900";
const V1_ID = "b1b1b1b1-0000-4000-8000-000000000001";
const V2_ID = "b2b2b2b2-0000-4000-8000-000000000002";
const RUN_OLD = "c1c1c1c1-0000-4000-8000-000000000001";
const RUN_NEW = "c2c2c2c2-0000-4000-8000-000000000002";
const RUN_DELIVERY = "c3c3c3c3-0000-4000-8000-000000000003";
const UUIDS = [PROCESS_ID, TENANT_ID, AUTHOR_ID, V1_ID, V2_ID, RUN_OLD, RUN_NEW, RUN_DELIVERY];
const REASON = "Hodômetro digitado errado: o painel mostra 48.210 km.";
const NOW = new Date("2026-12-11T13:42:00.000Z");

const PROCESS = {
  id: PROCESS_ID,
  vehiclePlate: "EXM2B45",
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "prof-1",
  status: "ACTIVE_CUSTODY",
  statusLabel: "Custódia ativa",
  enteredAt: "2026-12-03T10:00:00.000Z",
  frozenAt: null,
  originAuthority: "DETRAN-SP",
  custodySeqHead: 3,
  createdAt: "2026-12-03T10:00:00.000Z",
  vehicleChassis: null,
  vehicleRenavam: null,
  vehicleBrand: "VW",
  vehicleModel: "Gol",
  vehicleColor: "Prata",
  vehicleYear: 2018,
  unidentifiedReason: null,
  originAgentName: null,
  authorityCaseNumber: null,
  incidentReportNumber: null,
  legalBasis: null,
  serviceOrderId: null,
  custodyHashHead: "seal",
  updatedAt: "2026-12-05T12:00:00.000Z",
} as unknown as NonNullable<ViewProps["process"]>;

const LAUDO_1 = {
  inspectedAt: "2026-12-03T12:40:00.000Z",
  agentName: "Operação do pátio",
  bodyworkState: "Risco na porta traseira esquerda",
  paintState: "Desgaste no capô",
  tiresState: "Bons",
  internalObjects: "Estepe e macaco",
  missingEquipment: "Triângulo",
  odometerKm: "4821",
  observations: "Sem chave reserva.",
  signerName: "Condutor",
  signatureStatus: "SIGNED" as const,
  signedAt: "2026-12-03T12:45:00.000Z",
  completedAt: "2026-12-03T12:50:00.000Z",
};
const LAUDO_2 = { ...LAUDO_1, odometerKm: "48210" };

const V1: InspectionVersionItem = { id: V1_ID, version: 1, state: "ORIGINAL", stateLabel: "Original", reason: null, previousVersionId: null, createdAt: "2026-12-03T12:50:00.000Z", laudo: LAUDO_1 };
const V2: InspectionVersionItem = { id: V2_ID, version: 2, state: "CORRECTION", stateLabel: "Correção", reason: REASON, previousVersionId: V1_ID, createdAt: "2026-12-05T17:12:00.000Z", laudo: LAUDO_2 };

const INSPECTION: InspectionView = {
  inspection: {
    id: "insp-1",
    processId: PROCESS_ID,
    ...LAUDO_2,
    signatureStatusLabel: "Assinada",
  },
  photos: [],
  requiredSets: [],
  complete: true,
  stages: [],
  positions: [],
};

function run(partial: Partial<ChecklistRunSummaryItem> & Pick<ChecklistRunSummaryItem, "id">): ChecklistRunSummaryItem {
  return {
    templateId: "t-1",
    templateName: "Checklist de remoção — veículo leve",
    templateVersion: 4,
    role: null,
    status: "completed",
    relatedEntityType: null,
    relatedEntityId: null,
    startedAt: "2026-12-03T11:40:00.000Z",
    completedAt: "2026-12-03T12:05:00.000Z",
    reopenedFromRunId: null,
    supersededByRunId: null,
    currentRunId: null,
    ...partial,
  };
}

const RUNS: ChecklistRunSummaryItem[] = [
  run({ id: RUN_NEW, status: "in_progress", startedAt: "2026-12-04T13:05:00.000Z", completedAt: null, reopenedFromRunId: RUN_OLD }),
  run({ id: RUN_DELIVERY, templateName: "Checklist de entrega no pátio", templateVersion: 2, startedAt: "2026-12-03T12:12:00.000Z", completedAt: "2026-12-03T12:30:00.000Z" }),
  run({ id: RUN_OLD, status: "completed_with_divergence", supersededByRunId: RUN_NEW, currentRunId: RUN_NEW }),
];

const noop = () => {};

function correctionProps(overrides: Partial<CorrectionProps> = {}): CorrectionProps {
  return {
    appearance: "A",
    versions: { currentVersion: 2, items: [V1, V2] },
    versionsLoading: false,
    versionsError: null,
    versionsDenied: false,
    versionsLoadedAt: "2026-12-11T13:40:00.000Z",
    checklistLoadedAt: "2026-12-11T13:40:00.000Z",
    canReopen: true,
    canCorrect: true,
    focusKey: null,
    notice: null,
    onReloadVersions: noop,
    onRequestReopen: noop,
    onRequestCorrect: noop,
    now: NOW,
    ...overrides,
  };
}

function baseProps(overrides: Partial<ViewProps> = {}): ViewProps {
  return {
    canRead: true,
    loading: false,
    error: null,
    notFound: false,
    process: PROCESS,
    events: [],
    verify: null,
    inspection: INSPECTION,
    yardName: "Pátio Sul",
    currentSpot: { code: "A-01" },
    statement: null,
    statementLoading: false,
    statementError: null,
    statementDenied: false,
    canCreateCharge: false,
    canTransition: false,
    canReadChecklist: true,
    checklistRuns: RUNS,
    checklistLoading: false,
    checklistError: null,
    checklistDenied: false,
    historyItems: [],
    historyLoading: false,
    historyError: null,
    context: {},
    activeTab: "inspection",
    onTabChange: noop,
    onReload: noop,
    onReloadStatement: noop,
    onReloadChecklist: noop,
    onReloadHistory: noop,
    onReloadAll: noop,
    onLaunchCharge: noop,
    onPrint: noop,
    printReady: true,
    ...overrides,
  };
}

function render(view: Partial<ViewProps> = {}, correction: Partial<CorrectionProps> = {}): string {
  return renderToString(React.createElement(VehicleDossieView, baseProps({ ...view, correction: correctionProps(correction) })));
}

/** Texto visível: sem marcação, sem atributos. */
function visible(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
}

/** As telas das 3 aparências onde vivem as vistorias (A: duas abas; B e C: uma aba juntando as duas). */
function screensFor(appearance: Appearance, view: Partial<ViewProps> = {}, correction: Partial<CorrectionProps> = {}): string[] {
  if (appearance === "A") {
    return [render({ ...view, activeTab: "inspection" }, { ...correction, appearance }), render({ ...view, activeTab: "checklist" }, { ...correction, appearance })];
  }
  return [render({ ...view, activeTab: "vistorias" }, { ...correction, appearance })];
}

// ─── fetch dublê ───
type Captured = { url: string; method: string; body: Record<string, unknown> | null };
function installFetch(respond: (url: string) => { status: number; body: unknown }): Captured[] {
  const calls: Captured[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    const reply = respond(url);
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

// ─── mini-DOM ───
async function mount(element: unknown): Promise<{ container: MiniDomElement; rerender: (next: unknown) => Promise<void>; unmount: () => Promise<void> }> {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element as Parameters<typeof root.render>[0]));
  await settle();
  return {
    container,
    rerender: async (next) => {
      await act(async () => root.render(next as Parameters<typeof root.render>[0]));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const button = (container: MiniDomElement, label: RegExp) => elements(container, (el) => el.localName === "button" && label.test(text(el)))[0];
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "botão ausente");
  await act(async () => {
    if (propsOf(el).disabled === true) return;
    (propsOf(el).onClick as () => void)();
  });
  await settle();
}
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
}
const byAttr = (container: MiniDomElement, name: string, value: string) => elements(container, (el) => el.getAttribute(name) === value)[0];

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════

test("T-10a: gestão vê e executa correção com motivo 5–500; perfil sem permissão não vê ação", async () => {
  // (1) com as permissões, a ação aparece nas 3 aparências
  const [aInspection, aChecklist] = screensFor("A");
  assert.match(visible(aInspection), /Corrigir vistoria/);
  assert.match(visible(aChecklist), /Reabrir para correção/);
  const b = screensFor("B")[0];
  assert.match(visible(b), /Corrigir de novo/, "B abre a versão vigente da recepção com a ação");
  const c = render({ activeTab: "vistorias" }, { appearance: "C", focusKey: `checklist-${RUN_DELIVERY}` });
  assert.match(visible(c), /Reabrir para correção/, "C: a linha do checklist concluído traz a ação no detalhe");

  // (2) sem `impound:inspect` e sem `checklist_runs:reopen`: nenhuma ação, faixa "Só consulta"
  for (const appearance of ["A", "B", "C"] as const) {
    for (const html of screensFor(appearance, {}, { canCorrect: false, canReopen: false, focusKey: appearance === "C" ? `checklist-${RUN_DELIVERY}` : null })) {
      const shown = visible(html);
      assert.doesNotMatch(shown, /Corrigir vistoria|Corrigir de novo/, `${appearance}: sem impound:inspect, sem Corrigir`);
      assert.doesNotMatch(shown, /Reabrir para correção/, `${appearance}: sem checklist_runs:reopen, sem Reabrir`);
      assert.match(shown, /Só consulta/, `${appearance}: a faixa explica`);
    }
  }
  // (2b) as duas permissões são independentes: quem vistoria corrige a recepção, mas não reabre o checklist
  const inspectorOnly = screensFor("A", {}, { canCorrect: true, canReopen: false });
  assert.match(visible(inspectorOnly[0]), /Corrigir vistoria/);
  assert.doesNotMatch(visible(inspectorOnly[1]), /Reabrir para correção/);

  // (3) o motivo vale de 5 a 500
  assert.ok(correctionReasonError("abc"));
  assert.ok(correctionReasonError("    a   "));
  assert.equal(correctionReasonError("abcde"), null);
  assert.equal(correctionReasonError("x".repeat(500)), null);
  assert.ok(correctionReasonError("x".repeat(501)));

  // (4) executa: o diálogo manda só o que mudou, com a versão que viu; motivo curto não envia
  const submitted: unknown[] = [];
  const view = await mount(
    React.createElement(InspectionCorrectionDialog, {
      current: V2,
      onClose: noop,
      onReload: noop,
      onSubmit: async (input: unknown) => {
        submitted.push(input);
        return { ok: true };
      },
    }),
  );
  await type(byAttr(view.container, "data-campo", "odometerKm"), "48215");
  await type(byAttr(view.container, "id", "motivo-correcao-vistoria"), "abc");
  await click(button(view.container, /Salvar como versão 3/));
  assert.equal(submitted.length, 0, "motivo curto não envia");
  assert.match(text(view.container), /pelo menos 5 caracteres/);
  await type(byAttr(view.container, "id", "motivo-correcao-vistoria"), "Hodômetro com dígito trocado");
  await click(button(view.container, /Salvar como versão 3/));
  assert.deepEqual(submitted, [{ reason: "Hodômetro com dígito trocado", expectedVersion: 2, changes: { odometerKm: "48215" } }]);
  await view.unmount();

  // (5) o serviço chama a rota da 10b com o corpo do contrato (snake_case, só o que mudou)
  const calls = installFetch(() => ({ status: 201, body: { data: { version: apiVersion(3, "CORRECTION", REASON), previous: apiVersion(2, "CORRECTION", REASON) } } }));
  const result = await correctInspection({ token: "t", tenantId: TENANT_ID }, PROCESS_ID, { reason: " Corrigido ", expectedVersion: 2, changes: { odometerKm: "48215" } });
  assert.equal(result.version.version, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, new RegExp(`/impound-processes/${PROCESS_ID}/inspection/versions$`));
  assert.deepEqual(calls[0].body, { reason: "Corrigido", expected_version: 2, odometer_km: "48215" });
});

function apiVersion(version: number, state: "ORIGINAL" | "CORRECTION", reason: string | null) {
  return {
    id: version === 1 ? V1_ID : V2_ID,
    processId: PROCESS_ID,
    inspectionId: "insp-1",
    tenantId: TENANT_ID,
    version,
    state,
    stateLabel: state === "CORRECTION" ? "Correção" : "Original",
    reason,
    authorId: AUTHOR_ID,
    previousVersionId: version > 1 ? V1_ID : null,
    createdAt: "2026-12-05T17:12:00.000Z",
    inspection: { ...LAUDO_1, completedBy: AUTHOR_ID, photos: [{ attachmentId: "d4d4d4d4-0000-4000-8000-000000000004", stage: "ENTRY", position: "FRONT" }] },
  };
}

test("T-10b: versão anterior permanece visível após correção e stale preserva o formulário", async () => {
  // A: a lista "Versões desta vistoria" traz a v1 (original) ao lado da v2 com o motivo, e o laudo mostra o "antes"
  const [aInspection] = screensFor("A");
  const shownA = visible(aInspection);
  assert.match(shownA, /Versões desta vistoria/);
  assert.match(aInspection, /data-versao="1"/, "A: a versão 1 segue na lista");
  assert.match(aInspection, /data-versao="2"/);
  assert.match(shownA, /Laudo como foi concluído na recepção/);
  assert.ok(shownA.includes(REASON), "o motivo da correção aparece");
  assert.match(shownA, /antes:\s*4\.821/, "o campo corrigido mostra o valor anterior");
  // B e C: a v1 continua como "Versão substituída" na lista
  for (const appearance of ["B", "C"] as const) {
    const shown = visible(screensFor(appearance)[0]);
    assert.match(shown, /Vistoria de recepção v1/, `${appearance}: a v1 da recepção continua listada`);
    assert.match(shown, /Versão substituída/);
  }
  const rows = buildVistoriaRows(buildInspectionVersionChain(INSPECTION, { currentVersion: 2, items: [V1, V2] }), RUNS);
  assert.deepEqual(
    rows.filter((row) => row.kind === "inspection").map((row) => [row.version, row.current]),
    [
      [2, true],
      [1, false],
    ],
  );

  // stale: o 409 não apaga o preenchimento; recarregar a vistoria (versão nova) destrava com o mesmo preenchimento
  let attempts = 0;
  const onSubmit = async () => {
    attempts += 1;
    return { ok: false as const, stale: true, message: "corrigida por outra pessoa" };
  };
  const props = { current: V2, onClose: noop, onReload: noop, onSubmit };
  const view = await mount(React.createElement(InspectionCorrectionDialog, props));
  await type(byAttr(view.container, "data-campo", "odometerKm"), "48299");
  await type(byAttr(view.container, "id", "motivo-correcao-vistoria"), "Ajuste do hodômetro");
  await click(button(view.container, /Salvar como versão 3/));
  assert.equal(attempts, 1);
  assert.match(text(view.container), /corrigida por outra pessoa enquanto você editava/);
  assert.equal(propsOf(byAttr(view.container, "data-campo", "odometerKm")).value, "48299", "o campo digitado continua");
  assert.equal(propsOf(byAttr(view.container, "id", "motivo-correcao-vistoria")).value, "Ajuste do hodômetro", "o motivo continua");
  assert.equal(propsOf(button(view.container, /Salvar como versão/)).disabled, true, "não reenvia sobre a versão velha");
  const V3: InspectionVersionItem = { ...V2, id: "v3", version: 3, laudo: { ...LAUDO_2, tiresState: "Gastos" } };
  await view.rerender(React.createElement(InspectionCorrectionDialog, { ...props, current: V3 }));
  assert.doesNotMatch(text(view.container), /corrigida por outra pessoa enquanto você editava/);
  assert.equal(propsOf(byAttr(view.container, "data-campo", "odometerKm")).value, "48299", "o preenchimento sobrevive ao recarregar");
  assert.notEqual(propsOf(button(view.container, /Salvar como versão 4/)).disabled, true);
  await view.unmount();
});

test("T-10c: loading, vazio, erro, acesso negado e dados desatualizados aparecem nas três aparências", () => {
  for (const appearance of ["A", "B", "C"] as const) {
    // carregando
    for (const html of screensFor(appearance, { checklistRuns: [], checklistLoading: true }, { versions: null, versionsLoading: true })) {
      assert.match(html, /aria-busy="true"/, `${appearance}: carregando`);
    }
    // vazio (nada concluído)
    const empty = screensFor(appearance, { inspection: null, checklistRuns: [] }, { versions: { currentVersion: 1, items: [] } }).map(visible).join(" | ");
    assert.match(empty, appearance === "A" ? /Vistoria de recepção ainda não registrada[\s\S]*Nenhum checklist do guincho vinculado/ : /Nenhuma vistoria concluída ainda/, `${appearance}: vazio`);
    // erro sem dado
    const error = screensFor(appearance, { checklistRuns: [], checklistError: "falhou" }, { versions: null, versionsError: "falhou" }).map(visible).join(" | ");
    assert.match(error, /Não foi possível carregar/, `${appearance}: erro`);
    assert.match(error, /Tentar novamente/);
    // acesso negado
    const denied = screensFor(appearance, { checklistRuns: [], checklistDenied: true }, { versions: null, versionsDenied: true }).map(visible).join(" | ");
    assert.match(denied, /Sem acesso/, `${appearance}: acesso negado`);
    // dados desatualizados: há dado na tela e a atualização falhou → faixa + ações travadas
    const stale = screensFor(appearance, { checklistError: "falhou" }, { versionsError: "falhou" });
    for (const html of stale) {
      assert.match(html, /data-state="stale"/, `${appearance}: faixa de desatualizado`);
      assert.match(visible(html), /Dados desatualizados/);
    }
  }
  // o dossiê inteiro sem impound:read
  assert.match(visible(renderToString(React.createElement(VehicleDossieView, baseProps({ canRead: false, correction: correctionProps() })))), /Sem acesso ao dossiê/);
});

test("T-10d: opção C não mostra Correções no pátio sem contagem real do servidor", () => {
  for (const appearance of ["A", "B", "C"] as const) {
    for (const html of screensFor(appearance)) {
      const shown = visible(html);
      assert.doesNotMatch(shown, /Correções no pátio/, `${appearance}: sem o painel semanal`);
      assert.doesNotMatch(shown, /Exemplo|exemplo|8 semanas/, `${appearance}: nenhum número de exemplo`);
    }
  }
  // a C com correção em andamento mostra os passos (do status e das datas reais), nunca a tendência
  const c = visible(screensFor("C")[0]);
  assert.match(c, /Correção em andamento/);
  assert.match(c, /Guincheiro corrigindo/);
  // os indicadores vêm só das duas listas: 3 vigentes (recepção + 2 checklists), 1 correção concluída, 1 aguardando, 2 anteriores
  const indicators = vistoriaIndicators(buildVistoriaRows([V1, V2], RUNS), NOW);
  assert.deepEqual(
    indicators.map((item) => [item.key, item.value]),
    [
      ["vigentes", 3],
      ["correcoes", 1],
      ["aguardando", 1],
      ["anteriores", 2],
    ],
  );
});

test("T-10e: payload e tela não expõem tenant, path, bucket, storage key, base64, bytes ou UUID cru", async () => {
  // a resposta do servidor passa pela allowlist: autor, quem concluiu, organização e ids de anexo ficam fora
  const adapted = adaptInspectionVersionsResponse({ data: { currentVersion: 2, items: [apiVersion(2, "CORRECTION", REASON), apiVersion(1, "ORIGINAL", null)] } });
  const serialized = JSON.stringify(adapted);
  for (const forbidden of [TENANT_ID, AUTHOR_ID, "d4d4d4d4", "tenantId", "authorId", "completedBy", "attachmentId", "photos"]) {
    assert.ok(!serialized.includes(forbidden), `allowlist: ${forbidden} não chega à tela`);
  }
  assert.deepEqual(
    adapted.items.map((item) => item.version),
    [1, 2],
  );
  // contrato quebrado fica do lado fechado
  assert.throws(() => adaptInspectionVersionsResponse({ data: { currentVersion: 2, items: [{ ...apiVersion(2, "CORRECTION", REASON), state: "OUTRO" }] } }), InspectionVersionContractError);
  assert.throws(() => adaptInspectionVersionsResponse({ data: { items: [] } }), InspectionVersionContractError);

  // o corpo do POST só leva o motivo, a versão vista e os campos do laudo
  const body = buildInspectionCorrectionBody({ reason: "Motivo válido", expectedVersion: 2, changes: { observations: "", tiresState: "Gastos" } });
  assert.deepEqual(Object.keys(body).sort(), ["expected_version", "observations", "reason", "tires_state"]);
  assert.equal(body.observations, null, "vazio limpa o campo");

  // a tela, nas 3 aparências e com o detalhe aberto, não mostra id cru, organização nem termo técnico
  const screens = [
    ...screensFor("A"),
    render({ activeTab: "checklist" }, { appearance: "A", focusKey: `checklist-${RUN_OLD}` }),
    ...screensFor("B"),
    render({ activeTab: "vistorias" }, { appearance: "C", focusKey: "recepcao-2" }),
    render({ activeTab: "vistorias" }, { appearance: "C", focusKey: `checklist-${RUN_NEW}` }),
  ];
  for (const html of screens) {
    const shown = visible(html);
    for (const id of UUIDS) assert.ok(!shown.includes(id), `UUID ${id} não aparece como texto`);
    assert.doesNotMatch(shown, /tenant|bucket|storage|base64|checklist_run|impound|inspection_/i, "nenhum termo técnico na tela");
  }
  // e o diálogo de reabrir só manda o motivo e a chave da ação
  const calls = installFetch(() => ({ status: 201, body: { data: { run: { id: RUN_NEW, status: "in_progress" }, answers: [], attachments: [], markers: [], acknowledgements: [], previousRunId: RUN_DELIVERY } } }));
  const view = await mount(
    React.createElement(ChecklistReopenDialog, {
      runs: RUNS,
      initialRunId: RUN_DELIVERY,
      onClose: noop,
      onSubmit: async (runId: string, reason: string, clientActionId: string) => {
        await reopenChecklistRun({ token: "t", tenantId: TENANT_ID, role: "manager", permissions: [] }, runId, { reason, clientActionId });
        return { ok: true };
      },
    }),
  );
  await type(byAttr(view.container, "id", "motivo-reabertura-checklist"), "A avaria do para-choque não foi marcada");
  await click(button(view.container, /^\s*Reabrir para correção\s*$/));
  await click(button(view.container, /^\s*Reabrir para correção\s*$/));
  await view.unmount();
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, new RegExp(`/mobile/checklist-runs/${RUN_DELIVERY}/reopen$`));
  assert.deepEqual(Object.keys(calls[0].body ?? {}).sort(), ["client_action_id", "reason"]);
  assert.equal(calls[0].body?.client_action_id, calls[1].body?.client_action_id, "o reenvio usa a MESMA chave da ação (idempotente)");
});

test("T-11d: correção não é apresentada como nova unidade faturável", async () => {
  installFetch(() => ({ status: 201, body: { data: { run: { id: RUN_NEW, status: "in_progress", reopenedFromRunId: RUN_DELIVERY }, answers: [], attachments: [], markers: [], acknowledgements: [], previousRunId: RUN_DELIVERY } } }));
  const outcome = await reopenChecklistRun({ token: "t", tenantId: TENANT_ID, role: "manager", permissions: [] }, RUN_DELIVERY, { reason: "Faltou a avaria", clientActionId: "acao-1" });
  assert.equal(outcome.successorRunId, RUN_NEW);
  assert.equal(outcome.previousRunId, RUN_DELIVERY);
  assert.equal(isBillableChecklistEvent(outcome.event), false, "a reabertura não é o evento faturado");
  const described = describeChecklistReopen(outcome);
  assert.equal(described.label, "Correção (nova versão)");
  assert.match(described.message, /não conta como checklist novo/);
  assert.doesNotMatch(described.message, /checklist novo foi criado/i);
  // e a lista não rotula a sucessora como checklist novo: é a versão 2 da mesma cadeia, "Reaberta para correção"
  const successor = buildVistoriaRows([], RUNS).find((row) => row.run?.id === RUN_NEW);
  assert.equal(successor?.version, 2);
  assert.equal(successor?.act, "Reaberta para correção");
});

test("T-10f: o padrão da aparência vistoria-correcao é A (EMENDA 10d-AP) e as 3 estão no registro", () => {
  assert.equal(VISTORIA_CORRECAO_APPEARANCE_KEY, "vistoria-correcao");
  assert.equal(defaultAppearanceFor("vistoria-correcao"), "A");
  assert.equal(readScreenAppearance(null, "vistoria-correcao"), "A", "sem escolha gravada, a tela abre na A");
  const entry = APPEARANCE_SCREENS.find((screen) => screen.key === "vistoria-correcao");
  assert.ok(entry);
  assert.deepEqual(
    entry.options.map((option) => `${option.value} · ${option.label}`),
    ["A · Nas abas de hoje, ação no cartão", "B · Indicadores, linha das versões e comparação", "C · Blocos clicáveis e linhas que abrem"],
  );
  // sem provedores (render isolado), o hook do contêiner cai no padrão da tela
  let seen: Appearance | null = null;
  function Probe() {
    seen = useVistoriaCorrecaoAppearance();
    return null;
  }
  renderToString(React.createElement(Probe));
  assert.equal(seen, "A");
  // A mantém as abas de hoje; B e C juntam as duas numa só
  assert.deepEqual(dossieTabsFor(true, "A").map((tab) => tab.id).filter((id) => ["inspection", "checklist", "vistorias"].includes(id)), ["inspection", "checklist"]);
  for (const appearance of ["B", "C"] as const) {
    const ids = dossieTabsFor(true, appearance).map((tab) => tab.id);
    assert.ok(ids.includes("vistorias") && !ids.includes("inspection") && !ids.includes("checklist"), `${appearance}: uma aba "Vistorias e correções"`);
  }
});
