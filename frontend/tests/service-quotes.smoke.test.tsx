import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderOrcamentos(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { OrcamentosPage } = await import("../src/modules/registry/service-quotes/pages/OrcamentosPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/operations/quotes"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <OrcamentosPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("orçamentos renderiza cabeçalho, filtro de situação, ação de criar e estado vazio (D-007)", async () => {
  const html = await renderOrcamentos(["service_quotes:read", "service_quotes:create", "service_quotes:update"]);

  assert.match(html, /Orçamentos/);
  assert.match(html, /Preço congelado a partir da Tarifa vigente/);
  assert.match(html, /Novo orçamento/);
  assert.match(html, /Nenhum orçamento encontrado/);
  assert.match(html, /Rascunho/);
  assert.match(html, /Aprovado/);
  // Linguagem PT-BR de negócio: nunca "tenant".
  assert.doesNotMatch(html, /\btenant\b/i);
});

test("orçamentos esconde 'Novo orçamento' sem permissão de criação", async () => {
  const html = await renderOrcamentos(["service_quotes:read"]);
  assert.match(html, /Orçamentos/);
  assert.match(html, /Nenhum orçamento encontrado/);
  assert.doesNotMatch(html, /Novo orçamento/);
});

test("modal de criação mostra origem do preço (Tarifa/Manual), serviço, veículo, pátio, origem e destino obrigatórios", async () => {
  const { ServiceQuoteFormModal } = await import("../src/modules/registry/service-quotes/components/ServiceQuoteFormModal");
  const html = renderToString(<ServiceQuoteFormModal context={{}} onClose={() => undefined} onSaved={() => undefined} />);
  assert.match(html, /Novo orçamento/);
  assert.match(html, /Origem do preço/);
  assert.match(html, /Tarifa publicada/);
  assert.match(html, /Manual/);
  for (const label of ["Serviço", "Placa", "Cor", "Modelo", "Proprietário", "Pátio responsável", "Endereço de origem", "Endereço de destino"]) assert.ok(html.includes(`${label} *`), label);
});

// Veto cognicao-visual (ciclo 1) — serviço/OS/cliente viram SELECTS de rótulo humano (mata o input de
// UUID). Aqui o modal recebe as opções e renderiza o NOME do serviço, não o id.
test("modal usa selects de referência com rótulo humano (não UUID)", async () => {
  const { ServiceQuoteFormModal } = await import("../src/modules/registry/service-quotes/components/ServiceQuoteFormModal");
  const html = renderToString(
    <ServiceQuoteFormModal
      context={{}}
      services={[{ id: "svc-uuid-1", label: "Guincho Pesado" }]}
      customers={[{ id: "cus-uuid-1", label: "Transportadora Alfa" }]}
      workOrders={[{ id: "wo-uuid-1", label: "OS-2026-001" }]}
      onClose={() => undefined}
      onSaved={() => undefined}
    />,
  );
  const selectCount = (html.match(/<select/g) ?? []).length;
  assert.equal(selectCount >= 4, true); // serviço + OS + cliente + origem do preço
  assert.match(html, /Guincho Pesado/);
  assert.match(html, /Transportadora Alfa/);
  assert.match(html, /OS-2026-001/);
});

// ---------- adapter (formatação + validação + B1) ----------

test("formatMoney emite valor COM moeda (lição B1)", async () => {
  const { formatMoney } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  const out = formatMoney(1234.5, "BRL");
  assert.match(out, /1\.234,50/);
  assert.match(out, /R\$/);
});

test("getServiceQuoteStatusLabel/Tone traduz e colore por situação", async () => {
  const { getServiceQuoteStatusLabel, getServiceQuoteStatusTone } = await import(
    "../src/modules/registry/service-quotes/service-quotes.adapter"
  );
  assert.equal(getServiceQuoteStatusLabel("draft"), "Rascunho");
  assert.equal(getServiceQuoteStatusLabel("approved"), "Aprovado");
  assert.equal(getServiceQuoteStatusLabel("rejected"), "Recusado");
  assert.equal(getServiceQuoteStatusLabel("void"), "Anulado");
  assert.equal(getServiceQuoteStatusTone("approved"), "success");
  assert.equal(getServiceQuoteStatusTone("rejected"), "danger");
  assert.equal(getServiceQuoteStatusTone("void"), "default");
  assert.equal(getServiceQuoteStatusTone("draft"), "info");
});

test("getServiceQuotePriceSourceLabel traduz origem", async () => {
  const { getServiceQuotePriceSourceLabel } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  assert.equal(getServiceQuotePriceSourceLabel("tariff"), "Tarifa");
  assert.equal(getServiceQuotePriceSourceLabel("manual"), "Manual");
});

const FORM_MODEL = "../src/modules/registry/service-quotes/service-quote-form.model";

test("validateQuoteForm exige serviço", async () => {
  const { validateQuoteForm, EMPTY_QUOTE_FORM } = await import(FORM_MODEL);
  assert.ok(validateQuoteForm(EMPTY_QUOTE_FORM).serviceCatalogId);
  assert.equal(validateQuoteForm({ ...EMPTY_QUOTE_FORM, serviceCatalogId: "svc" }).serviceCatalogId, undefined);
});

test("validateQuoteForm exige valor unitário no preço manual, e o ponto de milhar não vira decimal", async () => {
  const { validateQuoteForm, EMPTY_QUOTE_FORM, parseDecimal } = await import(FORM_MODEL);
  const manual = { ...EMPTY_QUOTE_FORM, serviceCatalogId: "svc", priceSource: "manual" };
  for (const unitPrice of ["", "abc", "-1", "10,999", "99999999999"]) assert.ok(validateQuoteForm({ ...manual, unitPrice }).unitPrice, unitPrice);
  assert.equal(validateQuoteForm({ ...manual, unitPrice: "10" }).unitPrice, undefined);
  assert.deepEqual(["1.500", "1.500,50", "1500,5", "1500.50"].map(parseDecimal), [1500, 1500.5, 1500.5, 1500.5]);
});

test("validateQuoteForm rejeita quantidade <= 0", async () => {
  const { validateQuoteForm, EMPTY_QUOTE_FORM } = await import(FORM_MODEL);
  for (const quantity of ["0", "0,00", "-2", "x", ""]) assert.ok(validateQuoteForm({ ...EMPTY_QUOTE_FORM, quantity }).quantity, quantity);
  assert.equal(validateQuoteForm({ ...EMPTY_QUOTE_FORM, quantity: "1,5" }).quantity, undefined);
});

test("[R-A4] origem e destino por ponto no mapa: vale o par dentro da faixa; 0/0, metade e fora da faixa não", async () => {
  const { validateQuoteForm, buildServiceQuoteBody, EMPTY_QUOTE_FORM } = await import(FORM_MODEL);
  const at = (destinationLatitude: string, destinationLongitude: string) => validateQuoteForm({ ...EMPTY_QUOTE_FORM, destinationLatitude, destinationLongitude });
  const ok = at("-23,55", "-46.63");
  assert.deepEqual([ok.destinationAddress, ok.destinationLatitude, ok.destinationLongitude], [undefined, undefined, undefined]);
  const body = buildServiceQuoteBody({ ...EMPTY_QUOTE_FORM, destinationLatitude: "-23,55", destinationLongitude: "-46.63" }, { clientActionId: "k" });
  assert.deepEqual([body.destination_latitude, body.destination_longitude], [-23.55, -46.63]);
  assert.ok(at("0", "0").destinationAddress, "0/0 não é destino");
  assert.ok(at("91", "-46.63").destinationLatitude);
  assert.ok(at("-23.55", "").destinationLongitude, "meio ponto não vale");
  assert.ok(validateQuoteForm({ ...EMPTY_QUOTE_FORM, serviceLatitude: "1", serviceLongitude: "181" }).serviceLongitude);
});

test("mergeQuoteForm: o que a pessoa digitou fica; o que ela não tocou passa a ser o valor relido", async () => {
  const { mergeQuoteForm, EMPTY_QUOTE_FORM } = await import(FORM_MODEL);
  const merged = mergeQuoteForm({ ...EMPTY_QUOTE_FORM, vehiclePlate: "ABC1D23" }, EMPTY_QUOTE_FORM, { ...EMPTY_QUOTE_FORM, vehiclePlate: "ZZZ9Z99", vehicleColor: "Preta" });
  assert.deepEqual([merged.vehiclePlate, merged.vehicleColor], ["ABC1D23", "Preta"]);
});

test("adaptServiceQuoteResponse aceita resposta sem os campos do orçamento completo", async () => {
  const { adaptServiceQuoteResponse, formatQuotePlace } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  const row = adaptServiceQuoteResponse({ data: { id: "q1", serviceCatalogId: "svc", destinationLatitude: "" } })!;
  assert.deepEqual([row.vehiclePlate, row.yardId, row.destinationLatitude, row.missingFields, row.rejectionReason], [null, null, null, [], null]);
  assert.equal(formatQuotePlace(row, "destination"), "Não informado");
});

test("adaptServiceQuotesResponse aceita snake_case e emite DTO completo (B1)", async () => {
  const { adaptServiceQuotesResponse } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  const data = adaptServiceQuotesResponse({
    items: [
      {
        id: "q1",
        work_order_id: "wo1",
        customer_id: "c1",
        service_catalog_id: "svc1",
        source_tariff_id: "t1",
        frozen_unit_price: 250,
        frozen_currency: "BRL",
        quantity: 2,
        frozen_total: 500,
        frozen_at: "2026-07-13T00:00:00.000Z",
        price_source: "tariff",
        status: "draft",
        is_active: true,
        created_at: "2026-07-13T00:00:00.000Z",
      },
    ],
    pagination: { limit: 20, offset: 0, total: 1 },
  });
  assert.equal(data.items.length, 1);
  const row = data.items[0]!;
  assert.equal(row.frozenUnitPrice, 250);
  assert.equal(row.frozenCurrency, "BRL");
  assert.equal(row.frozenTotal, 500);
  assert.equal(row.workOrderId, "wo1");
  assert.equal(row.customerId, "c1");
  assert.equal(row.priceSource, "tariff");
});

test("filterServiceQuotes filtra por situação de cadastro (isActive) e por busca", async () => {
  const { filterServiceQuotes } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  const base = {
    id: "q",
    workOrderId: "wo-123",
    customerId: null,
    serviceCatalogId: "svc-abc",
    sourceTariffId: null,
    frozenUnitPrice: 10,
    frozenCurrency: "BRL",
    quantity: 1,
    frozenTotal: 10,
    frozenAt: "2026-07-13T00:00:00.000Z",
    priceSource: "tariff" as const,
    status: "draft" as const,
    isActive: true,
    createdAt: "2026-07-13T00:00:00.000Z",
  };
  const items = [base, { ...base, id: "q2", isActive: false, workOrderId: "wo-999" }];
  assert.equal(filterServiceQuotes(items, { search: "", isActive: "active" }).length, 1);
  assert.equal(filterServiceQuotes(items, { search: "", isActive: "inactive" }).length, 1);
  assert.equal(filterServiceQuotes(items, { search: "wo-999", isActive: "all" }).length, 1);
});

test("filterServiceQuotes casa o RÓTULO resolvido (nome do serviço), não só o UUID", async () => {
  const { filterServiceQuotes } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  const item = {
    id: "q",
    workOrderId: null,
    customerId: null,
    serviceCatalogId: "svc-uuid-xyz",
    sourceTariffId: null,
    frozenUnitPrice: 10,
    frozenCurrency: "BRL",
    quantity: 1,
    frozenTotal: 10,
    frozenAt: "2026-07-13T00:00:00.000Z",
    priceSource: "tariff" as const,
    status: "draft" as const,
    isActive: true,
    createdAt: "2026-07-13T00:00:00.000Z",
  };
  const resolve = (q: typeof item) => (q.serviceCatalogId === "svc-uuid-xyz" ? ["Guincho Pesado"] : []);
  // sem resolver: buscar "guincho" não acha (só casa o UUID)
  assert.equal(filterServiceQuotes([item], { search: "guincho", isActive: "all" }).length, 0);
  // com resolver: casa o nome
  assert.equal(filterServiceQuotes([item], { search: "guincho", isActive: "all" }, resolve).length, 1);
});

test("shortRef encurta UUID e formatQuantity usa pt-BR", async () => {
  const { shortRef, formatQuantity } = await import("../src/modules/registry/service-quotes/service-quotes.adapter");
  assert.equal(shortRef("1234567890abcdef"), "12345678…");
  assert.equal(shortRef(null), "—");
  assert.equal(formatQuantity(2), "2");
});

// ---------- a decisão do orçamento: diálogo único e desfechos ----------

const APPROVE_MODEL = "../src/modules/registry/service-quotes/service-quote-approve.model";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

// CE-G1 (a) fonte GERADA (varre frontend/src/** inteiro), (b) membro não previsto = NEGAR (só o arquivo da definição e o
// diálogo podem chamar), (c) mutações M10a/M10b/M10c do plano (acrescentadas ao fim de QuoteTab.tsx e OrcamentosPage.tsx).
const SRC_ROOT = fileURLToPath(new URL("../src/", import.meta.url));
const APPROVE_DEFINITION = "modules/registry/service-quotes/service-quotes.service.ts";
const APPROVE_DIALOG = "modules/registry/service-quotes/components/ServiceQuoteApproveDialog.tsx";
const APPROVE_ROUTE_RE = /service-quotes\b[^\n]*\/approve/;

function listFrontendSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) listFrontendSources(path, acc);
    else if (/\.tsx?$/.test(name)) acc.push(path);
  }
  return acc;
}

type ApproveCall = { readonly file: string; readonly line: number; readonly form: "texto" | "alias" | "namespace" };

function escapeIdentifier(identifier: string): string {
  return identifier.replace(/\$/g, "\\$");
}

function scanApproveCallers() {
  const files = listFrontendSources(SRC_ROOT).map((path) => ({
    rel: relative(SRC_ROOT, path).split("\\").join("/"),
    text: readFileSync(path, "utf8"),
  }));
  const calls: ApproveCall[] = [];
  const routes: Array<{ readonly file: string; readonly line: number }> = [];
  for (const { rel, text } of files) {
    const lines = text.split(/\r?\n/);
    // (b) alias: `import { approveServiceQuote as X }`; X seguido de `(` é chamada.
    const aliases: string[] = [];
    for (const match of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'][^"']+["']/g)) {
      for (const spec of match[1].matchAll(/\bapproveServiceQuote\s+as\s+([A-Za-z_$][\w$]*)/g)) aliases.push(spec[1]);
    }
    // (c) namespace: `import * as ns`; `ns.approveServiceQuote(` é chamada.
    const namespaces = [...text.matchAll(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*["'][^"']+["']/g)].map((m) => m[1]);
    lines.forEach((content, index) => {
      const line = index + 1;
      // (a) toda ocorrência textual de `approveServiceQuote(` (pega também chamada sem import).
      if (/\bapproveServiceQuote\s*\(/.test(content)) calls.push({ file: rel, line, form: "texto" });
      for (const alias of aliases) {
        if (new RegExp(`(?<![\\w$.])${escapeIdentifier(alias)}\\s*\\(`).test(content)) calls.push({ file: rel, line, form: "alias" });
      }
      for (const ns of namespaces) {
        if (new RegExp(`(?<![\\w$.])${escapeIdentifier(ns)}\\s*\\.\\s*approveServiceQuote\\s*\\(`).test(content)) {
          calls.push({ file: rel, line, form: "namespace" });
        }
      }
      if (APPROVE_ROUTE_RE.test(content)) routes.push({ file: rel, line });
    });
  }
  return { fileCount: files.length, calls, routes };
}

test("[G-APPROVE] só o diálogo chama approveServiceQuote, e só o service monta a rota de aprovação do orçamento", (t) => {
  const scan = scanApproveCallers();
  const fora = scan.calls.filter((call) => call.file !== APPROVE_DEFINITION && call.file !== APPROVE_DIALOG);
  const rotaFora = scan.routes.filter((route) => route.file !== APPROVE_DEFINITION);
  t.diagnostic(
    `[G-APPROVE] arquivos=${scan.fileCount} · chamadas=${scan.calls.length} (no diálogo=${scan.calls.filter((c) => c.file === APPROVE_DIALOG).length}) · fora=${fora.length} · rotas=${scan.routes.length} · rota fora=${rotaFora.length}`,
  );
  // Denominadores: a varredura enxerga o código, a definição, a chamada legítima do diálogo e a rota do service.
  assert.ok(scan.fileCount > 100, `arquivos varridos em frontend/src: ${scan.fileCount}`);
  assert.ok(scan.calls.some((c) => c.file === APPROVE_DEFINITION), "a definição de approveServiceQuote foi vista");
  assert.ok(scan.calls.some((c) => c.file === APPROVE_DIALOG), "a chamada do diálogo foi vista");
  assert.ok(scan.routes.some((r) => r.file === APPROVE_DEFINITION), "a rota do service foi vista");
  assert.deepEqual(fora.map((c) => `${c.file}:${c.line} (${c.form})`), [], "chamada de approveServiceQuote fora do diálogo de aprovação");
  assert.deepEqual(rotaFora.map((r) => `${r.file}:${r.line}`), [], "rota de aprovação do orçamento montada fora do service");
});

test("[R-A2] desfechos por status e reason, numa função só para aprovar, recusar e salvar", async () => {
  const { ApiError } = await import("../src/services/api/client");
  const { quoteErrorOutcome } = await import(APPROVE_MODEL);
  const naoConfirmada = "Não foi possível confirmar. Feche e confira a situação do orçamento antes de tentar de novo.";
  const casos: Array<[Error, string, string]> = [
    [new ApiError(409, "x", "SERVICE_QUOTE_CONFLICT", "quote_changed"), "reload_here", "Este orçamento mudou depois que você abriu. Confira os dados atualizados."],
    [new ApiError(422, "x", "SERVICE_QUOTE_UNPROCESSABLE", "quote_expired"), "keep_open", "Este orçamento está vencido. Recuse e crie outro."],
    [new ApiError(422, "x", "SERVICE_QUOTE_UNPROCESSABLE", "quote_empty"), "keep_open", "Este orçamento não tem valor para aprovar."],
    [new ApiError(422, "x", "WORK_ORDER_UNPROCESSABLE", "invalid_service_reference"), "keep_open", "Não foi possível concluir. Confira os dados do orçamento."],
    [new ApiError(409, "x", "SERVICE_QUOTE_CONFLICT", "quote_already_approved"), "close_and_reload", "Este orçamento já foi aprovado e já gerou uma ordem de serviço."],
    [new ApiError(409, "x", "SERVICE_QUOTE_CONFLICT", "quote_not_approvable"), "close_and_reload", "Este orçamento não está mais em rascunho."],
    [new ApiError(409, "x", "SERVICE_QUOTE_CONFLICT", "duplicate_quote_for_service"), "keep_open", "Já existe um orçamento ativo para esta ordem de serviço e este serviço."],
    [new ApiError(503, "x", "WORK_ORDER_BUSY", "work_order_create_busy"), "keep_open", "O pátio ou o seu acesso está sendo alterado neste momento. Nada foi gravado. Tente de novo em instantes."],
    [new ApiError(403, "x", "FORBIDDEN", "permission_required"), "blocked", "Você não tem permissão para decidir orçamentos nesta organização."],
    [new ApiError(404, "x", "SERVICE_QUOTE_NOT_FOUND", "not_found"), "close_and_reload", "Este orçamento não foi encontrado nesta organização."],
    [new ApiError(500, "x"), "keep_open", naoConfirmada],
    [new Error("rede"), "keep_open", naoConfirmada],
  ];
  for (const [error, action, message] of casos) {
    const outcome = quoteErrorOutcome(error);
    assert.deepEqual(outcome, { action, message }, `${(error as { status?: number }).status ?? "rede"}/${(error as { reason?: string }).reason ?? "-"}`);
  }
});

test("[R-A2] envio duplo: o segundo envio em voo é ignorado e não chega ao servidor", async () => {
  const { createSubmitter } = await import(APPROVE_MODEL);
  let calls = 0;
  const pending: Array<(value: string) => void> = [];
  const submit = createSubmitter(() => {
    calls += 1;
    return new Promise<string>((resolve) => pending.push(resolve));
  });
  const first = submit();
  const second = submit();
  assert.equal(calls, 1, "o segundo envio chegou ao servidor");
  assert.deepEqual(await second, { kind: "ignored" });
  pending[0]("os-1");
  assert.deepEqual(await first, { kind: "done", value: "os-1" });
  const third = submit();
  assert.equal(calls, 2, "depois de concluído, um novo envio volta a chamar");
  pending[1]("os-2");
  assert.deepEqual(await third, { kind: "done", value: "os-2" });
});

test("[acabamento] o aviso de sucesso da tela Orçamentos não imprime o identificador da OS e traz o link abrir OS", async () => {
  process.env.VITE_USE_MOCKS = "true";
  const { approvedNoticeFor, ActionNoticeBody } = await import("../src/modules/registry/service-quotes/pages/OrcamentosPage");
  const workOrderId = "3f2b8c1e-7d4a-4c2b-9e1f-0a1b2c3d4e5f";
  const notice = approvedNoticeFor({ workOrderId });
  assert.equal(UUID_RE.test(notice.text), false, `o texto do aviso imprime o identificador: ${notice.text}`);
  const html = renderToString(<ActionNoticeBody notice={notice} />);
  const visible = html.replace(/<[^>]+>/g, "");
  assert.equal(UUID_RE.test(visible), false, `o aviso visível imprime o identificador: ${visible}`);
  assert.match(visible, /Orçamento aprovado/);
  assert.match(html, new RegExp(`<a href="/work-orders/${workOrderId}">abrir OS</a>`));
});
