import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// d15colsrv (F4) — vistoria de coleta/entrega feita pela web como exceção: a justificativa vem antes de qualquer
// escrita, quem só consulta não tem botão, o selo "Feita pela web" aparece e cada recusa do contrato vira frase.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const KEY = "checklist_runs:execute_collection_exception";
const GESTOR = ["checklist_runs:read", "checklist_runs:create", KEY];
const SUPERVISOR = ["checklist_runs:read", "checklist_runs:create", "checklist_runs:update", "checklist_runs:complete"];
const JUSTIFICATION = { reason: "Aparelho sem bateria no local", justifiedBy: "00000000-0000-4000-8000-0000000000aa", justifiedAt: "2026-12-29T15:00:00.000Z" };

type Opts = {
  permissions: readonly string[];
  backendRoles?: string[];
  path: string;
  type?: string;
  exception?: boolean;
  custodyExit?: boolean;
  phaseUnidentified?: boolean;
  reopened?: boolean;
  justification?: typeof JUSTIFICATION | null;
  loseResponse?: boolean;
  userId?: string;
  tenantId?: string;
  refuse?: { status: number; reason: string };
};

async function montar(opts: Opts) {
  const writes: { line: string; body: Record<string, unknown> }[] = [];
  let recorded = opts.justification ?? null;
  const type = opts.type ?? "towing_collection";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (method !== "GET") {
      writes.push({ line: `${method} ${url}`, body });
      if (opts.loseResponse) throw new TypeError("Network error");
      if (opts.refuse) return json({ error: { code: "X", reason: opts.refuse.reason, message: "cru" } }, opts.refuse.status);
      if (url.endsWith("/collection-justification")) recorded = { ...JUSTIFICATION, reason: String(body.reason) };
      if (url.endsWith("/checklist-runs") && body.collectionJustification) recorded = { ...JUSTIFICATION, reason: String(body.collectionJustification) };
      return json({ data: { id: "r1", templateId: "a1", templateVersion: 1, status: "in_progress", startedAt: JUSTIFICATION.justifiedAt } }, 201);
    }
    if (url.includes("/comparison")) {
      return json({ data: {
        run: { id: "r1", templateId: "a1", status: "in_progress", isCollectionException: opts.exception ?? true, role: opts.phaseUnidentified ? null : opts.custodyExit ? "custody_exit" : "collection", ...(opts.custodyExit ? { relatedEntityType: "impound_process", relatedEntityId: "process-1" } : {}), phaseUnidentified: opts.phaseUnidentified ?? false, reopenedFromRunId: opts.reopened ? "anterior" : null, reopenReason: opts.reopened ? "Foto fora de foco" : null, collectionJustification: recorded },
        answers: opts.exception === false ? [{ componentId: "obs", value: "Pneu dianteiro com desgaste" }] : [],
        attachments: [], markers: [], comparison: { status: "in_progress", divergence: false },
      } });
    }
    if (url.includes("/available")) {
      return json({ data: [
        { id: "a1", name: "Coleta na via", category: "towing_collection", items: [] },
        { id: "b1", name: "Vistoria técnica", category: "technical_evidence", items: [] },
      ] });
    }
    if (url.includes("/render")) {
      return json({ data: { id: "a1", name: "Coleta leve", type, version: 1, schema: {}, components: [{ id: "obs", type: "observation", label: "Observações", required: false, orderIndex: 0, config: {} }] } });
    }
    return json({ data: [] });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter, Routes, Route } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { StartChecklistModal } = await import("../src/modules/checklists/components/StartChecklistModal");
  const { ChecklistRuntimePage } = await import("../src/modules/checklists/pages/ChecklistRuntimePage");

  const permissions = [...opts.permissions];
  window.localStorage.clear();
  const session = mockSessionForEmail("gestor.web@techsolutions.example");
  setStoredSessionPermissions({ ...session, user: { ...session.user, id: opts.userId ?? session.user.id, backendRoles: opts.backendRoles } }, permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: opts.tenantId ?? "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "tenant_checklist"], scope: "branch",
  }));

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[opts.path]}>
        <AuthProvider><TenantProvider><PermissionProvider>
          <Routes>
            <Route path="/operations/checklists/:checklistId/run" element={<ChecklistRuntimePage />} />
            <Route path="/operations/checklists/vistoria/:runId" element={<ChecklistRuntimePage />} />
            <Route path="/operations/checklists" element={<div>lista</div>} />
            <Route path="/selecionar-modelo" element={
              <StartChecklistModal context={{ tenantId: "ten-industrial-01" }} open onClose={() => {}} canCreate canExecuteCollection={false} />
            } />
          </Routes>
        </PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const dialog = () => all((el) => el.getAttribute("role") === "dialog")[0];
  const escrever = async (texto: string) => {
    const area = all((el) => el.localName === "textarea" && el.getAttribute("id") === "justificativa-vistoria-web")[0]!;
    await act(async () => { (propsOf(area).onChange as (e: unknown) => void)({ target: { value: texto } }); });
  };
  const enviar = async () => {
    const form = elements(dialog()!, (el) => el.localName === "form")[0]!;
    await act(async () => { (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { writes, all, botao, dialog, escrever, enviar, fechar, html: () => serialize(container) };
}

const NOVA = "/operations/checklists/a1/run";
const EXISTENTE = "/operations/checklists/vistoria/r1";

test("T04C-ROTA-UNICA a rota genérica não abre o executor de saída", async () => {
  const tela = await montar({ permissions: SUPERVISOR, path: EXISTENTE, exception: false, custodyExit: true });
  try {
    assert.match(tela.html(), /Acesso não permitido/);
    assert.equal(tela.botao("Salvar rascunho"), undefined);
    assert.deepEqual(tela.writes, []);
  } finally {
    await tela.fechar();
  }
});

test("coleta nova: justificativa antes de tudo; curta não grava; depois cria com o motivo", async () => {
  const tela = await montar({ permissions: GESTOR, path: NOVA });
  assert.ok(tela.dialog());
  assert.equal(tela.writes.length, 0, "nada é criado antes da justificativa");
  await tela.escrever("abc");
  await tela.enviar();
  assert.match(tela.html(), /pelo menos 5 caracteres/);
  assert.equal(tela.writes.length, 0);
  await tela.escrever("  Sem sinal no local  ");
  assert.match(tela.html(), /de 500/);
  await tela.enviar();
  assert.equal(tela.writes.length, 1);
  assert.match(tela.writes[0]!.line, /POST .*\/mobile\/checklist-runs$/);
  const { clientActionId, ...creation } = tela.writes[0]!.body;
  assert.match(String(clientActionId), /^[0-9a-f-]{36}$/);
  assert.deepEqual(creation, { checklistId: "a1", answers: [], collectionJustification: "Sem sinal no local" });
  assert.equal(tela.dialog(), undefined);
  assert.match(tela.html(), /Feita pela web/);
  assert.match(tela.html(), /Motivo: Sem sinal no local/);
  assert.match(tela.html(), /Esta vistoria não tem campos obrigatórios/);
  assert.doesNotMatch(tela.html(), /100% preenchido/);
  assert.ok(tela.botao("Concluir checklist"));
  await tela.fechar();
});

test("entrega já criada sem motivo: grava pela rota da justificativa e libera o preenchimento", async () => {
  const tela = await montar({ permissions: [KEY, "checklist_runs:read"], path: EXISTENTE, type: "towing_delivery" });
  assert.ok(tela.dialog());
  await tela.escrever("Cliente retirou o veículo antes");
  await tela.enviar();
  assert.match(tela.writes[0]!.line, /POST .*\/r1\/collection-justification$/);
  assert.deepEqual(tela.writes[0]!.body, { reason: "Cliente retirou o veículo antes" });
  assert.equal(tela.dialog(), undefined);
  assert.match(tela.html(), /Feita pela web/);
  assert.ok(tela.botao("Salvar rascunho"));
  await tela.fechar();
});

test("supervisor só consulta: sem botão de ação, com aviso, selo sem código de autor", async () => {
  const tela = await montar({ permissions: SUPERVISOR, path: EXISTENTE, justification: JUSTIFICATION });
  assert.equal(tela.dialog(), undefined);
  assert.equal(tela.botao("Salvar rascunho"), undefined);
  assert.equal(tela.botao("Concluir checklist"), undefined);
  assert.match(tela.html(), /Somente consulta/);
  assert.match(tela.html(), /Motivo: Aparelho sem bateria no local/);
  assert.match(tela.html(), /autor não informado/);
  assert.doesNotMatch(tela.html(), /0000000000aa/);
  assert.equal(tela.writes.length, 0);
  await tela.fechar();
});

test("Supervisor com chave individual continua somente em consulta", async () => {
  const tela = await montar({
    permissions: [...SUPERVISOR, KEY], backendRoles: ["legacy_yard_supervisor"], path: EXISTENTE,
  });
  try {
    assert.equal(Boolean(tela.dialog()), false, "a justificativa fica oculta");
    assert.equal(Boolean(tela.botao("Salvar rascunho")), false, "o comando de edição fica oculto");
    assert.match(tela.html(), /Somente consulta/);
  } finally {
    await tela.fechar();
  }
});

test("o seletor omite coleta de quem só pode iniciar outros tipos", async () => {
  const tela = await montar({ permissions: SUPERVISOR, path: "/selecionar-modelo" });
  try {
    assert.ok(tela.botao("Vistoria técnica"));
    assert.equal(tela.botao("Coleta na via"), undefined);
  } finally {
    await tela.fechar();
  }
});

test("supervisor não inicia coleta; Operador consulta vistoria de entrada sem controles de edição", async () => {
  const nova = await montar({ permissions: SUPERVISOR, path: NOVA });
  assert.match(nova.html(), /Somente consulta/);
  assert.equal(nova.writes.length, 0);
  assert.equal(nova.botao("Concluir checklist"), undefined);
  await nova.fechar();

  const entrada = await montar({
    permissions: ["checklist_runs:read", "impound:yard_exit_checklist_execute"],
    backendRoles: ["legacy_yard_operator"],
    path: EXISTENTE,
    exception: false,
    type: "custom",
  });
  try {
    assert.match(entrada.html(), /Pneu dianteiro com desgaste/);
    assert.match(entrada.html(), /Somente consulta/);
    assert.equal(entrada.all((el) => ["input", "textarea", "select"].includes(el.localName)).length, 0);
    assert.equal(entrada.botao("Salvar rascunho"), undefined);
    assert.equal(entrada.botao("Concluir checklist"), undefined);
    assert.deepEqual(entrada.writes, []);
  } finally {
    await entrada.fechar();
  }
});

test("as outras vistorias não pedem justificativa", async () => {
  const tela = await montar({ permissions: SUPERVISOR, path: NOVA, type: "technical_evidence", exception: false });
  assert.equal(tela.dialog(), undefined);
  assert.deepEqual(tela.writes[0]!.body, { checklistId: "a1", answers: [] });
  assert.ok(tela.botao("Concluir checklist"));
  await tela.fechar();
});

test("cada recusa do contrato vira frase em português no pop-up", async () => {
  const frases: [number, string, RegExp][] = [
    [403, "collection_execution_permission_required", /Só o Gestor de unidade para cima pode/],
    [409, "collection_justification_required", /informe por que a vistoria não foi feita no local/],
    [409, "collection_execution_empty_run_required", /começa em branco/],
    [404, "checklist_run_not_found", /não encontrada ou fora do seu alcance/],
    [500, "boom", /Verifique a conexão/],
  ];
  for (const [status, reason, frase] of frases) {
    const tela = await montar({ permissions: GESTOR, path: NOVA, refuse: { status, reason } });
    await tela.escrever("Sem sinal no local");
    await tela.enviar();
    assert.match(tela.html(), frase, reason);
    assert.ok(tela.dialog(), "o texto digitado não se perde");
    await tela.fechar();
  }
});

test("justificativa já registrada ou que não se aplica: aviso e a tela relê o que vale", async () => {
  for (const [reason, frase] of [["collection_justification_conflict", /A primeira é a que vale/], ["collection_justification_not_applicable", /não pede justificativa/]] as const) {
    const tela = await montar({ permissions: GESTOR, path: EXISTENTE, refuse: { status: 409, reason } });
    await tela.escrever("Sem sinal no local");
    await tela.enviar();
    assert.match(tela.html(), frase);
    await tela.fechar();
  }
});

test("dossiê: o selo aparece na versão feita pela web e só nela", async () => {
  const { adaptChecklistRunsResponse } = await import("../src/modules/patios/processes/processes.adapter");
  const { ChecklistRunsPanel } = await import("../src/modules/patios/processes/components/ChecklistRunsPanel");
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const base = { templateId: "a1", templateName: "Coleta", templateVersion: 1, status: "completed", startedAt: "2026-12-29T12:00:00.000Z", reopenedFromRunId: null, supersededByRunId: null, currentRunId: null };
  const runs = adaptChecklistRunsResponse({ data: { items: [{ ...base, id: "web", collectionJustification: { ...JUSTIFICATION, justifiedByName: "Gestora de demonstração" } }, { ...base, id: "app", collectionJustification: null }] } });
  const html = renderToStaticMarkup(React.createElement(ChecklistRunsPanel, { runs, loading: false, error: null, denied: false, onRetry() {} }));
  assert.equal(html.split("Feita pela web").length - 1, 1);
  assert.match(html, /Aparelho sem bateria no local/);
  assert.match(html, /29\/12\/2026/);
  assert.match(html, /Gestora de demonstração/);
  assert.doesNotMatch(html, /0000000000aa/);
});

test("visão legada sem evidência identifica a fase como desconhecida", async () => {
  const tela = await montar({
    permissions: SUPERVISOR, path: EXISTENTE, exception: false, phaseUnidentified: true,
  });
  try {
    assert.match(tela.html(), /Fase não identificada/);
    assert.equal(tela.dialog(), undefined);
    assert.equal(tela.writes.length, 0);
  } finally {
    await tela.fechar();
  }
});

test("a correção mostra seu motivo e a versão anterior sem pedir justificativa de novo", async () => {
  const tela = await montar({ permissions: GESTOR, path: EXISTENTE, reopened: true });
  try {
    assert.equal(tela.dialog(), undefined);
    assert.match(tela.html(), /Motivo da correção: Foto fora de foco/);
    assert.match(tela.html(), /\/operations\/checklists\/vistoria\/anterior/);
    assert.equal(tela.writes.length, 0);
  } finally {
    await tela.fechar();
  }
});

test("coleta nova: recarregar após perder a resposta reaproveita o identificador da criação", async () => {
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  try {
    const primeira = await montar({ permissions: GESTOR, path: NOVA, loseResponse: true });
    await primeira.escrever(JUSTIFICATION.reason);
    await primeira.enviar();
    const actionId = primeira.writes[0]?.body.clientActionId;
    await primeira.fechar();

    const otherActionIds = [];
    for (const scope of [{ userId: "outra-gestora" }, { tenantId: "outra-organizacao" }]) {
      const outra = await montar({ permissions: GESTOR, path: NOVA, ...scope });
      await outra.escrever(JUSTIFICATION.reason);
      await outra.enviar();
      otherActionIds.push(outra.writes[0]?.body.clientActionId);
      await outra.fechar();
    }

    const retomada = await montar({ permissions: GESTOR, path: NOVA });
    await retomada.escrever(JUSTIFICATION.reason);
    await retomada.enviar();
    const replayId = retomada.writes[0]?.body.clientActionId;
    const concluiu = retomada.html().includes("Feita pela web");
    await retomada.fechar();

    assert.match(String(actionId), /^[0-9a-f-]{36}$/);
    assert.equal(replayId, actionId);
    for (const otherActionId of otherActionIds) {
      assert.match(String(otherActionId), /^[0-9a-f-]{36}$/);
      assert.notEqual(otherActionId, actionId);
    }
    assert.ok(concluiu);
    assert.equal(storage.size, 0);
  } finally {
    if (original) Object.defineProperty(window, "sessionStorage", original);
    else Reflect.deleteProperty(window, "sessionStorage");
  }
});
