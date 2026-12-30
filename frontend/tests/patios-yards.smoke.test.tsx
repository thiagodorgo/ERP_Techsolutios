import assert from "node:assert/strict";
import { withTokenColors } from "./helpers/cores-dos-tokens";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();

  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  const windowStub = {
    localStorage,
    addEventListener: (event: string, listener: EventListener) => {
      const eventListeners = listeners.get(event) ?? new Set<EventListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    removeEventListener: (event: string, listener: EventListener) => {
      listeners.get(event)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, "window", { configurable: true, value: windowStub });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) },
  });

  return { clear: () => storage.clear(), localStorage };
}

const browser = installBrowserTestGlobals();

const TENANT_ID = "ten-industrial-01";
const BRANCH_ID = "fil-sp-01";

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: BRANCH_ID,
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderPatios(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/patios/patios"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <PatiosPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("pátios renderiza cabeçalho, tabs de situação, ação de criar e estado vazio honesto (D-007)", async () => {
  const html = await renderPatios(["yard:read", "yard:create", "yard:update"]);

  assert.match(html, /Pátios/);
  // TELAS PR-D — padrão do protótipo: kicker + subtítulo novo (locais de guarda).
  assert.match(html, /Locais de guarda da organização/);
  assert.match(html, /Novo pátio/);
  assert.match(html, /Nenhum pátio encontrado/);
  // KPIs de decisão (contagens reais; janela vazia → zeros honestos, nunca fabricação).
  assert.match(html, /Pátios ativos/);
  // Sem impound:read no teste, os KPIs de custódia/ocupação DEGRADAM honestamente para o cadastro.
  assert.match(html, /Capacidade prevista/);
  assert.match(html, /sem acesso à custódia/);
  // A coluna acompanha a degradação (sem resumo de ocupação → capacidade prevista).
  assert.match(html, /CAPACIDADE PREVISTA/);
  // Situação em PT-BR de negócio (linguagem white-label).
  assert.match(html, /Ativos/);
  assert.match(html, /Inativos/);
  // D-007: modo mock não fabrica linhas.
  assert.doesNotMatch(html, /Pátio Central|yard-1/);
});

test("pátios esconde 'Novo pátio' sem a permissão yard:create", async () => {
  const html = await renderPatios(["yard:read"]);

  assert.match(html, /Pátios/);
  assert.match(html, /Nenhum pátio encontrado/);
  // Esconde-fino: sem yard:create não há botão no header NEM no convite honesto (o backend é a autoridade).
  assert.doesNotMatch(html, /Novo pátio/);
});

test("pátios: linguagem white-label — nunca 'tenant' nem 'polícia'; §allowlist não vaza tenant_id/branchId", async () => {
  const html = await renderPatios(["yard:read", "yard:create", "yard:update"]);

  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
  // §2.8 allowlist: o identificador técnico do tenant/filial nunca é renderizado como dado.
  assert.doesNotMatch(html, new RegExp(TENANT_ID));
  assert.doesNotMatch(html, new RegExp(BRANCH_ID));
});

test("modal de novo pátio traz o fuso horário padrão America/Sao_Paulo", async () => {
  const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
  const html = renderToString(<YardFormModal yard={null} context={{}} onClose={() => undefined} onSaved={() => undefined} />);

  assert.match(html, /Novo pátio/);
  assert.match(html, /America\/Sao_Paulo/);
  assert.match(html, /Fuso horário/);
  assert.doesNotMatch(html, /\btenant\b/i);
});

// B-PATIO-FILIAL-OBRIGATORIA · T-06 (CA-06) — todo pátio tem filial: o modal pede a filial, a lista é só de filiais
// ativas do tipo Filial e os erros do servidor viram português, sem termo técnico nem id.
test("modal de pátio exige a filial, lista só filiais ativas e traduz os erros", async () => {
  const { validateYard, buildYardUpdatePatch, describeYardSaveError } = await import("../src/modules/patios/yards/yards.adapter");
  const { YARD_BRANCH_OPTIONS_PATH } = await import("../src/modules/patios/yards/useYardLinkOptions");
  const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");

  // Validação local: sem filial → erro no campo branchId; com filial → sem erro nele.
  const semFilial = validateYard({ name: "Pátio", address: "Rua X, 1" });
  assert.deepEqual(
    semFilial.filter((error) => error.field === "branchId"),
    [{ field: "branchId", message: "Informe a filial do pátio." }],
  );
  assert.equal(validateYard({ name: "Pátio", address: "Rua X, 1", branchId: "   " }).some((error) => error.field === "branchId"), true);
  assert.equal(validateYard({ name: "Pátio", address: "Rua X, 1", branchId: "b-1" }).some((error) => error.field === "branchId"), false);

  // A lista pedida ao servidor é só de filiais ativas do tipo Filial (nem setor, nem UOP, nem inativa).
  const query = new URLSearchParams(YARD_BRANCH_OPTIONS_PATH.split("?")[1]);
  assert.equal(YARD_BRANCH_OPTIONS_PATH.split("?")[0], "/branches");
  assert.equal(query.get("kind"), "FILIAL");
  assert.equal(query.get("status"), "active");

  // Edição: a filial só vai no PATCH quando mudou (omitir mantém no servidor).
  const initial = {
    id: "y-1", name: "P", address: "Rua", capacityHint: null, timezone: "America/Sao_Paulo", active: true, createdAt: "", updatedAt: "",
    document: null, legalName: null, tradeName: null, cityIbgeCode: null, street: null, addressNumber: null, addressComplement: null,
    addressNeighborhood: null, addressCity: null, addressState: null, zipCode: null, phone: null, email: null, managerName: null,
    managerDocument: null, policeStationId: null, financialAccountId: null, bankCode: null, bankAgency: null, bankAgencyDigit: null,
    bankAccount: null, bankAccountDigit: null, bankAccountType: null, latitude: null, longitude: null, branchId: "b-1",
  };
  const draft = {
    name: "P", address: "Rua", timezone: "America/Sao_Paulo", capacityHint: "", active: true, document: "", legalName: "", tradeName: "",
    cityIbgeCode: "", street: "", addressNumber: "", addressComplement: "", addressNeighborhood: "", addressCity: "", addressState: "",
    zipCode: "", phone: "", email: "", managerName: "", managerDocument: "", bankCode: "", bankAgency: "", bankAgencyDigit: "",
    bankAccount: "", bankAccountDigit: "", bankAccountType: "", latitude: "", longitude: "",
  };
  assert.equal("branchId" in buildYardUpdatePatch(initial, { ...draft, branchId: "b-1" }), false, "filial igual não vai no PATCH");
  assert.equal(buildYardUpdatePatch(initial, { ...draft, branchId: "b-2" }).branchId, "b-2", "filial trocada vai no PATCH");

  // Erros do servidor pelo `reason`, em português.
  assert.equal(describeYardSaveError(422, "branch_required"), "Informe a filial do pátio.");
  assert.equal(describeYardSaveError(422, "invalid_branch_reference"), "Filial não encontrada.");
  assert.equal(describeYardSaveError(422, "branch_not_filial"), "Escolha uma filial (não setor nem UOP).");
  assert.equal(describeYardSaveError(422, "branch_inactive"), "Esta filial está inativa.");
  assert.equal(describeYardSaveError(404, "not_found"), "Pátio não encontrado.");

  // O modal renderiza o campo Filial obrigatório (carregando no primeiro quadro) e nenhum termo técnico.
  const html = renderToString(<YardFormModal yard={null} context={{}} onClose={() => undefined} onSaved={() => undefined} />);
  assert.match(html, /Filial \*/);
  assert.match(html, /Carregando filiais/);
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /branch_id|branchId|FILIAL\b/);
});

// TELAS PR-D (junta) — funções puras da tela: KPIs do cadastro, faixa de ocupação e o gate do convite honesto.
test("PR-D: computeYardKpis deriva só do que existe; shouldShowInvite exige 1 pátio REAL, sem filtro e com permissão", async () => {
  const { computeYardKpis, shouldShowInvite, occupancyTone } = await import("../src/modules/patios/yards/pages/PatiosPage");

  const kpis = computeYardKpis([
    { id: "a", name: "A", address: "", capacityHint: 40, timezone: "America/Sao_Paulo", active: true, createdAt: "", updatedAt: "" },
    { id: "b", name: "B", address: "", capacityHint: null, timezone: "America/Sao_Paulo", active: true, createdAt: "", updatedAt: "" },
    { id: "c", name: "C", address: "", capacityHint: 10, timezone: "America/Sao_Paulo", active: false, createdAt: "", updatedAt: "" },
  ]);
  assert.equal(kpis.total, 3);
  assert.equal(kpis.ativos, 2);
  assert.equal(kpis.inativos, 1);
  assert.equal(kpis.capacidadePrevista, 40, "soma só a capacidade dos ATIVOS informados");
  assert.equal(kpis.semCapacidade, 1);

  const base = { canCreate: true, loading: false, error: null, serverTotal: 1, hasActiveFilters: false };
  assert.equal(shouldShowInvite(base), true);
  assert.equal(shouldShowInvite({ ...base, canCreate: false }), false, "sem yard:create o convite não vira beco sem saída");
  assert.equal(shouldShowInvite({ ...base, serverTotal: 12 }), false, "usa o total do SERVIDOR, não o da janela");
  assert.equal(shouldShowInvite({ ...base, hasActiveFilters: true }), false);
  assert.equal(shouldShowInvite({ ...base, error: "falhou" }), false);

  // Faixas do protótipo: saudável < 60 ≤ atenção ≤ 85 < crítica.
  assert.equal(withTokenColors(occupancyTone(35).bar).toUpperCase(), "#22C55E");
  assert.equal(withTokenColors(occupancyTone(70).bar).toUpperCase(), "#F59E0B");
  assert.equal(withTokenColors(occupancyTone(92).bar).toUpperCase(), "#DC2626");
});

test("demo pátio: vagas distinguem carregamento, erro recuperável e vazio concluído", async () => {
  const { PatioSpotsState } = await import("../src/modules/patios/yards/pages/PatioDetailPage");
  const render = (props: { loading: boolean; error: string | null; isEmpty: boolean }) =>
    renderToString(
      <PatioSpotsState {...props} onRetry={() => undefined}>
        <span>Mapa de vagas</span>
      </PatioSpotsState>,
    );

  const loading = render({ loading: true, error: null, isEmpty: true });
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, /Nenhuma vaga cadastrada/);

  const failed = render({ loading: false, error: "Falha temporária.", isEmpty: true });
  assert.match(failed, /Não foi possível carregar as vagas/);
  assert.match(failed, /Tentar de novo/);
  assert.doesNotMatch(failed, /Nenhuma vaga cadastrada/);

  const empty = render({ loading: false, error: null, isEmpty: true });
  assert.match(empty, /Nenhuma vaga cadastrada/);
  assert.doesNotMatch(empty, /aria-busy="true"/);
});

test("as vagas do detalhe de pátio usam os painéis de estado padrão", async () => {
  const { PatioSpotsState } = await import("../src/modules/patios/yards/pages/PatioDetailPage");
  const render = (error: string | null) =>
    renderToString(
      <PatioSpotsState loading={false} error={error} isEmpty onRetry={() => undefined}>
        <span>Mapa de vagas</span>
      </PatioSpotsState>,
    );

  const failed = render("Falha temporária.");
  assert.match(failed, /role="alert" data-state="error"/);
  assert.match(failed, /Não foi possível carregar as vagas[\s\S]*Tentar de novo/);
  assert.doesNotMatch(failed, /Mapa de vagas|Nenhuma vaga cadastrada/);

  const empty = render(null);
  assert.match(empty, /data-state="empty"[\s\S]*Nenhuma vaga cadastrada/);
  assert.doesNotMatch(empty, /role="alert"|Tentar de novo|Mapa de vagas/);
});

test("demo pátio: área selecionada sem carga concluída é 'carregando', nunca 'vazio'", async () => {
  const { spotsViewState } = await import("../src/modules/patios/yards/pages/PatioDetailPage");
  // 1º quadro: a área acabou de ser escolhida e o efeito ainda não disparou a consulta.
  assert.equal(spotsViewState({ selectedAreaId: "area-1", loadedAreaId: null, loading: false, error: null, count: 0 }), "loading");
  // Troca de área: as vagas na tela ainda são da área anterior.
  assert.equal(spotsViewState({ selectedAreaId: "area-2", loadedAreaId: "area-1", loading: false, error: null, count: 24 }), "loading");
  // Consulta em curso sem nada na tela (inclusive "Tentar de novo").
  assert.equal(spotsViewState({ selectedAreaId: "area-1", loadedAreaId: "area-1", loading: true, error: null, count: 0 }), "loading");
  // Refresh com vagas na tela mantém o mapa.
  assert.equal(spotsViewState({ selectedAreaId: "area-1", loadedAreaId: "area-1", loading: true, error: null, count: 24 }), "ready");
  assert.equal(spotsViewState({ selectedAreaId: "area-1", loadedAreaId: "area-1", loading: false, error: "falhou", count: 0 }), "error");
  assert.equal(spotsViewState({ selectedAreaId: "area-1", loadedAreaId: "area-1", loading: false, error: null, count: 0 }), "empty");
  assert.equal(spotsViewState({ selectedAreaId: "area-1", loadedAreaId: "area-1", loading: false, error: null, count: 24 }), "ready");
});

test("demo pátio: seletores mostram carregamento desabilitado e erros com nova tentativa", async () => {
  const { SpotPickerSelectors } = await import("../src/modules/patios/processes/components/SpotPickerModal");
  const base = {
    yards: [],
    yardId: "yard-1",
    spots: [],
    spotId: "",
    onYardChange: () => undefined,
    onSpotChange: () => undefined,
    onRetryYards: () => undefined,
    onRetrySpots: () => undefined,
  };

  const loading = renderToString(
    <SpotPickerSelectors {...base} loadingYards loadingSpots yardsError={null} spotsError={null} />,
  );
  assert.match(loading, /Carregando pátios…/);
  assert.match(loading, /Carregando vagas…/);
  assert.equal((loading.match(/disabled=""/g) ?? []).length, 2);

  const failed = renderToString(
    <SpotPickerSelectors
      {...base}
      loadingYards={false}
      loadingSpots={false}
      yardsError="Falha nos pátios."
      spotsError="Falha nas vagas."
    />,
  );
  assert.match(failed, /Não foi possível carregar os pátios/);
  assert.match(failed, /Não foi possível carregar as vagas/);
  assert.equal((failed.match(/Tentar de novo/g) ?? []).length, 2);
});

test("demo pátio: processos do mapa respeitam teto 100 e paginam até receber todos", async () => {
  const originalMocks = process.env.VITE_USE_MOCKS;
  process.env.VITE_USE_MOCKS = "false";
  const originalFetch = globalThis.fetch;
  const calls: URL[] = [];
  const processDto = (index: number) => ({
    id: `proc-${index}`,
    yard_id: "yard-1",
    vehicle_plate: `TST${String(index).padStart(4, "0")}`,
    status: "ACTIVE_CUSTODY",
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(url);
    // Mesma regra do backend (parseLimit em src/modules/impound/impound.validators.ts): limit de 1 a 100, senão 400.
    const limit = Number(url.searchParams.get("limit"));
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return new Response(JSON.stringify({ error: { reason: "invalid_limit" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    const offset = Number(url.searchParams.get("offset"));
    const items = offset === 0
      ? Array.from({ length: 100 }, (_, index) => processDto(index))
      : [processDto(100)];
    return new Response(JSON.stringify({ items, pagination: { limit: 100, offset, total: 101 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const { listProcessesByYard } = await import("../src/modules/patios/processes/processes.service");
    const items = await listProcessesByYard({}, "yard-1");
    assert.equal(items.length, 101);
    assert.deepEqual(calls.map((url) => url.searchParams.get("limit")), ["100", "100"]);
    assert.deepEqual(calls.map((url) => url.searchParams.get("offset")), ["0", "100"]);
    assert.ok(calls.every((url) => url.searchParams.get("yard_id") === "yard-1"));
  } finally {
    globalThis.fetch = originalFetch;
    process.env.VITE_USE_MOCKS = originalMocks;
  }
});

// B-GRV-PATIO-CONTA-ALHEIA — a conta do pátio recebe o dinheiro do balcão.
type SentRequest = { readonly method: string; readonly path: string; readonly body: Record<string, unknown> };
type SaveReply = { readonly status: number; readonly error: Record<string, unknown> } | "ok";
const SHARED_CODE = { code: "YARD_ACCOUNT_SHARED", reason: "shared_account_confirmation_required" };

test("T-PC-07 a tela explica cada recusa e confirma a conta dividida", async () => {
  const saved = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, mocks: process.env.VITE_USE_MOCKS };
  process.env.VITE_USE_MOCKS = "false";
  const { elements, installMiniDom, propsOf, text } = await import("./helpers/mini-dom");
  type El = Parameters<typeof propsOf>[0];
  const { doc } = installMiniDom();
  const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
  const settle = async () => {
    for (let index = 0; index < 8; index += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  };

  const sent: SentRequest[] = [];
  let replies: SaveReply[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const accounts = [["acc-1", "Caixa Um"], ["acc-2", "Caixa Dois"], ["acc-3", "Caixa Três"]].map(([id, name]) => ({
    id, name, kind: "cash", currency: "BRL", openingBalance: 0, status: "active", isActive: true,
  }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if ((init?.method ?? "GET") === "GET") {
      return json(200, { items: url.pathname.endsWith("/financial-accounts") ? accounts : [], pagination: { limit: 100, offset: 0, total: 0 } });
    }
    sent.push({ method: init!.method!, path: url.pathname, body: JSON.parse(String(init!.body)) as Record<string, unknown> });
    const reply = replies.shift() ?? "ok";
    return reply === "ok" ? json(200, { data: { id: "y-1", name: "Pátio Um" } }) : json(reply.status, { error: { message: "texto interno do servidor", ...reply.error } });
  }) as typeof fetch;

  const { createRoot } = await import("react-dom/client");
  const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
  const yard = {
    id: "y-1", name: "Pátio Um", address: "Rua X, 1", capacityHint: null, timezone: "America/Sao_Paulo", active: true, createdAt: "", updatedAt: "",
    document: null, legalName: null, tradeName: null, cityIbgeCode: null, street: null, addressNumber: null, addressComplement: null,
    addressNeighborhood: null, addressCity: null, addressState: null, zipCode: null, phone: null, email: null, managerName: null,
    managerDocument: null, policeStationId: null, financialAccountId: "acc-1", bankCode: null, bankAgency: null, bankAgencyDigit: null,
    bankAccount: null, bankAccountDigit: null, bankAccountType: null, latitude: null, longitude: null, branchId: "b-1",
  };
  const context = {};
  const saves: unknown[] = [];

  async function open() {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => root.render(<YardFormModal yard={yard} context={context} onClose={() => undefined} onSaved={(item) => saves.push(item)} />));
    await settle();
    const field = (id: string): El => elements(container, (el) => el.getAttribute("id") === id)[0]!;
    const button = (label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
    const change = async (id: string, value: string) =>
      act(async () => (propsOf(field(id)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    const press = async (label: string) => {
      const target = button(label);
      assert.ok(target, `botão ausente: ${label}`);
      await act(async () => (propsOf(target).onClick as () => void)());
      await settle();
    };
    const submit = async () => {
      const form = elements(container, (el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }));
      await settle();
    };
    const close = async () => {
      await act(async () => root.unmount());
      doc.body.removeChild(container);
    };
    return { container, field, button, change, press, submit, close, page: () => text(container) };
  }

  try {
    const SWAP = "O dinheiro do balcão passa a entrar na conta nova. Se houver caixa aberto na conta antiga, feche-o e abra outro na nova; até lá, o pátio não recebe em dinheiro.";
    const REMOVE = "Sem conta, o balcão deste pátio não recebe.";

    // Aviso antes de salvar: ao trocar e ao retirar; sem mudança, nenhum.
    let form = await open();
    assert.ok(!form.page().includes(SWAP) && !form.page().includes(REMOVE), "sem mudança, sem aviso");
    await form.change("yard-field-phone", "11999990000");
    assert.ok(!form.page().includes("Atenção ao recebimento"), "outro campo não avisa");
    await form.change("yard-field-financial-account", "acc-2");
    assert.ok(form.page().includes(SWAP));
    await form.change("yard-field-financial-account", "");
    assert.ok(form.page().includes(REMOVE) && !form.page().includes(SWAP));
    await form.change("yard-field-financial-account", "acc-1");
    assert.ok(!form.page().includes("Atenção ao recebimento"), "voltou para a mesma conta, sem aviso");
    await form.close();

    // Cada recusa tem a sua frase, também no campo da conta; nada do servidor aparece cru.
    for (const [status, reason, phrase] of [
      [400, "invalid_financial_account_reference", "Você não pode usar esta conta. Peça a quem vê a empresa inteira para ligá-la ao pátio."],
      [403, "account_link_forbidden", "Só quem vê a empresa inteira pode retirar a conta do pátio."],
      [422, "financial_account_inactive", "Esta conta está inativa."],
    ] as const) {
      form = await open();
      await form.change("yard-field-financial-account", "acc-2");
      replies = [{ status, error: { code: "YARD_INVALID", reason } }];
      await form.submit();
      assert.ok(form.page().includes(phrase), `${reason}: ${form.page()}`);
      assert.equal(form.field("yard-field-financial-account").getAttribute("aria-invalid"), "true", reason);
      assert.ok(!/texto interno|Já existe um pátio|account/.test(form.page()), reason);
      await form.close();
    }
    const { describeYardSaveError } = await import("../src/modules/patios/yards/yards.adapter");
    assert.equal(describeYardSaveError(409, SHARED_CODE.reason), "Esta conta já recebe de outro pátio. O dinheiro dos pátios vai ficar junto. Confirmar?");

    // Conta dividida: Voltar mantém o que foi digitado; Confirmar envia UMA vez, com a confirmação.
    form = await open();
    await form.change("yard-field-phone", "11999990000");
    await form.change("yard-field-financial-account", "acc-2");
    sent.length = 0;
    replies = [{ status: 409, error: { ...SHARED_CODE, details: { yardNames: ["Pátio Dois"] } } }];
    await form.submit();
    assert.ok(form.page().includes("Esta conta já recebe de: Pátio Dois. O dinheiro dos pátios vai ficar junto. Confirmar?"), form.page());
    assert.equal(form.button("Salvar alterações"), undefined, "a pergunta toma o lugar dos botões");
    await form.press("Voltar");
    assert.ok(!form.page().includes("Confirmar?"));
    assert.equal(propsOf(form.field("yard-field-phone")).value, "11999990000");
    assert.equal(propsOf(form.field("yard-field-financial-account")).value, "acc-2");
    assert.equal(sent.length, 1);
    assert.equal("confirmSharedAccount" in sent[0]!.body, false, "o primeiro envio não confirma sozinho");

    replies = [{ status: 409, error: { ...SHARED_CODE, details: { yardNames: ["Pátio Dois"] } } }, "ok"];
    await form.submit();
    const confirm = propsOf(form.button("Confirmar")!).onClick as () => void;
    await act(async () => {
      confirm();
      confirm();
    });
    await settle();
    assert.equal(sent.length, 3, "dois cliques em Confirmar, um envio");
    assert.deepEqual(sent[2], { method: "PATCH", path: "/api/v1/yards/y-1", body: { phone: "11999990000", financialAccountId: "acc-2", confirmSharedAccount: true } });
    assert.equal(saves.length, 1);
    await form.close();

    // A confirmação vale só para a conta perguntada: trocar a conta desfaz a pergunta.
    form = await open();
    await form.change("yard-field-financial-account", "acc-2");
    replies = [{ status: 409, error: { ...SHARED_CODE, details: { yardNames: ["Pátio Dois"] } } }];
    await form.submit();
    await form.change("yard-field-financial-account", "acc-3");
    assert.equal(form.button("Confirmar"), undefined);
    assert.ok(form.button("Salvar alterações"));
    await form.close();
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: saved.window });
    Object.defineProperty(globalThis, "document", { configurable: true, value: saved.document });
    globalThis.fetch = saved.fetch;
    process.env.VITE_USE_MOCKS = saved.mocks;
  }
});

async function sharedErrorOf(status: number, error: unknown) {
  const { ApiError, apiRequest } = await import("../src/services/api/client");
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    await apiRequest("/yards/y-1", { method: "PATCH", token: "t" });
  } catch (value) {
    assert.ok(value instanceof ApiError);
    return value;
  } finally {
    globalThis.fetch = original;
  }
  return assert.fail("a chamada deveria falhar");
}

test("T-PC-07b pátio fora do acesso entra no aviso sem nome nem quantidade", async () => {
  const { sharedAccountQuestion } = await import("../src/modules/patios/yards/yards.adapter");
  const partial = await sharedErrorOf(409, { ...SHARED_CODE, details: { yardNames: ["Pátio Um"], hasYardsOutOfReach: true } });
  assert.equal(
    sharedAccountQuestion(partial.sharedAccount),
    "Esta conta já recebe de: Pátio Um e de outro pátio fora do seu acesso. O dinheiro dos pátios vai ficar junto. Confirmar?",
  );
  for (const flag of [undefined, false, "true", 1]) {
    const whole = await sharedErrorOf(409, { ...SHARED_CODE, details: { yardNames: ["Pátio Um", "Pátio Dois"], hasYardsOutOfReach: flag } });
    assert.equal(sharedAccountQuestion(whole.sharedAccount), "Esta conta já recebe de: Pátio Um, Pátio Dois. O dinheiro dos pátios vai ficar junto. Confirmar?");
  }
});

test("T-PC-07c a leitura dos nomes de pátio é fechada", async () => {
  const long = "P".repeat(500);
  const twenty = Array.from({ length: 20 }, (_, index) => `Pátio ${index + 1}`);
  const ok = await sharedErrorOf(409, { ...SHARED_CODE, details: { yardNames: [long, ...twenty.slice(1)], yardCount: 20, agencia: "7391", itemIndex: 1 } });
  assert.deepEqual(ok.sharedAccount, { yardNames: ["P".repeat(200), ...twenty.slice(1)], outOfReach: false }, "corta em 200 e não leva outro campo");
  assert.equal(ok.details, undefined);
  for (const [label, yardNames] of [
    ["mais de 20", [...twenty, "Pátio 21"]],
    ["lista vazia", []],
    ["texto solto", "Pátio Um"],
    ["número na lista", ["Pátio Um", 2]],
    ["objeto na lista", [{ name: "Pátio Um" }]],
    ["nome em branco", ["Pátio Um", "  "]],
    ["ausente", undefined],
  ] as const) {
    assert.equal((await sharedErrorOf(409, { ...SHARED_CODE, details: { yardNames } })).sharedAccount, undefined, label);
  }
  const details = { yardNames: ["Pátio Um"] };
  assert.equal((await sharedErrorOf(422, { ...SHARED_CODE, details })).sharedAccount, undefined, "outro status");
  assert.equal((await sharedErrorOf(409, { ...SHARED_CODE, code: "OUTRO", details })).sharedAccount, undefined, "outro código");
  assert.equal((await sharedErrorOf(409, { ...SHARED_CODE, details: null })).sharedAccount, undefined, "sem detalhes");
});
