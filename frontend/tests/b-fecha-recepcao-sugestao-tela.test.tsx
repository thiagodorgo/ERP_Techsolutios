import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-FECHA-RECEPCAO-TELA (F2) — sugestões da vistoria do app na janela "Recepção do veículo", com o serviço e o cliente HTTP reais do front
// contra um servidor simulado que segue o contrato (revisão nova a cada gravação, conflito pela revisão, 404 sem vistoria,
// foto idempotente pela chave de reenvio). DOM mínimo do repositório, zero dependência nova.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useNavigate } = await import("react-router-dom");
const { RecepcaoDialog, RecepcaoPanel, useInspectionReading } = await import("../src/modules/patios/processes/components/RecepcaoPanel");
const { VehicleDossieModal, VehicleDossieView } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { adaptInspectionResponse } = await import("../src/modules/patios/processes/processes.adapter");
const logic = await import("../src/modules/patios/processes/recepcao.logic");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

type Json = Record<string, any>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const h = React.createElement as unknown as (type: unknown, props?: unknown, ...children: unknown[]) => never;
const act = (React as unknown as { act: ActFn }).act;
const settle = async (rounds = 10) => {
  for (let round = 0; round < rounds; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const ID = "00000000-0000-4000-8000-0000000000f1";
const SETS = [
  ["FRONT", "Frente do veículo", "Enquadre a frente."],
  ["ROOF", "Teto", "Enquadre o teto."],
] as const;
const PERMISSIONS = ["impound:read", "impound:inspect", "impound:transition", "screen:patios:processo:fotos"];
const COMPLETE_DRAFT = {
  bodyworkState: "Sem avarias aparentes",
  paintState: "Sem riscos aparentes",
  tiresState: "Em bom estado",
  internalObjects: "Nenhum",
  missingEquipment: "Nenhum",
};
const FIELD_OF_BODY: Record<string, string> = {
  inspected_at: "inspectedAt",
  agent_name: "agentName",
  bodywork_state: "bodyworkState",
  paint_state: "paintState",
  tires_state: "tiresState",
  internal_objects: "internalObjects",
  missing_equipment: "missingEquipment",
  odometer_km: "odometerKm",
  observations: "observations",
  signer_name: "signerName",
  signature_status: "signatureStatus",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "IMPOUND", reason, message: "technical message" } });

/** O servidor simulado: guarda a vistoria e registra tudo o que a tela mandou. */
function createServer(initial?: { inspection?: Json; photos?: string[]; status?: string }) {
  let revision = 1;
  const server = {
    status: initial?.status ?? "RECEPTION",
    inspection: (initial?.inspection ? { id: "insp-1", processId: ID, inspectedAt: "2026-12-20T12:00:00.000Z", signatureStatus: "ABSENT", ...initial.inspection } : null) as Json | null,
    photos: (initial?.photos ?? []).map((position, index) => photoOf(`foto-${index}`, position)) as Json[],
    photoKeys: new Map<string, Json>(),
    log: [] as { method: string; path: string; body: any }[],
    /** Devolve uma resposta (ou lança, = sem rede) no lugar do servidor; `undefined` segue o normal. */
    intercept: undefined as undefined | ((method: string, path: string, body: any) => Response | undefined),
    revision: () => `rev-${revision}`,
    /** Outra pessoa grava direto no servidor. */
    otherSaves(changes: Json) {
      server.inspection = { ...server.inspection!, ...changes };
      revision += 1;
    },
    puts: () => server.log.filter((item) => item.method === "PUT").map((item) => item.body as Json),
    view: () => ({
      inspection: server.inspection,
      photos: server.photos,
      requiredSets: SETS.map(([code]) => code),
      complete: Boolean(server.inspection?.completedAt) && SETS.every(([code]) => server.photos.some((photo) => photo.position === code)),
      draftRevision: server.revision(),
      stages: [{ code: "ENTRY", label: "Entrada" }],
      positions: SETS.map(([code, label, howTo]) => ({ stage: "ENTRY", code, label, howTo, recommended: false, compareKey: code })),
    }),
    save(body: Json): Response {
      const { expected_draft_revision: expected, ...changes } = body;
      if (server.inspection?.completedAt) return refusal(409, "inspection_already_completed");
      if (!server.inspection) {
        server.inspection = { id: "insp-1", processId: ID, signatureStatus: "ABSENT" };
      } else if (expected !== undefined) {
        const same = Object.entries(changes).every(([key, value]) => (server.inspection![FIELD_OF_BODY[key]!] ?? "") === value);
        if (same) return json(200, { data: { ...server.inspection, draftRevision: server.revision() } });
        if (expected !== server.revision()) return refusal(409, "entry_draft_conflict");
      }
      for (const [key, value] of Object.entries(changes)) {
        assert.ok(FIELD_OF_BODY[key], `campo fora do contrato do rascunho: ${key}`);
        if (value === null) continue; // o servidor real lê `null` como "não mexer"; só o texto vazio limpa
        server.inspection[FIELD_OF_BODY[key]!] = value === "" ? null : key === "odometer_km" ? Number(value).toFixed(1) : value;
      }
      revision += 1;
      return json(200, { data: { ...server.inspection, draftRevision: server.revision() } });
    },
  };
  function photoOf(id: string, position: string): Json {
    return { id, stage: "ENTRY", position, status: "stored", createdAt: "2026-12-20T12:10:00.000Z", downloadPath: `/api/v1/impound-processes/${ID}/inspection/photos/${id}/download`, uploadedByName: "Pessoa de teste", duplicate: false };
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    const form = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : undefined;
    const body = form ?? (typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
    server.log.push({ method, path, body });
    const intercepted = server.intercept?.(method, path, body);
    if (intercepted) return intercepted;
    const base = `/impound-processes/${ID}`;
    if (path === `${base}/inspection` && method === "GET") return server.inspection ? json(200, server.view()) : refusal(404, "inspection_not_found");
    if (path === `${base}/inspection` && method === "PUT") return server.save(body);
    if (path === `${base}/inspection/versions`) return json(200, { data: { currentVersion: 1, items: [] } });
    if (path === `${base}/inspection/complete`) {
      const missing = Object.keys(COMPLETE_DRAFT).some((key) => !server.inspection?.[key]) || SETS.some(([code]) => !server.photos.some((photo) => photo.position === code));
      if (missing) return refusal(409, "reception_inspection_incomplete");
      server.inspection = { ...server.inspection!, completedAt: server.inspection!.completedAt ?? "2026-12-20T13:00:00.000Z" };
      return json(200, { data: server.inspection });
    }
    if (path === `${base}/inspection/photos` && method === "POST") {
      const key = String(body.client_action_id ?? "");
      const known = server.photoKeys.get(key);
      if (known) return json(201, { data: known });
      const photo = photoOf(`foto-${server.photos.length + 1}`, String(body.position));
      server.photos.push(photo);
      if (key) server.photoKeys.set(key, photo);
      return json(201, { data: photo });
    }
    if (path === `${base}/transitions`) {
      server.status = String(body.to);
      return json(200, { data: processDto(server.status) });
    }
    if (path === base) return json(200, { data: processDto(server.status) });
    if (path === "/impound-processes/branch-options") return json(200, { data: {} });
    return json(200, { data: [], items: [] });
  }) as typeof fetch;
  return server;
}

function processDto(status: string): Json {
  return {
    id: ID,
    vehiclePlate: "TST1A23",
    vehicleUnidentified: false,
    vehicleBrand: "Marca",
    vehicleModel: "Modelo",
    vehicleColor: "Prata",
    originAuthority: "Autoridade de teste",
    status,
    statusLabel: status === "RECEPTION" ? "Recepção" : "Em custódia",
    enteredAt: "2026-12-20T11:00:00.000Z",
    yardId: null,
  };
}

const CONTEXT = { tenantId: "org-teste", role: "Operador de Pátio", permissions: PERMISSIONS };

async function mount(node: unknown) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node as never));
  await settle();
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function openDialog(props: Json = {}) {
  const calls = { closed: 0, changed: 0 };
  const mounted = await mount(
    h(RecepcaoDialog, {
      processId: ID,
      vehicleLabel: "TST1A23",
      status: "RECEPTION",
      context: CONTEXT,
      canTransition: true,
      onClose: () => (calls.closed += 1),
      onChanged: () => (calls.changed += 1),
      ...props,
    }),
  );
  return { ...mounted, calls };
}

const visible = (root: MiniDomNode) => text(root).replace(/\s+/g, " ");
const buttons = (root: MiniDomNode, label: string | RegExp) =>
  elements(root, (el) => el.localName === "button").filter((el) => {
    const name = `${text(el).trim()}|${el.getAttribute("aria-label") ?? ""}`;
    return typeof label === "string" ? text(el).trim() === label || el.getAttribute("aria-label") === label : label.test(name);
  });
function button(root: MiniDomNode, label: string | RegExp): MiniDomElement {
  const found = buttons(root, label);
  assert.equal(found.length, 1, `um botão ${label} (achados: ${found.length}) em: ${visible(root).slice(0, 700)}`);
  return found[0]!;
}
const isDisabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
async function press(root: MiniDomNode, label: string | RegExp) {
  const el = button(root, label);
  assert.equal(isDisabled(el), false, `o botão ${label} está habilitado`);
  await act(async () => el.click());
  await settle();
}
function field(root: MiniDomNode, key: string): MiniDomElement {
  const found = elements(root, (el) => el.getAttribute("data-recepcao-alvo") === `field:${key}`);
  assert.equal(found.length, 1, `campo ${key}`);
  return found[0]!;
}
const valueOf = (root: MiniDomNode, key: string) => propsOf(field(root, key)).value;
async function type(root: MiniDomNode, key: string, value: string) {
  await act(async () => (propsOf(field(root, key)).onChange as (event: unknown) => void)({ target: { value } }));
}
async function blur(root: MiniDomNode, key: string) {
  await act(async () => (propsOf(field(root, key)).onBlur as () => void)());
  await settle();
}
async function fill(root: MiniDomNode, key: string, value: string) {
  await type(root, key, value);
  await blur(root, key);
}
function photoRow(root: MiniDomNode, code: string): MiniDomElement {
  return elements(root, (el) => el.getAttribute("data-recepcao-alvo") === `photo:${code}`)[0]!;
}
async function chooseFile(root: MiniDomNode, code: string, file: File) {
  const input = elements(photoRow(root, code), (el) => el.localName === "input")[0]!;
  await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { files: [file], value: "x" } }));
  await settle();
}
const jpeg = (name = "foto.jpg", type = "image/jpeg") => new File([new Uint8Array([1, 2, 3])], name, { type });

// ── F2 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const SUGGESTION = {
  pneus: "Pneu dianteiro esquerdo: Avariado",
  equipamentosAusentes: "Estepe",
  lataria: "Porta esquerda: Avariado",
  hodometro: "45210.5",
  observacoes: null,
  origin: { completedAt: "2026-12-22T12:10:00.000Z", responsibleName: "Guincheiro de teste" },
};
const PATH = `/impound-processes/${ID}/inspection/suggestion`;

function withSuggestion(server: ReturnType<typeof createServer>, answer: () => Response) {
  server.intercept = (_method, path) => (path === PATH ? answer() : undefined);
  return server;
}

test("F2 origem, um clique por campo e usar todas só nos vazios; nada grava nem conclui sozinho", async () => {
  const server = withSuggestion(createServer({ inspection: { bodyworkState: "Risco antigo" } }), () => json(200, { data: { suggestion: SUGGESTION } }));
  const page = await openDialog();
  assert.match(visible(page.container), /Vistoria do app, .*22\/12\/2026.*por Guincheiro de teste\./);
  assert.match(visible(page.container), /No app: Porta esquerda: Avariado/);
  assert.deepEqual(server.puts(), [], "abrir não grava nada");
  assert.equal(valueOf(page.container, "tiresState"), "");

  await press(page.container, "Usar resposta do app: Pneus");
  assert.equal(valueOf(page.container, "tiresState"), SUGGESTION.pneus);
  assert.deepEqual(server.puts().map((body) => body.tires_state), [SUGGESTION.pneus]);

  await press(page.container, "Usar todas nos campos vazios");
  assert.equal(valueOf(page.container, "bodyworkState"), "Risco antigo", "preenchido não é trocado por usar todas");
  assert.equal(valueOf(page.container, "missingEquipment"), "Estepe");
  assert.equal(valueOf(page.container, "odometerKm"), "45210,5");
  assert.equal(valueOf(page.container, "paintState"), "");
  assert.deepEqual(server.puts().at(-1), { missing_equipment: "Estepe", odometer_km: "45210.5", expected_draft_revision: "rev-2" });
  assert.equal(buttons(page.container, "Usar todas nos campos vazios").length, 0);
  assert.equal(server.log.filter((item) => item.path.endsWith("/complete")).length, 0, "não conclui");
  await page.unmount();
});

test("F2 trocar valor preenchido mostra os dois e só grava depois de confirmar", async () => {
  const server = withSuggestion(createServer({ inspection: { bodyworkState: "Risco antigo" } }), () => json(200, { data: { suggestion: SUGGESTION } }));
  const page = await openDialog();
  await press(page.container, "Usar resposta do app: Lataria");
  assert.match(visible(page.container), /No campo\s*Risco antigo\s*No app\s*Porta esquerda: Avariado/);
  assert.equal(valueOf(page.container, "bodyworkState"), "Risco antigo");
  await press(page.container, "Manter o que está");
  assert.equal(valueOf(page.container, "bodyworkState"), "Risco antigo");
  assert.deepEqual(server.puts(), []);
  await press(page.container, "Usar resposta do app: Lataria");
  await press(page.container, "Trocar pela do app");
  assert.equal(valueOf(page.container, "bodyworkState"), SUGGESTION.lataria);
  assert.deepEqual(server.puts().map((body) => body.bodywork_state), [SUGGESTION.lataria]);
  await page.unmount();
});

test("Hodômetro sugerido pela coleta só aparece enquanto o campo da recepção estiver vazio", async () => {
  const suggestion = { ...SUGGESTION, hodometro: "58421", hodometroOrigem: "coleta" };
  const server = withSuggestion(createServer({ inspection: {} }), () => json(200, { data: { suggestion } }));
  const page = await openDialog();
  assert.match(visible(page.container), /No app: 58421/);
  await fill(page.container, "odometerKm", "58503");
  assert.equal(buttons(page.container, /Usar resposta do app:.*[oô]metro/i).length, 0);
  await press(page.container, "Usar todas nos campos vazios");
  assert.equal(valueOf(page.container, "odometerKm"), "58503,0");
  assert.equal(server.inspection?.odometerKm, "58503.0");
  assert.deepEqual(server.puts().flatMap((body) => body.odometer_km === undefined ? [] : [body.odometer_km]), ["58503"]);
  await page.unmount();
});

test("F2 resposta que não cabe no campo não é cortada nem oferecida", async () => {
  withSuggestion(createServer({ inspection: {} }), () => json(200, { data: { suggestion: { ...SUGGESTION, lataria: "x".repeat(501), hodometro: "muito" } } }));
  const page = await openDialog();
  assert.match(visible(page.container), /Passa do limite do campo \(501 de 500 letras\)/);
  assert.match(visible(page.container), /Não é um número\. Digite o hodômetro no campo\./);
  assert.equal(buttons(page.container, "Usar resposta do app: Lataria").length, 0);
  await press(page.container, "Usar todas nos campos vazios");
  assert.equal(valueOf(page.container, "bodyworkState"), "");
  assert.equal(valueOf(page.container, "odometerKm"), "");
  await page.unmount();
});

test("F2 sem vistoria no app, erro e sem acesso: aviso discreto e a recepção segue", async () => {
  let answer = () => json(200, { data: { suggestion: null } });
  const server = withSuggestion(createServer({ inspection: {} }), () => answer());
  const empty = await openDialog();
  assert.match(visible(empty.container), /Este veículo não tem vistoria concluída no app\./);
  await empty.unmount();

  answer = () => refusal(500, "internal");
  const failed = await openDialog();
  assert.match(visible(failed.container), /Não foi possível ler a vistoria feita no app\. Você pode preencher normalmente\./);
  await fill(failed.container, "paintState", "Risco no capô");
  assert.equal(server.inspection!.paintState, "Risco no capô", "o erro da sugestão não bloqueia a gravação");
  answer = () => json(200, { data: { suggestion: SUGGESTION } });
  await press(failed.container, "Ler a vistoria do app de novo");
  assert.match(visible(failed.container), /por Guincheiro de teste/);
  await failed.unmount();

  answer = () => refusal(403, "forbidden");
  const refused = await openDialog();
  assert.match(visible(refused.container), /Seu perfil não tem acesso à vistoria feita no app nesta tela\./);
  assert.equal(buttons(refused.container, "Ler a vistoria do app de novo").length, 0);
  assert.equal(buttons(refused.container, /Usar resposta do app/).length, 0);
  await refused.unmount();
});
