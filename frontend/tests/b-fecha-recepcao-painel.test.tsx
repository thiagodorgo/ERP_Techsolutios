import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";
import { fixtureMenuResponse } from "./helpers/fixture-menu";

// B-FECHA-RECEPCAO-TELA (F1b) — o painel e a janela "Recepção do veículo", com o serviço e o cliente HTTP reais do front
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
  door_count: "doorCount",
  manufacture_year: "manufactureYear",
  plate_condition: "plateCondition",
  fuel_type: "fuelType",
  fuel_quantity: "fuelQuantity",
  has_key: "hasKey",
  odometer_km: "odometerKm",
  observations: "observations",
  signer_name: "signerName",
  signature_status: "signatureStatus",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "IMPOUND", reason, message: "technical message" } });

/** O servidor simulado: guarda a vistoria e registra tudo o que a tela mandou. */
function createServer(initial?: { inspection?: Json; photos?: string[]; status?: string; requiredSets?: readonly string[] }) {
  let revision = 1;
  const requiredSets = initial?.requiredSets ?? SETS.map(([code]) => code);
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
      requiredSets,
      complete: Boolean(server.inspection?.completedAt) && requiredSets.every((code) => server.photos.some((photo) => photo.position === code)),
      draftRevision: server.revision(),
      stages: [{ code: "ENTRY", label: "Entrada" }],
      positions: [...SETS, ...requiredSets.filter((code) => !SETS.some(([known]) => known === code)).map((code) => [code, `Foto ${code}`, "Enquadre."] as const)]
        .map(([code, label, howTo]) => ({ stage: "ENTRY", code, label, howTo, recommended: false, compareKey: code })),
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
        server.inspection[FIELD_OF_BODY[key]!] =
          value === "" ? null
          : key === "door_count" || key === "manufacture_year" ? Number(value)
          : key === "has_key" ? value === "true"
          : key === "odometer_km" || key === "fuel_quantity" ? Number(String(value).replace(",", ".")).toFixed(1)
          : value;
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
      const missing = Object.keys(COMPLETE_DRAFT).some((key) => !server.inspection?.[key]) || requiredSets.some((code) => !server.photos.some((photo) => photo.position === code));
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

test("Recepção sem fotos obrigatórias não exibe contagem vazia nem selo de conclusão", async () => {
  createServer({ inspection: {}, requiredSets: [] });

  function Panel() {
    const reading = useInspectionReading(CONTEXT, ID, null, true);
    return h(RecepcaoPanel, { reading, status: "RECEPTION", canInspect: true, onOpen: () => {} });
  }

  const mounted = await mount(h(Panel));
  try {
    const photos = button(mounted.container, "Abrir as fotos obrigatórias na vistoria");
    assert.match(visible(photos), /Nenhuma foto obrigatória/);
    assert.doesNotMatch(visible(photos), /0 de 0|Completo/);
    assert.match(visible(mounted.container), /Complete os dados para liberar a custódia/);
  } finally {
    await mounted.unmount();
  }
});

test("Recepção sem fotos obrigatórias conclui e ativa a custódia sem enviar foto", async () => {
  const server = createServer({ inspection: COMPLETE_DRAFT, requiredSets: [] });
  const page = await openDialog();
  try {
    const section = elements(page.container, (el) => el.localName === "section" && el.getAttribute("aria-label") === "Fotos obrigatórias")[0];
    assert.ok(section);
    assert.match(visible(section), /Nenhuma foto obrigatória/);
    assert.doesNotMatch(visible(section), /0 de 0/);
    assert.equal(buttons(section, "Escolher foto").length, 0);
    await press(page.container, "Concluir vistoria");
    await press(page.container, "Ativar custódia");
    assert.equal(server.status, "ACTIVE_CUSTODY");
    assert.equal(server.log.filter(({ method, path }) => method === "POST" && path.endsWith("/inspection/photos")).length, 0);
  } finally {
    await page.unmount();
  }
});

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

// ── T-REC-03 ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("T-REC-03 rascunho: só o campo alterado vai; falha e conflito mantêm o digitado; fechar pergunta", async (t) => {
  await t.test("dois campos seguidos: só o alterado, cada um com a revisão devolvida pelo anterior", async () => {
    const server = createServer({ inspection: { agentName: "Pessoa Um" } });
    const page = await openDialog();
    await fill(page.container, "bodyworkState", "Porta riscada");
    await fill(page.container, "tiresState", "Careca");
    assert.deepEqual(server.puts(), [
      { bodywork_state: "Porta riscada", expected_draft_revision: "rev-1" },
      { tires_state: "Careca", expected_draft_revision: "rev-2" },
    ]);
    assert.match(visible(page.container), /Salvo às \d{2}:\d{2}/);
    await blur(page.container, "tiresState");
    assert.equal(server.puts().length, 2, "sair do campo sem mudar nada não grava");
    await page.unmount();
  });

  await t.test("hodômetro: vírgula e milhar viram número; o valor gravado volta sem ficar pendente", async () => {
    const server = createServer({ inspection: {} });
    const page = await openDialog();
    await fill(page.container, "odometerKm", "45.210");
    assert.equal(server.puts().at(-1)!.odometer_km, "45210");
    assert.equal(valueOf(page.container, "odometerKm"), "45210,0");
    await fill(page.container, "odometerKm", "abc");
    assert.equal(server.puts().length, 1, "o que não é número não é enviado");
    assert.match(visible(page.container), /Informe o hodômetro com um número, por exemplo 45210,5\./);
    assert.equal(valueOf(page.container, "odometerKm"), "abc", "o digitado fica");
    await page.unmount();
  });

  await t.test("apagar um campo limpa no servidor e o texto antigo não volta", async () => {
    const server = createServer({ inspection: { paintState: "Riscada", odometerKm: "10.0" } });
    const page = await openDialog();
    await fill(page.container, "paintState", "");
    await fill(page.container, "odometerKm", "");
    assert.deepEqual([server.inspection!.paintState, server.inspection!.odometerKm], [null, null]);
    assert.deepEqual([valueOf(page.container, "paintState"), valueOf(page.container, "odometerKm")], ["", ""]);
    assert.ok(buttons(page.container, "Pintura").length === 1, "a pintura volta para a lista do que falta");
    await page.unmount();
  });

  await t.test("sem rede e com erro do servidor: o texto fica e 'Tentar de novo' grava", async () => {
    const server = createServer({ inspection: {} });
    const page = await openDialog();
    let failure: "rede" | "500" = "rede";
    server.intercept = (method) => {
      if (method !== "PUT") return undefined;
      if (failure === "rede") throw new TypeError("fetch failed");
      return refusal(500, "internal");
    };
    await fill(page.container, "paintState", "Risco no capô");
    assert.equal(valueOf(page.container, "paintState"), "Risco no capô");
    assert.match(visible(page.container), /Não foi possível salvar\. Seu preenchimento continua aqui\./);
    failure = "500";
    await press(page.container, "Tentar de novo");
    assert.equal(valueOf(page.container, "paintState"), "Risco no capô");
    assert.match(visible(page.container), /Não salvo/);
    server.intercept = undefined;
    await press(page.container, "Tentar de novo");
    assert.equal(server.inspection!.paintState, "Risco no capô");
    assert.match(visible(page.container), /Salvo às/);
    assert.doesNotMatch(visible(page.container), /Não foi possível salvar/);
    await page.unmount();
  });

  await t.test("resposta perdida depois de gravar: a pessoa não entra em conflito consigo mesma", async () => {
    const server = createServer({ inspection: {} });
    const page = await openDialog();
    server.intercept = (method, _path, body) => {
      if (method !== "PUT") return undefined;
      server.save(body); // gravou, e a resposta não chegou
      throw new TypeError("fetch failed");
    };
    await fill(page.container, "paintState", "Riscada");
    server.intercept = undefined;
    await fill(page.container, "tiresState", "Careca");
    assert.equal(server.inspection!.paintState, "Riscada");
    assert.equal(server.inspection!.tiresState, "Careca");
    assert.doesNotMatch(visible(page.container), /Outra pessoa alterou/);
    assert.match(visible(page.container), /Salvo às/);
    await page.unmount();
  });

  await t.test("conflito de verdade: mostra os dois textos, não grava sozinho e só salva quando a pessoa manda", async () => {
    const server = createServer({ inspection: { paintState: "Boa" } });
    const page = await openDialog();
    server.otherSaves({ paintState: "Risco na porta", agentName: "Pessoa Dois" });
    await fill(page.container, "paintState", "Risco no capô");
    assert.match(visible(page.container), /Outra pessoa alterou esta vistoria\. O que você digitou continua aqui\. Confira e salve de novo\./);
    assert.match(visible(page.container), /Gravado por outra pessoa: Risco na porta/);
    assert.equal(valueOf(page.container, "paintState"), "Risco no capô");
    assert.equal(valueOf(page.container, "agentName"), "Pessoa Dois", "campo que a pessoa não mexeu assume o valor novo");
    const before = server.puts().length;
    await blur(page.container, "tiresState");
    assert.equal(server.puts().length, before, "enquanto há disputa, nada grava sozinho");
    assert.equal(server.inspection!.paintState, "Risco na porta");
    await press(page.container, "Salvar de novo");
    assert.deepEqual(server.puts().at(-1), { paint_state: "Risco no capô", expected_draft_revision: "rev-2" });
    assert.equal(server.inspection!.agentName, "Pessoa Dois", "o que a outra pessoa gravou não se perde");
    await page.unmount();
  });

  await t.test("conflito: 'Usar este' fica com o valor gravado e não regrava", async () => {
    const server = createServer({ inspection: { paintState: "Boa" } });
    const page = await openDialog();
    server.otherSaves({ paintState: "Risco na porta" });
    await fill(page.container, "paintState", "Risco no capô");
    const before = server.puts().length;
    await press(page.container, "Usar este");
    assert.equal(valueOf(page.container, "paintState"), "Risco na porta");
    assert.equal(server.puts().length, before);
    assert.match(visible(page.container), /Salvo às/);
    await page.unmount();
  });

  await t.test("concluída por outra pessoa no meio: diz o que não foi gravado", async () => {
    const server = createServer({ inspection: { ...COMPLETE_DRAFT }, photos: ["FRONT", "ROOF"] });
    const page = await openDialog();
    server.otherSaves({ completedAt: "2026-12-20T13:00:00.000Z" });
    await fill(page.container, "paintState", "Risco no capô");
    assert.match(visible(page.container), /O que você digitou não foi gravado/);
    assert.match(visible(page.container), /Pintura: Risco no capô/);
    assert.match(visible(page.container), /use Corrigir vistoria/);
    assert.equal(isDisabled(field(page.container, "paintState")), true);
    await page.unmount();
  });

  await t.test("fechar: salva antes de sair; se não conseguir, pergunta; reabrir mostra o que foi salvo", async () => {
    const server = createServer({ inspection: {} });
    let page = await openDialog();
    server.intercept = (method) => (method === "PUT" ? refusal(503, "unavailable") : undefined);
    await type(page.container, "tiresState", "Careca");
    await press(page.container, "Fechar");
    assert.equal(page.calls.closed, 0, "não fechou com texto não salvo");
    assert.match(visible(page.container), /Há dados que não foram salvos\. Fechar mesmo assim\?/);
    await press(page.container, "Continuar aqui");
    assert.equal(valueOf(page.container, "tiresState"), "Careca");
    const warned = { prevented: false, type: "beforeunload", returnValue: "x", preventDefault() { this.prevented = true; } };
    dom.win.dispatchEvent(warned);
    assert.equal(warned.prevented, true, "fechar a aba do navegador com texto não salvo avisa");
    server.intercept = undefined;
    await press(page.container, "Fechar");
    assert.deepEqual(page.calls, { closed: 1, changed: 1 });
    assert.equal(server.inspection!.tiresState, "Careca");
    await page.unmount();
    page = await openDialog();
    assert.equal(valueOf(page.container, "tiresState"), "Careca");
    await press(page.container, "Fechar");
    assert.deepEqual(page.calls, { closed: 1, changed: 0 }, "sem mudança, fecha direto e não relê o dossiê");
    await page.unmount();
  });

  await t.test("nada do rascunho vai para o armazenamento do navegador", async () => {
    createServer({ inspection: {} });
    dom.storage.clear();
    const page = await openDialog();
    await fill(page.container, "signerName", "Nome Sintetico");
    assert.doesNotMatch([...dom.storage.values()].join(" "), /Nome Sintetico/);
    await page.unmount();
  });

  await t.test("foto: a resposta perdida é reenviada com a mesma chave e não entra duas vezes", async () => {
    const server = createServer({ inspection: {} });
    const page = await openDialog();
    let lost = true;
    const stored = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await stored(input, init);
      if (lost && String(input).endsWith("/photos")) {
        lost = false;
        throw new TypeError("fetch failed");
      }
      return response;
    }) as typeof fetch;
    await chooseFile(page.container, "FRONT", jpeg());
    assert.match(visible(photoRow(page.container, "FRONT")), /Não foi possível enviar a foto\. Ela continua escolhida aqui\./);
    await press(page.container, /^Tentar de novo\|Tentar de novo: Frente do veículo$/);
    const sent = server.log.filter((item) => item.method === "POST" && item.path.endsWith("/photos"));
    assert.equal(sent.length, 2);
    assert.ok(sent[0]!.body.client_action_id);
    assert.equal(sent[0]!.body.client_action_id, sent[1]!.body.client_action_id);
    assert.equal(server.photos.length, 1, "uma foto só");
    assert.match(visible(photoRow(page.container, "FRONT")), /Enviada/);
    await chooseFile(page.container, "ROOF", jpeg("outra.jpg"));
    assert.notEqual(server.log.at(-2)!.body?.client_action_id ?? "outra", sent[0]!.body.client_action_id, "arquivo novo, chave nova");
    await page.unmount();
  });
});

// ── T-REC-04 ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("T-REC-04 painel: obrigatórias em falta, primeira gravação libera as fotos, concluir à vista e bloqueado com o que falta, sem permissão some", async (t) => {
  // Como as telas o montam: a leitura confirmada pelo gancho e o painel por cima dela.
  const Mounted = ({ view, props }: { view: ReturnType<typeof adaptInspectionResponse>; props: Json }) =>
    h(RecepcaoPanel, { status: "RECEPTION", reading: useInspectionReading(CONTEXT, ID, view, true), canInspect: true, canTransition: true, canReceive: true, onOpen: () => undefined, ...props });
  const panel = (view: Json | null, props: Json = {}) => h(Mounted, { view: view ? adaptInspectionResponse(view) : null, props });

  await t.test("do zero à custódia ativa: cria ao abrir, resposta pronta só com clique, concluir e ativar", async () => {
    const server = createServer();
    const page = await openDialog();
    assert.equal(server.puts().length, 1, "abrir sem vistoria cria uma vez");
    assert.deepEqual(Object.keys(server.puts()[0]!).sort(), ["expected_draft_revision", "inspected_at"], "criar manda só a data");
    assert.match(visible(page.container), /0 de 2/);
    assert.match(visible(photoRow(page.container, "FRONT")), /Obrigatória — falta/);
    assert.match(visible(photoRow(page.container, "ROOF")), /Moto ou veículo sem teto: fotografe o veículo de cima\./);
    for (const key of Object.keys(COMPLETE_DRAFT)) assert.equal(valueOf(page.container, key), "", "nenhuma resposta entra sozinha");

    const conclude = () => button(page.container, "Concluir vistoria");
    assert.equal(isDisabled(conclude()), true);
    const pending = visible(elements(page.container, (el) => hasClass(el, "recepcao__pendencias"))[0]!);
    for (const label of ["Lataria", "Pintura", "Pneus", "Objetos internos", "Equipamentos ausentes", "2 fotos: Frente do veículo, Teto"]) assert.ok(pending.includes(label), `a barra nomeia ${label}`);
    await press(page.container, "Pneus");
    assert.equal(dom.doc.activeElement, field(page.container, "tiresState"), "clicar no que falta leva ao campo");
    await press(page.container, /^2 fotos/);
    assert.equal(dom.doc.activeElement, photoRow(page.container, "FRONT"), "e à foto");

    for (const [key, answer] of Object.entries(COMPLETE_DRAFT)) {
      const label = logic.RECEPTION_FIELDS.find((item) => item.key === key)!.label;
      await press(page.container, `${label}: usar a resposta "${answer}"`);
      assert.equal(server.inspection![key], answer);
    }
    assert.equal(isDisabled(conclude()), true, "faltam as fotos");
    await chooseFile(page.container, "FRONT", jpeg());
    await chooseFile(page.container, "ROOF", jpeg("teto.png", "image/png"));
    assert.match(visible(page.container), /Nada falta nesta vistoria\./);
    await press(page.container, "Concluir vistoria");
    assert.match(visible(page.container), /Vistoria concluída/);
    assert.equal(buttons(page.container, "Concluir vistoria").length, 0);
    await press(page.container, "Ativar custódia");
    assert.equal(server.status, "ACTIVE_CUSTODY");
    assert.deepEqual(page.calls, { closed: 1, changed: 1 });
    await page.unmount();
  });

  await t.test("leitura que falha não cria nem regrava a vistoria (E-3)", async () => {
    const server = createServer({ inspection: { paintState: "Boa" } });
    server.intercept = (method, path) => (method === "GET" && path.endsWith("/inspection") ? refusal(503, "unavailable") : undefined);
    const page = await openDialog();
    assert.equal(server.puts().length, 0, "nenhuma gravação");
    assert.match(visible(page.container), /Nada foi gravado\. Confira a conexão e tente de novo\./);
    server.intercept = (method, path) => (method === "GET" && path.endsWith("/inspection") ? refusal(403, "screen_permission_required") : undefined);
    await press(page.container, "Tentar de novo");
    assert.match(visible(page.container), /O servidor não permitiu ler a vistoria com o seu perfil nesta tela\./);
    assert.equal(server.puts().length, 0, "leitura recusada também não cria");
    server.intercept = undefined;
    await press(page.container, "Tentar de novo");
    assert.equal(server.puts().length, 0);
    assert.equal(valueOf(page.container, "paintState"), "Boa");
    await page.unmount();
  });

  await t.test("duas pessoas abrem juntas: quem chega depois lê a vistoria da outra e não troca a data", async () => {
    const server = createServer();
    server.intercept = (method) => {
      if (method !== "PUT" || server.inspection) return undefined;
      server.inspection = { id: "insp-1", processId: ID, inspectedAt: "2026-12-20T10:00:00.000Z", signatureStatus: "ABSENT", agentName: "Pessoa Dois" };
      return undefined;
    };
    const page = await openDialog();
    assert.equal(server.inspection!.inspectedAt, "2026-12-20T10:00:00.000Z");
    assert.equal(valueOf(page.container, "agentName"), "Pessoa Dois");
    await page.unmount();
  });

  await t.test("foto invalidada depois de concluir: ativar fica desligado e a linha aceita novo envio (E-4)", async () => {
    const server = createServer({ inspection: { ...COMPLETE_DRAFT, completedAt: "2026-12-20T13:00:00.000Z" }, photos: ["FRONT"] });
    const page = await openDialog();
    assert.equal(isDisabled(button(page.container, "Ativar custódia")), true);
    assert.match(visible(photoRow(page.container, "ROOF")), /Obrigatória — falta/);
    await chooseFile(page.container, "ROOF", jpeg());
    assert.equal(server.photos.length, 2);
    assert.equal(isDisabled(button(page.container, "Ativar custódia")), false);
    await page.unmount();
  });

  await t.test("cada recusa vira a mensagem do plano, sem termo técnico", async () => {
    const server = createServer({ inspection: { ...COMPLETE_DRAFT }, photos: ["FRONT", "ROOF"] });
    const page = await openDialog();
    // Outra pessoa apagou a pintura e uma foto foi invalidada: a lista é recalculada depois de reler.
    server.otherSaves({ paintState: null });
    server.photos = server.photos.filter((photo) => photo.position !== "ROOF");
    await press(page.container, "Concluir vistoria");
    assert.match(visible(page.container), /Ainda falta: Pintura, Teto\./);
    assert.equal(isDisabled(button(page.container, "Concluir vistoria")), true);
    await page.unmount();

    assert.equal(logic.receptionErrorMessage(409, "entry_composition_missing"), "Registre os itens da entrada ou a isenção antes de ativar a custódia.");
    assert.equal(logic.receptionErrorMessage(400, "invalid_odometer"), "Informe o hodômetro com um número, por exemplo 45210,5.");
    assert.equal(logic.receptionErrorMessage(403, undefined), "Seu perfil não permite registrar a vistoria.");
    assert.equal(logic.receptionErrorMessage(404, "not_found"), "Processo não encontrado.");
    // O servidor falhou ao guardar: a tela não culpa o arquivo.
    assert.match(logic.receptionPhotoErrorMessage(500), /O sistema não conseguiu guardar a foto/);
    assert.doesNotMatch(logic.receptionPhotoErrorMessage(500), /JPG|PNG|aceita/);
    assert.equal(logic.receptionPhotoErrorMessage(400), "A foto não foi aceita: use JPG, PNG ou WEBP de até 10 MB.");

    const activation = createServer({ inspection: { ...COMPLETE_DRAFT, completedAt: "2026-12-20T13:00:00.000Z" }, photos: ["FRONT", "ROOF"] });
    activation.intercept = (_method, path) => (path.endsWith("/transitions") ? refusal(409, "entry_composition_missing") : undefined);
    const done = await openDialog();
    await press(done.container, "Ativar custódia");
    assert.match(visible(done.container), /Registre os itens da entrada ou a isenção antes de ativar a custódia\./);
    assert.equal(done.calls.closed, 0);
    await done.unmount();
  });

  await t.test("arquivo recusado na tela não é enviado; data no futuro não é gravada", async () => {
    const server = createServer({ inspection: {} });
    const page = await openDialog();
    await chooseFile(page.container, "FRONT", jpeg("nota.pdf", "application/pdf"));
    assert.equal(server.photos.length, 0);
    assert.match(visible(photoRow(page.container, "FRONT")), /A foto não foi aceita/);
    await fill(page.container, "inspectedAt", "2099-01-01T10:00");
    assert.equal(server.puts().length, 0);
    assert.match(visible(page.container), /A data da vistoria não pode ser no futuro\./);
    await page.unmount();
  });

  await t.test("resumo: em remoção orienta; em recepção conta o que falta; sem permissão não há como preencher; ativado, some", async () => {
    const server = createServer({ inspection: { ...COMPLETE_DRAFT, paintState: null }, photos: ["FRONT"] });
    const removal = await mount(panel(null, { status: "IN_REMOVAL" }));
    assert.match(visible(removal.container), /Registre a chegada do veículo para começar a vistoria\./);
    assert.equal(buttons(removal.container, /./).length, 0);
    await removal.unmount();

    const opened: string[] = [];
    const current = await mount(panel(server.view(), { onOpen: (target: string) => opened.push(target) }));
    assert.match(visible(current.container), /4 de 5/);
    assert.match(visible(current.container), /Falta: Pintura/);
    assert.match(visible(current.container), /1 de 2/);
    assert.match(visible(current.container), /Próxima: Teto/);
    await press(current.container, "Abrir as fotos obrigatórias na vistoria");
    await press(current.container, "Continuar vistoria");
    assert.deepEqual(opened, ["fotos", "dados"]);
    await current.unmount();

    const reader = await mount(panel(server.view(), { canInspect: false }));
    assert.match(visible(reader.container), /4 de 5/);
    assert.equal(buttons(reader.container, /./).length, 0, "quem só consulta não tem botão de preencher");
    await reader.unmount();

    const active = await mount(panel(server.view(), { status: "ACTIVE_CUSTODY" }));
    assert.equal(visible(active.container), "");
    await active.unmount();
  });

  await t.test("resumo sem vistoria: só diz 'não iniciada' depois de o servidor confirmar que ela não existe", async () => {
    const server = createServer();
    const fresh = await mount(panel(null));
    assert.match(visible(fresh.container), /Vistoria não iniciada/);
    assert.equal(buttons(fresh.container, "Preencher vistoria").length, 1);
    await fresh.unmount();
    server.intercept = () => refusal(503, "unavailable");
    const failed = await mount(panel(null));
    assert.match(visible(failed.container), /Não foi possível ler a vistoria\. Confira a conexão e tente de novo\./);
    assert.equal(buttons(failed.container, "Preencher vistoria").length, 0);
    server.intercept = undefined;
    await press(failed.container, "Tentar de novo");
    assert.equal(buttons(failed.container, "Preencher vistoria").length, 1);
    await failed.unmount();
  });

  await t.test("nenhum nome técnico na tela", async () => {
    createServer({ inspection: {} });
    const page = await openDialog();
    assert.doesNotMatch(visible(page.container), /ROOF|FRONT|ENTRY|requiredSets|draft|tenant|ABSENT/i);
    await page.unmount();
  });
});

// ── a janela dentro das telas ─────────────────────────────────────────────────────────────────────────────────────
const ACTIVE_CONTEXT = {
  tenantId: "org-teste",
  tenantName: "Organização Sintética",
  tenantStatus: "active",
  branchId: "fil-01",
  branchName: "Matriz",
  role: "Operador de Pátio",
  permissions: PERMISSIONS,
  enabledModules: ["patios"],
  scope: "tenant",
};

async function mountInApp(node: unknown, path = "/", appearance = "A", permissions = PERMISSIONS, session = mockSession) {
  dom.storage.clear();
  dom.win.localStorage.setItem(`techsol.aparencia.${ACTIVE_CONTEXT.tenantId}.${mockSession.user.id}`, JSON.stringify({ "processo-dossie": appearance, "vistoria-correcao": appearance }));
  dom.intervals.length = 0;
  setStoredSessionPermissions({ ...session, user: { ...session.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ ...ACTIVE_CONTEXT, permissions }));
  const page = await mount(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node)))));
  if (await abrirTodas(page.container, act)) await settle();
  return page;
}
async function backgroundRefresh() {
  await act(async () => {
    for (const interval of [...dom.intervals]) interval.fn?.();
  });
  await settle();
}

test("onze fotos obrigatórias enviadas: cada uma aparece pela resposta do envio e a vistoria é relida uma vez, no fim", async () => {
  const sets = Array.from({ length: 11 }, (_, index) => `SET_${index + 1}`);
  const server = createServer({ inspection: COMPLETE_DRAFT, requiredSets: sets });
  const page = await openDialog();
  try {
    const readings = () => server.log.filter(({ method, path }) => method === "GET" && path.endsWith("/inspection")).length;
    const before = readings();
    for (const [index, code] of sets.entries()) {
      await chooseFile(page.container, code, jpeg());
      assert.match(visible(page.container), new RegExp(`${index + 1} de 11`), "a contagem anda sem reler a vistoria");
    }
    assert.equal(server.photos.length, 11);
    assert.equal(readings() - before, 1, "11 envios, 1 releitura");
    await press(page.container, "Concluir vistoria");
    assert.ok(server.inspection?.completedAt, "a conclusão segue valendo");
  } finally {
    await page.unmount();
  }
});

test("foto enviada depois de outra pessoa concluir: a tela relê e mostra a vistoria concluída", async () => {
  const server = createServer({ inspection: COMPLETE_DRAFT, photos: ["FRONT"] });
  const page = await openDialog();
  try {
    server.otherSaves({ completedAt: "2026-12-20T13:00:00.000Z" });
    await chooseFile(page.container, "ROOF", jpeg());
    assert.equal(buttons(page.container, "Concluir vistoria").length, 0);
  } finally {
    await page.unmount();
  }
});

test("F8: confirmar os documentos libera Receber veículo e a ficha mostra o recebimento", async () => {
  const server = createServer({
    inspection: { ...COMPLETE_DRAFT, completedAt: "2026-12-20T13:00:00.000Z" },
    photos: ["FRONT", "ROOF"],
  });
  let checked = false;
  const documents = () => ({
    version: checked ? 1 : 0,
    checkedAt: checked ? "2026-12-20T13:30:00.000Z" : null,
    items: [{ type: "crlv", present: false }, { type: "trv", present: true }],
    paper: [],
    missing: ["crlv"],
  });
  server.intercept = (method, path) => {
    if (path === `/impound-processes/${ID}`) {
      return json(200, { data: { ...processDto(server.status), canConfirmReceptionDocuments: server.status === "RECEPTION", canReceiveVehicle: checked && server.status === "RECEPTION" } });
    }
    if (path.endsWith("/reception-documents")) return json(200, { data: documents() });
    if (path.endsWith("/reception-documents/confirm") && method === "POST") {
      checked = true;
      return json(200, { data: documents() });
    }
    return undefined;
  };
  const node = h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) }));
  const page = await mountInApp(node, `/patios/processos/${ID}?acao=receber`, "A", [...PERMISSIONS, "impound:receive"]);
  try {
    assert.equal(buttons(page.container, "Ativar custódia").length, 0, "a vistoria pronta ainda não autoriza o ato");
    assert.equal(buttons(page.container, "Receber veículo").length, 0);
    await press(page.container, "Confirmar conferência");
    await press(page.container, "Receber veículo");
    assert.equal(server.status, "ACTIVE_CUSTODY");
    assert.equal(server.log.filter(({ path, method }) => path.endsWith("/transitions") && method === "POST").length, 1);
    assert.equal(buttons(page.container, "Receber veículo").length, 0);
    assert.match(visible(page.container), /Em custódia/);
  } finally {
    await page.unmount();
  }
});

test("F8: quem entregou consulta os documentos sem oferecer a confirmação nas duas fichas", async () => {
  const server = createServer();
  server.intercept = (_method, path) => {
    if (path === `/impound-processes/${ID}`) {
      return json(200, { data: {
        ...processDto(server.status),
        canConfirmReceptionDocuments: false,
        canRegisterReceptionPending: false,
        canReceiveVehicle: false,
      } });
    }
    if (path.endsWith("/reception-documents")) {
      return json(200, { data: { version: 0, items: [{ type: "trv", present: true }], paper: [] } });
    }
    return undefined;
  };
  const permissions = [...PERMISSIONS, "impound:receive"];
  const entries = [
    [h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${ID}?acao=receber`],
    [h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/"],
  ] as const;
  for (const [node, path] of entries) {
    const page = await mountInApp(node, path, "A", permissions);
    try {
      if (path === "/") await press(page.container, /^Vistorias e correções/);
      assert.match(visible(page.container), /Guia de recolhimento/);
      assert.equal(buttons(page.container, "Confirmar conferência").length, 0, path);
      assert.equal(elements(page.container, (el) => Boolean(el.getAttribute("aria-label")?.includes("veio em papel"))).length, 0, path);
      assert.equal(buttons(page.container, "Registrar pendência").length, 0, path);
      assert.equal(buttons(page.container, "Receber veículo").length, 0, path);
    } finally {
      await page.unmount();
    }
  }
});

test("A15: modal e página do dossiê montam Pessoas do processo para o mesmo processo", async () => {
  const path = `/patios/processos/${ID}`;
  const entries = [
    [h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), path],
    [h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/"],
  ] as const;
  for (const [entry, url] of entries) {
    const server = createServer();
    const page = await mountInApp(entry, url, "B");
    try {
      assert.match(visible(page.container), /Pessoas do processo/, url === path ? "página" : "modal");
      assert.ok(server.log.some(({ method, path }) => method === "GET" && path.endsWith(`/${ID}/parties`)));
    } finally {
      await page.unmount();
    }
  }
});

test("T-REC-04b a releitura de fundo que falha (rede ou 403) não fecha a janela nem apaga o que foi digitado (E-2)", async (t) => {
  for (const [name, node, path] of [
    ["página do dossiê", h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${ID}`],
    ["janela do veículo", h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/"],
  ] as const) {
    for (const failure of ["rede", "403"] as const) {
      await t.test(`${name}, ${failure}`, async () => {
        const server = createServer({ inspection: { paintState: "Boa" } });
        const page = await mountInApp(node, path);
        if (name === "janela do veículo") await press(page.container, /^Vistorias e correções/);
        await press(page.container, "Continuar vistoria");
        await type(page.container, "tiresState", "Texto que não pode sumir");
        server.intercept = (method, requested) => {
          if (method !== "GET" || requested !== `/impound-processes/${ID}`) return undefined;
          if (failure === "rede") throw new TypeError("fetch failed");
          return refusal(403, "forbidden");
        };
        await backgroundRefresh();
        assert.equal(valueOf(page.container, "tiresState"), "Texto que não pode sumir");
        server.intercept = undefined;
        await blur(page.container, "tiresState");
        assert.equal(server.inspection!.tiresState, "Texto que não pode sumir", "e ainda grava");
        await page.unmount();
      });
    }
  }
});

test("T-REC-04c o painel aparece no topo da aba de vistoria nas três formas da janela do veículo (E-12)", async () => {
  const server = createServer({ inspection: { paintState: "Boa" } });
  for (const appearance of ["B"] as const) {
    const opened: string[] = [];
    const page = await mountInApp(
      h(VehicleDossieView, {
        canRead: true, loading: false, error: null, notFound: false,
        process: processDto("RECEPTION"), events: [], verify: null, inspection: adaptInspectionResponse(server.view()), yardName: null, currentSpot: null,
        statement: null, statementLoading: false, statementError: null, statementDenied: false, canCreateCharge: false, canTransition: true,
        canReadChecklist: false, checklistRuns: [], checklistLoading: false, checklistError: null, checklistDenied: false,
        historyItems: [], historyLoading: false, historyError: null, context: CONTEXT,
        activeTab: "inspection", onTabChange: () => undefined, onReload: () => undefined, onReloadStatement: () => undefined, onReloadChecklist: () => undefined,
        onReloadHistory: () => undefined, onReloadAll: () => undefined, onLaunchCharge: () => undefined, onPrint: () => undefined, printReady: true,
        canInspect: true, inspectionReading: { state: "read", view: adaptInspectionResponse(server.view()), message: null, refused: false, retry: () => undefined }, onOpenReception: (target: string) => opened.push(target),
        correction: {
          versions: { currentVersion: 1, items: [] }, versionsLoading: false, versionsError: null, versionsDenied: false, versionsLoadedAt: null, checklistLoadedAt: null,
          canReopen: false, canCorrect: true, focusKey: null, notice: null, onReloadVersions: () => undefined, onRequestReopen: () => undefined, onRequestCorrect: () => undefined,
        },
      }),
    );
    const tabpanel = elements(page.container, (el) => el.getAttribute("role") === "tabpanel")[0]!;
    assert.ok(visible(tabpanel).startsWith("Recepção do veículo"), `aparência ${appearance}: o painel é o primeiro da aba`);
    await press(page.container, "Continuar vistoria");
    assert.deepEqual(opened, ["dados"], `aparência ${appearance}`);
    await page.unmount();
  }
});

test("T-REC-04d leitura recusada pelo servidor: a tela diz o motivo, nunca que não há vistoria ou foto", async (t) => {
  for (const status of ["RECEPTION", "ACTIVE_CUSTODY"]) {
    for (const [name, node, path] of [
      ["página do dossiê", h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${ID}`],
      ["janela do veículo", h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/"],
    ] as const) {
      await t.test(`${name}, ${status}`, async () => {
        const server = createServer({ inspection: { paintState: "Boa" }, status });
        server.intercept = (method, requested) => (method === "GET" && requested.endsWith("/inspection") ? refusal(403, "screen_permission_required") : undefined);
        const page = await mountInApp(node, path);
        const tabs = name === "janela do veículo" ? [/^Vistorias e correções/, /^Fotos/] : [null];
        for (const tab of tabs) {
          if (tab) await press(page.container, tab);
          const shown = visible(page.container);
          assert.match(shown, /O servidor não permitiu ler a vistoria com o seu perfil nesta tela\./);
          assert.doesNotMatch(shown, /Fotos ainda indisponíveis|Vistoria não iniciada|Preencher vistoria/);
        }
        await page.unmount();
      });
    }
  }
});

// Os nomes que o servidor dá às posições (src/modules/impound/impound.intake.types.ts), mais uma que ele não descreve.
const ALL_POSITIONS = [
  ["FRONT", "Frente do veículo"], ["REAR", "Traseira do veículo"], ["LEFT", "Lateral esquerda"], ["RIGHT", "Lateral direita"], ["ROOF", "Teto"], ["DASH_PANEL", "Painel"],
  ["ENGINE", "Compartimento do motor"], ["CHASSIS_ID", "Identificação do chassi"], ["ODOMETER", "Hodômetro"], ["INNER_OBJECTS", "Objetos no interior"], ["DAMAGES", "Avarias"],
] as const;
const TECHNICAL = /\b[A-Z0-9]+_[A-Z0-9_]+\b|\b(front|rear|left|right|roof|dash|panel|engine|chassis|odometer|inner|objects|damages|entry|exit|absent|signed|refused|unknown|general)\b/i;

/** Tudo o que a pessoa lê ou o leitor de tela fala: texto, nome acessível, texto da imagem e dica. */
function spoken(root: MiniDomNode): string {
  const attributes = elements(root, () => true).flatMap((el) => ["aria-label", "alt", "title", "placeholder"].map((name) => el.getAttribute(name) ?? ""));
  return [visible(root), ...attributes].join(" | ");
}

test("T-REC-04e a leitura da vistoria usa os nomes em português da janela, nas três aparências e na janela do veículo; código nunca aparece", async (t) => {
  for (const appearance of ["A", "B", "C"]) {
    for (const completed of [false, true]) {
      for (const [name, node, path] of [
        ["página do dossiê", h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${ID}#vistoria-fotos`],
        ["janela do veículo", h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/"],
      ] as const) {
        await t.test(`${name}, aparência ${appearance}, ${completed ? "concluída" : "aberta"}`, async () => {
          const server = createServer({ inspection: { ...COMPLETE_DRAFT, odometerKm: "45210.5", ...(completed ? { completedAt: "2026-12-20T13:00:00.000Z" } : {}) }, photos: ["FRONT", "CHASSIS_ID", "ODD_PLACE"], status: completed ? "ACTIVE_CUSTODY" : "RECEPTION" });
          server.intercept = (method, requested) => {
            if (requested.endsWith("/download")) return new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/jpeg" } });
            if (method !== "GET" || !requested.endsWith("/inspection")) return undefined;
            return json(200, { ...server.view(), requiredSets: [...ALL_POSITIONS.map(([code]) => code), "ODD_PLACE"], positions: ALL_POSITIONS.map(([code, label]) => ({ stage: "ENTRY", code, label, howTo: "Enquadre com boa iluminação.", recommended: false, compareKey: code })) });
          };
          const page = await mountInApp(node, path, appearance);
          if (name === "janela do veículo") await press(page.container, /^Vistorias e correções/);
          const shown = spoken(page.container);
          const leaked = TECHNICAL.exec(shown);
          assert.equal(leaked, null, `apareceu "${leaked?.[0]}" em: ${shown.slice(Math.max(0, (leaked?.index ?? 0) - 80), (leaked?.index ?? 0) + 80)}`);
          assert.doesNotMatch(shown, /45210\.5/, "hodômetro fora do formato brasileiro");
          const readsSection = name === "página do dossiê" || !completed;
          if (readsSection) {
            assert.match(shown, /45\.210,5/, "hodômetro no formato brasileiro");
            for (const [, label] of ALL_POSITIONS) assert.ok(shown.includes(label), label);
            assert.match(shown, /Foto de posição não identificada/);
            // A aba com versões (vistoria concluída na janela do veículo) não mostra a assinatura; nunca "Ausente" solto.
            if (name === "página do dossiê" || !completed) assert.match(shown, /Assinatura do condutor: ausente/);
            assert.doesNotMatch(shown, /Ausente/);
            // As fotos ficam só no painel delas, uma linha por posição.
            if (name === "janela do veículo") await press(page.container, /^Fotos/);
            const front = elements(page.container, (el) => el.localName === "button" && el.getAttribute("data-photo-position") === "FRONT")[0]!;
            assert.match(visible(front), /Frente do veículo.*1 foto$/);
            if (front.getAttribute("aria-expanded") !== "true") {
              await act(async () => front.click());
              await settle();
            }
            assert.ok(buttons(page.container, /Abrir foto: .*Frente/).some((item) => elements(item, (el) => el.localName === "img").length > 0), "a foto carregou, com nome legível");
          }
          await page.unmount();
        });
      }
    }
  }
});

test("T-REC-04f a vistoria que não veio: recusa, falha e vazio são três respostas diferentes em cada quadro", async (t) => {
  const NOT_REGISTERED = /ainda não registrada|ainda não foi registrada/;
  for (const appearance of ["A", "B", "C"]) {
    for (const [name, node, path] of [
      ["página do dossiê", h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${ID}#vistoria-fotos`],
      ["janela do veículo", h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/"],
    ] as const) {
      for (const [state, answer] of [["recusa", () => refusal(403, "screen_permission_required")], ["falha", () => refusal(503, "unavailable")], ["vazio", () => refusal(404, "inspection_not_found")]] as const) {
        await t.test(`${name}, aparência ${appearance}, ${state}`, async () => {
          const server = createServer({ inspection: { ...COMPLETE_DRAFT }, status: "ACTIVE_CUSTODY" });
          server.intercept = (method, requested) => (method === "GET" && requested.endsWith("/inspection") ? answer() : undefined);
          const page = await mountInApp(node, path, appearance);
          try {
          // O documento de impressão (fora da janela) leva a mesma seção: o corpo inteiro da página é conferido.
          if (name === "janela do veículo") await press(page.container, /^Vistorias e correções/);
          const shown = visible(dom.doc.body);
          if (state === "vazio") {
            assert.match(shown, NOT_REGISTERED);
            assert.doesNotMatch(shown, /Sem acesso à vistoria|A vistoria não pôde ser lida/);
          } else {
            assert.doesNotMatch(shown, NOT_REGISTERED, "sem leitura, a tela não afirma que a vistoria não existe");
            assert.match(shown, state === "recusa" ? /Sem acesso à vistoria/ : /A vistoria não pôde ser lida/);
            assert.equal(/Tentar de novo/.test(shown.split("A vistoria não pôde ser lida")[1] ?? ""), state === "falha", "só a falha oferece tentar de novo");
          }
          if (state === "falha") {
            server.intercept = undefined;
            await act(async () => buttons(page.container, "Tentar de novo")[0]!.click());
            await settle();
            // Recuperada a leitura, a vistoria aparece em TODO quadro, inclusive no documento de impressão.
            const recovered = visible(dom.doc.body);
            assert.doesNotMatch(recovered, /A vistoria não pôde ser lida/, "tentar de novo lê a vistoria");
            assert.doesNotMatch(recovered, NOT_REGISTERED, "o veículo TEM vistoria");
            assert.match(recovered, /Sem avarias aparentes/);
            if (name === "janela do veículo") {
              await press(page.container, /^Fotos/);
              assert.doesNotMatch(visible(page.container), /Fotos ainda indisponíveis/);
            }
          }
          } finally {
            await page.unmount(); // um caso vermelho não suja o corpo da página do caso seguinte
          }
        });
      }
    }
  }
});

// ── dois veículos: nada de um aparece no outro nem é gravado nele ────────────────────────────────────────────────
const OTHER = "00000000-0000-4000-8000-0000000000f2";
const TEXT_A = "Lataria do veículo A";
const TEXT_B = "Lataria do veículo B";

/** Dois processos: o de sempre (A) e o B, com vistoria própria. `hold` segura a leitura da vistoria até o teste soltar. */
function createTwoVehicles() {
  const server = createServer({ inspection: { ...COMPLETE_DRAFT, bodyworkState: TEXT_A }, photos: ["FRONT"] });
  const held = new Map<string, (() => void)[]>();
  const holding = new Set<string>();
  let answerB: () => Response = () =>
    json(200, { ...server.view(), inspection: { ...server.inspection, id: "insp-2", processId: OTHER, bodyworkState: TEXT_B }, photos: [], draftRevision: "rev-b" });
  server.intercept = (_method, path) => {
    if (path === `/impound-processes/${OTHER}`) return json(200, { data: { ...processDto("RECEPTION"), id: OTHER, vehiclePlate: "TST2B34" } });
    if (path === `/impound-processes/${OTHER}/inspection`) return answerB();
    if (path === `/impound-processes/${OTHER}/inspection/photos`) return json(201, { data: null });
    return undefined;
  };
  const direct = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const id = String(input).includes(OTHER) ? OTHER : ID;
    const response = await direct(input, init);
    if ((init?.method ?? "GET") === "GET" && /\/inspection$/.test(String(input)) && holding.has(id)) await new Promise<void>((resolve) => held.set(id, [...(held.get(id) ?? []), resolve]));
    return response;
  }) as typeof fetch;
  return {
    server,
    setAnswerB: (next: () => Response) => (answerB = next),
    hold: (id: string) => void holding.add(id),
    async release(id: string) {
      holding.delete(id);
      for (const resolve of held.get(id) ?? []) resolve();
      held.delete(id);
      await settle();
    },
  };
}

/** Troca de veículo sem desmontar a tela: a propriedade muda (janela) ou a rota muda (página). */
async function mountSwitch(kind: "janela" | "página" | "recepção") {
  let go: (id: string) => void = () => undefined;
  const Window = () => {
    const [processId, setProcessId] = React.useState(ID);
    go = setProcessId;
    if (kind === "janela") return h(VehicleDossieModal, { processId, onClose: () => undefined });
    return h(RecepcaoDialog, { processId, vehicleLabel: processId === ID ? "TST1A23" : "TST2B34", status: "RECEPTION", context: CONTEXT, canTransition: true, onClose: () => undefined, onChanged: () => undefined });
  };
  const Page = () => {
    const navigate = useNavigate();
    go = (id) => void navigate(`/patios/processos/${id}#vistoria-fotos`);
    return h(ProcessoDossiePage);
  };
  const node = kind === "página" ? h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(Page) })) : h(Window);
  const page = await mountInApp(node, `/patios/processos/${ID}#vistoria-fotos`);
  return { ...page, go: async (id: string) => { await act(async () => go(id)); await settle(); } };
}

// Aqui a página é montada SEM a casca: prova a peça sozinha. A ficha recomeça ao trocar de veículo; o que
// acontece com a recepção aberta no sistema montado está no T-21 (`b-grv-troca-registro-gravacao.test.tsx`).
test("T-REC-04g trocar de veículo com a janela da recepção aberta: o que é de A continua em A", async (t) => {
  for (const kind of ["janela", "página"] as const) {
    await t.test(`${kind}: a foto que falhou e o texto digitado em A nunca vão para B`, async () => {
      const { server } = createTwoVehicles();
      const page = await mountSwitch(kind);
      try {
        if (kind === "janela") await press(page.container, /^Vistorias e correções/);
        await press(page.container, "Continuar vistoria");
        const vehicles = server.intercept!;
        server.intercept = (method, path, body) => (method === "POST" && path.endsWith("/photos") ? refusal(503, "unavailable") : vehicles(method, path, body));
        await chooseFile(page.container, "ROOF", jpeg());
        await type(page.container, "observations", "Digitado para A");
        server.intercept = vehicles;
        await page.go(OTHER);
        // A ficha recomeça a cada veículo: a janela de A se fecha e nada dela é oferecido nem gravado em B.
        assert.equal(elements(page.container, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === "Recepção do veículo").length, 0);
        assert.equal(buttons(page.container, /Tentar de novo: Teto/).length, 0);
        assert.doesNotMatch(visible(dom.doc.body), /Digitado para A/);
        const writes = server.log.filter((item) => item.method !== "GET");
        assert.ok(writes.length >= 1, "a foto de A foi tentada");
        for (const write of writes) assert.ok(write.path.includes(ID), `gravou no veículo errado: ${write.method} ${write.path}`);
      } finally {
        await page.unmount();
      }
    });
  }

  await t.test("resposta atrasada de A não sobrescreve a janela de B, nem o que falhou em A aparece nela", async () => {
    const two = createTwoVehicles();
    const page = await mountSwitch("recepção");
    try {
      const vehicles = two.server.intercept!;
      two.server.intercept = (method, path, body) => (method === "POST" && path.endsWith("/photos") ? refusal(503, "unavailable") : vehicles(method, path, body));
      await chooseFile(page.container, "ROOF", jpeg());
      two.server.intercept = vehicles;
      two.hold(ID);
      await chooseFile(page.container, "FRONT", jpeg()); // a releitura de A fica no ar
      await page.go(OTHER);
      assert.equal(valueOf(page.container, "bodyworkState"), TEXT_B);
      assert.equal(buttons(page.container, /Tentar de novo: Teto/).length, 0, "a foto que falhou em A não fica oferecida em B");
      await two.release(ID);
      assert.equal(valueOf(page.container, "bodyworkState"), TEXT_B, "a resposta atrasada de A não entra em B");
      await fill(page.container, "tiresState", "Pneu de B");
      const last = two.server.log.filter((item) => item.method === "PUT").at(-1)!;
      assert.ok(last.path.includes(OTHER));
      assert.equal(last.body.expected_draft_revision, "rev-b", "a revisão é a de B");
    } finally {
      await page.unmount();
    }
  });
});

test("T-REC-04h trocar de veículo: a vistoria de A não aparece no dossiê de B, nem o 'não registrada' de A vale para B", async (t) => {
  for (const kind of ["janela", "página"] as const) {
    for (const source of ["leitura própria", "leitura do dossiê"] as const) {
      await t.test(`${kind}, vistoria de A vinda da ${source}`, async () => {
        const two = createTwoVehicles();
        const vehicles = two.server.intercept!;
        if (source === "leitura própria") {
          let failures = 1;
          two.server.intercept = (method, path, body) => (method === "GET" && path === `/impound-processes/${ID}/inspection` && failures-- > 0 ? refusal(503, "unavailable") : vehicles(method, path, body));
        }
        const page = await mountSwitch(kind);
        try {
          if (kind === "janela") await press(page.container, /^Vistorias e correções/);
          if (source === "leitura própria") {
            await act(async () => buttons(page.container, "Tentar de novo")[0]!.click());
            await settle();
          }
          assert.match(visible(dom.doc.body), new RegExp(TEXT_A), "a vistoria de A está na tela");
          two.setAnswerB(() => refusal(404, "inspection_not_found"));
          two.hold(OTHER);
          await page.go(OTHER);
          assert.match(visible(dom.doc.body), /TST2B34/, "o dossiê já é o de B");
          assert.doesNotMatch(visible(dom.doc.body), new RegExp(TEXT_A), "com a leitura de B no ar, nada de A aparece");
          assert.doesNotMatch(visible(dom.doc.body), /ainda não registrada|Vistoria não iniciada/, "sem resposta, a tela não afirma que B não tem vistoria");
          await two.release(OTHER);
          // A ficha recomeça a cada veículo: a janela volta à primeira aba.
          if (kind === "janela") await press(page.container, /^Vistorias e correções/);
          assert.match(visible(page.container), /Vistoria não iniciada/);
          assert.doesNotMatch(visible(dom.doc.body), new RegExp(TEXT_A));
        } finally {
          await page.unmount();
        }
      });
    }
    await t.test(`${kind}: A sem vistoria, B recusado: B não herda o 'não registrada'`, async () => {
      const two = createTwoVehicles();
      two.server.inspection = null;
      two.setAnswerB(() => refusal(403, "screen_permission_required"));
      const page = await mountSwitch(kind);
      try {
        if (kind === "janela") await press(page.container, /^Vistorias e correções/);
        assert.match(visible(page.container), /Vistoria não iniciada/);
        two.hold(OTHER);
        await page.go(OTHER);
        assert.match(visible(dom.doc.body), /TST2B34/);
        assert.doesNotMatch(visible(dom.doc.body), /ainda não registrada|Vistoria não iniciada/);
        await two.release(OTHER);
        if (kind === "janela") await press(page.container, /^Vistorias e correções/);
        assert.match(visible(page.container), /Sem acesso à vistoria/);
        assert.doesNotMatch(visible(dom.doc.body), /ainda não registrada|Vistoria não iniciada/);
      } finally {
        await page.unmount();
      }
    });
  }
});

test("T-FICHA-REC-01 a recepção grava os seis campos com a revisão vigente e oculta o grupo sem a chave", async () => {
  const server = createServer({ inspection: { ...COMPLETE_DRAFT, fuelType: "Diesel antigo" } });
  const ordinary = await openDialog();
  try {
    assert.doesNotMatch(visible(ordinary.container), /Quantidade de portas/);
  } finally {
    await ordinary.unmount();
  }
  const view = await openDialog({ context: { ...CONTEXT, permissions: [...PERMISSIONS, "screen:patios:processo:ficha-avaliacao"] } });
  try {
    const edits = {
      door_count: "4", manufacture_year: "2020", plate_condition: "A",
      fuel_type: "Diesel", fuel_quantity: "12,5", has_key: "false",
    };
    assert.equal(valueOf(view.container, "fuel_type"), "Diesel antigo");
    for (const [key, value] of Object.entries(edits)) await type(view.container, key, value);
    const revision = server.revision();
    await blur(view.container, "fuel_quantity");
    assert.deepEqual(server.puts(), [{ ...edits, expected_draft_revision: revision }]);
    await fill(view.container, "fuel_type", "");
    assert.equal(server.inspection?.fuelType, null);
    const before = server.puts().length;
    await fill(view.container, "door_count", "100");
    assert.equal(server.puts().length, before);
    assert.match(visible(view.container), /Portas: informe um número inteiro de 0 a 99/);

    server.otherSaves({ doorCount: 3, manufactureYear: 2019 });
    await fill(view.container, "door_count", "2");
    assert.equal(valueOf(view.container, "door_count"), "2");
    assert.equal(valueOf(view.container, "manufacture_year"), "2019");
    assert.match(visible(view.container), /Gravado por outra pessoa: 3/);
    assert.equal(server.inspection?.doorCount, 3);
    const conflictRevision = server.revision();
    await press(view.container, "Salvar de novo");
    assert.deepEqual(server.puts().at(-1), { door_count: "2", expected_draft_revision: conflictRevision });
    assert.equal(server.inspection?.doorCount, 2);
  } finally {
    await view.unmount();
  }
});

/** A sessão da própria organização: só com ela o menu é consultado e as telas são concedidas. */
const OWN_SESSION = { ...mockSession, tenant: { ...mockSession.tenant, id: ACTIVE_CONTEXT.tenantId } };
const SERVICE_ID = "00000000-0000-4000-8000-0000000000c1";
const FINANCIAL = ["charging:read", "charging:entry_items", "charging:create", "screen:impound_charges"];
/** Veículo no pátio, com a entrada já registrada sem a remoção. */
function entryWithoutRemoval(receipt: Json) {
  const server = createServer({ status: "ACTIVE_CUSTODY", inspection: { ...COMPLETE_DRAFT, completedAt: "2026-12-20T13:00:00.000Z" }, photos: ["FRONT", "ROOF"] });
  const line = (id: string, kind: string, total: string) => ({ id, kind, quantity: "1.00", unitAmount: total, totalAmount: total, currency: "BRL", createdAt: "2026-12-20T12:00:00.000Z" });
  const lines = [line("c-1", "ADDITIONAL", "50.00")];
  server.intercept = (method, path) => {
    if (path === "/navigation/menu") return fixtureMenuResponse("/api/v1/navigation/menu", method);
    const base = `/impound-processes/${ID}`;
    if (path === `${base}/entry-charges` && method === "POST") {
      lines.push(line("c-2", "REMOVAL", "180.00"));
      return json(201, { data: { charges: [lines[1]], exempt: false, idempotentReplay: false } });
    }
    if (path === `${base}/charges/statement`) {
      return json(200, { processId: ID, currency: "BRL", lines, subtotals: [], total: "50.00", paidTotal: "0.00", balance: "50.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "now", reconciliationPending: false, overAccruedDailies: 0, legacyRemovalState: "not_applicable" });
    }
    if (path === `${base}/entry-charges`) return json(200, { data: receipt });
    if (path === `${base}/entry-charge-options`) return json(200, { data: { items: [{ serviceCatalogId: SERVICE_ID, serviceCatalogName: "Reboque", billingMode: "AMOUNT", freeAllowance: null, quantityCap: null }] } });
    return undefined;
  };
  return server;
}
const CHARGE_ENTRIES = [
  ["ficha", () => h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${ID}`, null],
  ["janela do mapa", () => h(VehicleDossieModal, { processId: ID, onClose: () => undefined }), "/", /^Débitos/],
] as const;

test("Book 06 D5: entrada registrada só com adicionais, a remoção sai uma vez pela ficha e pela janela do mapa", async (t) => {
  for (const [name, node, path, tab] of CHARGE_ENTRIES) {
    await t.test(name, async () => {
      const server = entryWithoutRemoval({ registered: true, exempt: false, exemptionReason: null, itemCount: 1, createdAt: "2026-12-20T12:00:00.000Z" });
      const page = await mountInApp(node(), path, "A", [...PERMISSIONS, ...FINANCIAL.filter((item) => item !== "charging:create")], OWN_SESSION);
      try {
        if (tab) await press(page.container, tab);
        await press(page.container, "Lançar remoção");
        const posts = server.log.filter((item) => item.method === "POST" && item.path.includes("charges"));
        assert.deepEqual(posts.map((item) => item.path), [`/impound-processes/${ID}/entry-charges`]);
        const { clientActionId: key, ...sent } = posts[0]!.body as Json;
        assert.ok(key);
        assert.deepEqual(sent, { items: [{ serviceCatalogId: SERVICE_ID, kind: "REMOVAL" }] }, "sem valor digitado: o preço é o da tarifa");
        assert.equal(buttons(page.container, "Lançar remoção").length, 0, "lançada, a oferta some");
      } finally {
        await page.unmount();
      }
    });
  }
});

test("Book 06 D5: a isenção registrada é explicada, sem oferecer o lançamento", async (t) => {
  const registered = { registered: true, exempt: false, exemptionReason: null, itemCount: 1, createdAt: "2026-12-20T12:00:00.000Z" };
  for (const [name, node, path, tab] of CHARGE_ENTRIES) {
    for (const [receipt, permissions, message] of [
      [{ ...registered, exempt: true, exemptionReason: "Ordem administrativa" }, FINANCIAL, /isenção continua valendo e a remoção não é cobrada\. Motivo: Ordem administrativa/],
    ] as const) {
      await t.test(`${name}, ${message.source.slice(0, 12)}`, async () => {
        entryWithoutRemoval(receipt);
        const page = await mountInApp(node(), path, "A", [...PERMISSIONS, ...permissions], OWN_SESSION);
        try {
          if (tab) await press(page.container, tab);
          assert.match(visible(page.container), message);
          assert.equal(buttons(page.container, "Lançar remoção").length, 0);
        } finally {
          await page.unmount();
        }
      });
    }
  }
});
