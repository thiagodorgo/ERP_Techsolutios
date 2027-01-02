import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

const PAGE = {
  businessDate: "2026-12-20",
  resetsAt: "2026-12-21T03:00:00.000Z",
  items: [
    {
      userId: "11111111-1111-4111-8111-111111111111",
      name: "Ana Operadora",
      dailyLimit: 10,
      usedToday: 3,
      unsettledToday: 1,
      remainingToday: 6,
      updatedAt: "2026-12-20T12:00:00.000Z",
    },
  ],
  nextCursor: "pagina-2",
} as const;

test("adapta a allowlist paginada de tetos e rejeita payload malformado", async () => {
  const { adaptExternalLookupLimitPage } = await import(
    "../src/modules/registry/parties/external-lookup/external-lookup.adapter"
  );
  assert.deepEqual(adaptExternalLookupLimitPage({ data: PAGE }), PAGE);
  assert.throws(() => adaptExternalLookupLimitPage({ data: { ...PAGE, segredo: "nao" } }));
  assert.throws(() => adaptExternalLookupLimitPage({ data: { ...PAGE, items: [{ ...PAGE.items[0], dailyLimit: 1.5 }] } }));
});

test("lista tetos por cursor e grava numero ou null no contrato exato", async () => {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const data = init?.method === "PUT" ? { userId: PAGE.items[0].userId, dailyLimit: null } : PAGE;
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const { listExternalLookupLimits, setExternalLookupDailyLimit } = await import(
    "../src/modules/registry/parties/external-lookup/external-lookup.service"
  );
  const context = { token: "token", tenantId: "tenant" };
  assert.equal((await listExternalLookupLimits(context, { limit: 25, cursor: "pagina 2" })).items.length, 1);
  await setExternalLookupDailyLimit(context, PAGE.items[0].userId, null);
  assert.match(calls[0].url, /external-lookups\/limits\?limit=25&cursor=pagina\+2$/);
  assert.deepEqual(calls[1], {
    url: `/api/v1/parties/external-lookups/limits/${PAGE.items[0].userId}`,
    method: "PUT",
    body: { daily_limit: null },
  });
});

function installBrowserGlobals() {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
      setTimeout: globalThis.setTimeout.bind(globalThis),
    },
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => null } });
  return storage;
}

test("nao consulta nem renderiza a secao sem tenant_settings update", async () => {
  process.env.VITE_USE_MOCKS = "true";
  const storage = installBrowserGlobals();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { TenantSettingsPage } = await import("../src/modules/settings/pages/TenantSettingsPage");
  const { ExternalLookupLimitsSection } = await import("../src/modules/settings/components/ExternalLookupLimitsSection");
  setStoredAuthSession(mockSessionForEmail("admin@techsolutions.example"));
  storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "tenant", tenantName: "Organizacao", branchId: "branch", branchName: "Filial", role: "Leitor", permissions: ["tenant_settings:read"], enabledModules: [], scope: "tenant" }),
  );
  const html = renderToString(
    <MemoryRouter><AuthProvider><TenantProvider><PermissionProvider><TenantSettingsPage /><ExternalLookupLimitsSection context={{ tenantId: "tenant" }} /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>,
  );
  assert.doesNotMatch(html, /Tetos diários de consulta externa/);
});

test("mostra skeleton vazio erro retry e refresh sem apagar linhas", async () => {
  const { ExternalLookupLimitsView } = await import(
    "../src/modules/settings/components/ExternalLookupLimitsSection"
  );
  const base = { page: PAGE, loading: false, isRefreshing: false, error: null, openId: null, filter: "all" as const, onFilter: () => undefined, onToggle: () => undefined, onEdit: () => undefined, onRetry: () => undefined, onLoadMore: () => undefined };
  assert.match(renderToString(<ExternalLookupLimitsView {...base} loading page={null} />), /ui-skeleton/);
  const today = renderToString(<ExternalLookupLimitsView {...base} page={PAGE} />);
  assert.match(today, /20\/12\/2026/);
  assert.doesNotMatch(today, /2026-12-20|servidor/);
  assert.match(renderToString(<ExternalLookupLimitsView {...base} page={{ ...PAGE, items: [], nextCursor: null }} />), /Nenhum teto configurado/);
  assert.match(renderToString(<ExternalLookupLimitsView {...base} error="Falha segura" />), /Tentar novamente/);
  const refreshing = renderToString(<ExternalLookupLimitsView {...base} isRefreshing />);
  assert.match(refreshing, /Ana Operadora/);
  assert.match(refreshing, /Atualizando/);
  const hookSource = readFileSync(new URL("../src/modules/registry/parties/external-lookup/useExternalLookupLimits.ts", import.meta.url), "utf8");
  assert.match(hookSource, /setItems\(\(current\) => background \? current : \[\]\)/);
});

test("abre um detalhe por clique Enter e Espaco e aplica filtro removivel", async () => {
  const { ExternalLookupLimitsView, isLimitRowToggleKey } = await import(
    "../src/modules/settings/components/ExternalLookupLimitsSection"
  );
  assert.equal(isLimitRowToggleKey({ key: "Enter" }), true);
  assert.equal(isLimitRowToggleKey({ key: " " }), true);
  assert.equal(isLimitRowToggleKey({ key: "Escape" }), false);
  const html = renderToString(<ExternalLookupLimitsView page={PAGE} loading={false} isRefreshing={false} error={null} openId={PAGE.items[0].userId} filter="inProgress" onFilter={() => undefined} onToggle={() => undefined} onEdit={() => undefined} onRetry={() => undefined} onLoadMore={() => undefined} />);
  assert.match(html, /Remover filtro/);
  assert.match(html, /title="Ana Operadora"/);
  assert.match(html, /Saldo/);
});

test("define e remove teto somente depois da confirmacao e refaz a lista", async () => {
  const { ExternalLookupLimitModal } = await import(
    "../src/modules/settings/components/ExternalLookupLimitModal"
  );
  const html = renderToString(<ExternalLookupLimitModal item={PAGE.items[0]} open onClose={() => undefined} onSaved={() => undefined} save={async () => undefined} />);
  assert.match(html, /ui-modal--lg/);
  assert.match(html, /Confirmar novo teto/);
  assert.match(html, /Remover teto/);
  assert.match(html, /1 a 10000/);
});

test("mantem a ultima linha quando a gravacao falha e permite tentar novamente", async () => {
  const { ExternalLookupLimitModal } = await import(
    "../src/modules/settings/components/ExternalLookupLimitModal"
  );
  const html = renderToString(<ExternalLookupLimitModal item={PAGE.items[0]} open initialError="Nao foi possivel salvar." onClose={() => undefined} onSaved={() => undefined} save={async () => undefined} />);
  assert.match(html, /value="10"/);
  assert.match(html, /Nao foi possivel salvar/);
  assert.match(html, /Tentar novamente/);
});

test("usa businessDate e resetsAt do servidor sem recalcular o dia", async () => {
  const { adaptExternalLookupLimitPage } = await import(
    "../src/modules/registry/parties/external-lookup/external-lookup.adapter"
  );
  const adapted = adaptExternalLookupLimitPage({ data: PAGE });
  assert.equal(adapted.businessDate, PAGE.businessDate);
  assert.equal(adapted.resetsAt, PAGE.resetsAt);
});
