import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React, { type ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";

import { DETAIL_A, ORGANIZATION_A, ORGANIZATION_SYSTEM, jsonResponse } from "./helpers/plat-org.fixture";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB fatia 3F — Visão Geral da Plataforma e Detalhe da Organização (D-DONO-2012-BESPOKE-REFERENCIA):
// layout da referência; estados, cor por token e peças da biblioteca do padrão. Tudo montado de verdade.

const dom = installMiniDom();
const { createRoot } = await import("react-dom/client");
const { Route, Routes } = await import("react-router-dom");
const { PlatformOverviewPage } = await import("../src/modules/platform/pages/PlatformOverviewPage");
const { PlatformTenantDetailPage } = await import("../src/modules/platform/pages/PlatformTenantDetailPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => { for (let step = 0; step < 8; step += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

const ALL = ["platform:health:read", "platform:tenants:read", "platform:tenants:update", "platform:tenants:suspend", "platform:users:create_admin", "platform:billing:read", "platform:billing:manage"];
const OVERVIEW = {
  activeOrgs: 1,
  totalOrgs: 3,
  totalUsers: 12,
  orgs: [
    { id: "org-a", name: "Alpha Campo", slug: "alpha", status: "active", moduleCount: 3, userCount: 12, createdAt: "2026-02-01T00:00:00Z" },
    { id: "sys", name: "Plataforma", slug: "platform", status: "active", moduleCount: 0, userCount: 0, createdAt: "2026-01-01T00:00:00Z" },
  ],
};

const ok = (data: unknown) => jsonResponse({ data });

let location = "";
function Probe() {
  location = useLocation().pathname;
  return null;
}

async function mount(path: string, permissions: readonly string[], fetcher: (url: string) => Response) {
  process.env.VITE_USE_MOCKS = "";
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Super Admin"], permissions: [...permissions] } });
  globalThis.fetch = (async (input: RequestInfo | URL) => fetcher(String(input))) as typeof fetch;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const tree: ReactElement = (
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider><TenantProvider><PermissionProvider>
        <Probe />
        <Routes>
          <Route path="/platform/overview" element={<PlatformOverviewPage />} />
          <Route path="/platform/tenants/:tenantId" element={<PlatformTenantDetailPage />} />
        </Routes>
      </PermissionProvider></TenantProvider></AuthProvider>
    </MemoryRouter>
  );
  await act(async () => root.render(tree));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); container.parentNode?.removeChild(container); } };
}

const byClass = (root: MiniDomElement, cls: string) => elements(root, (el) => hasClass(el, cls));
const state = (root: MiniDomElement, tone: string) => elements(root, (el) => el.getAttribute("data-state") === tone);
const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button").map((el) => text(el).trim());
const click = async (root: MiniDomElement, label: string) => {
  const button = elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
  assert.ok(button, `botão ausente: ${label}`);
  await act(async () => button.click());
  await settle();
};
const tick = async () => {
  const interval = [...dom.intervals].reverse().find((item) => item.fn !== null);
  assert.ok(interval?.fn);
  await act(async () => interval.fn?.());
  await settle();
};

const overviewPage = (responses: Array<() => Response>) => {
  let call = 0;
  return mount("/platform/overview", ALL, () => responses[Math.min(call++, responses.length - 1)]());
};

test("visão geral: cartões da biblioteca, linha sem botão que abre por clique, Enter e Espaço", async () => {
  const page = await overviewPage([() => ok(OVERVIEW)]);
  assert.equal(byClass(page.container, "pat-kpi").length, 2);
  assert.match(text(page.container), /Usuários totais/);
  assert.match(text(page.container), /Mostrando as primeiras 2 de 3/);
  const rows = byClass(page.container, "pat-table__row");
  assert.equal(rows.length, 2);
  assert.equal(elements(rows[0], (el) => el.localName === "button").length, 0);
  assert.equal(rows[1].getAttribute("role"), null, "a organização de sistema não abre");

  await act(async () => rows[0].click());
  assert.equal(location, "/platform/tenants/org-a");
  await page.unmount();

  for (const key of ["Enter", " "]) {
    const again = await overviewPage([() => ok(OVERVIEW)]);
    const row = byClass(again.container, "pat-table__row")[0];
    const onKeyDown = propsOf(row).onKeyDown as (event: unknown) => void;
    await act(async () => onKeyDown({ key, preventDefault() {} }));
    assert.equal(location, "/platform/tenants/org-a", `tecla ${JSON.stringify(key)}`);
    await again.unmount();
  }
});

test("visão geral: estados do padrão (vazio, erro com nova tentativa, sem permissão)", async () => {
  const empty = await overviewPage([() => ok({ activeOrgs: 0, totalOrgs: 0, totalUsers: 0, orgs: [] })]);
  assert.equal(state(empty.container, "empty").length, 1);
  await empty.unmount();

  const failed = await overviewPage([() => jsonResponse(null, 500), () => ok(OVERVIEW)]);
  assert.equal(state(failed.container, "error").length, 1);
  assert.equal(byClass(failed.container, "pat-kpi").length, 0, "erro sem dado não mostra número");
  await click(failed.container, "Tentar de novo");
  assert.match(text(failed.container), /Alpha Campo/);
  await failed.unmount();

  for (const status of [401, 403]) {
    const refused = await overviewPage([() => jsonResponse(null, status)]);
    assert.equal(state(refused.container, "forbidden").length, 1, `status ${status}`);
    await refused.unmount();
  }
});

test("visão geral: queda na releitura mantém os dados com aviso; recusa tira lista e números", async () => {
  const stale = await overviewPage([() => ok(OVERVIEW), () => jsonResponse(null, 500)]);
  await click(stale.container, "Atualizar");
  assert.equal(state(stale.container, "stale").length, 1);
  assert.match(text(stale.container), /Alpha Campo/);
  await stale.unmount();

  const refused = await overviewPage([() => ok(OVERVIEW), () => jsonResponse(null, 403)]);
  await tick();
  assert.equal(state(refused.container, "forbidden").length, 1);
  assert.doesNotMatch(text(refused.container), /Alpha Campo|Usuários totais/);
  await refused.unmount();
});

const detailPage = (permissions: readonly string[], organization: unknown = ORGANIZATION_A, override?: (url: string) => Response | null) =>
  mount(`/platform/tenants/${ORGANIZATION_A.id}`, permissions, (url) =>
    override?.(url) ?? (url.endsWith("/detail") ? ok(DETAIL_A) : ok(organization)));

test("detalhe: cartões da biblioteca e toda ação visível com a permissão e ausente sem ela", async () => {
  const full = await detailPage(ALL);
  assert.equal(byClass(full.container, "pat-kpi").length, 2);
  assert.match(text(full.container), /1 de 1/);
  assert.match(text(full.container), /3 usuários/);
  for (const label of ["Editar nome", "Suspender", "Criar administrador", "Escolher plano", "Preencher"]) assert.ok(buttons(full.container).includes(label), label);
  await full.unmount();

  const none = await detailPage(["platform:tenants:read"]);
  assert.match(text(none.container), /Plano Regional Teste/);
  for (const label of ["Editar nome", "Suspender", "Criar administrador", "Escolher plano", "Preencher"]) assert.ok(!buttons(none.container).includes(label), label);
  await none.unmount();

  const onlyEdit = await detailPage(["platform:tenants:read", "platform:tenants:update"]);
  assert.ok(buttons(onlyEdit.container).includes("Editar nome"));
  assert.ok(!buttons(onlyEdit.container).includes("Suspender"));
  await onlyEdit.unmount();

  const system = await detailPage(ALL, { ...ORGANIZATION_SYSTEM, id: ORGANIZATION_A.id });
  assert.match(text(system.container), /A organização de sistema não muda por aqui\./);
  assert.ok(!buttons(system.container).includes("Editar nome"));
  await system.unmount();
});

test("detalhe: aviso de cadastro incompleto com uma linha por item, e nada quando não falta nada", async () => {
  const page = await detailPage(ALL);
  const [notice] = byClass(page.container, "platform-organizations__setup-missing");
  assert.ok(notice && hasClass(notice, "pat-banner--warning"));
  const rows = elements(notice, (el) => el.localName === "li");
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.style.justifyContent === "space-between" && buttons(row).length === 1));
  await page.unmount();

  const complete = await detailPage(ALL, { ...ORGANIZATION_A, setup: { complete: true, missing: [] } });
  assert.doesNotMatch(text(complete.container), /Cadastro incompleto/);
  await complete.unmount();
});

test("detalhe: erro com nova tentativa, desatualizado com aviso e recusa da organização tira tudo", async () => {
  let fail = true;
  const failed = await detailPage(ALL, ORGANIZATION_A, (url) => (fail && url.endsWith("/detail") ? jsonResponse(null, 500) : null));
  assert.equal(state(failed.container, "error").length, 1);
  fail = false;
  await click(failed.container, "Tentar de novo");
  assert.match(text(failed.container), /Plano Regional Teste/);
  await failed.unmount();

  let down = false;
  const stale = await detailPage(ALL, ORGANIZATION_A, (url) => (down && url.endsWith("/detail") ? jsonResponse(null, 500) : null));
  down = true;
  await tick();
  assert.equal(state(stale.container, "stale").length, 1);
  assert.match(text(stale.container), /Administrador A/);
  await stale.unmount();

  let refuse = false;
  const refused = await detailPage(ALL, ORGANIZATION_A, (url) => (refuse && !url.endsWith("/detail") ? jsonResponse(null, 403) : null));
  refuse = true;
  await tick();
  assert.equal(state(refused.container, "forbidden").length, 1);
  assert.doesNotMatch(text(refused.container), /Administrador A|Plano Regional Teste|Editar nome/);
  await refused.unmount();
});

test("as duas páginas não têm cor literal nem peça de cartão local", () => {
  for (const file of ["PlatformOverviewPage.tsx", "PlatformTenantDetailPage.tsx"]) {
    const source = readFileSync(new URL(`../src/modules/platform/pages/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b/, file);
    assert.doesNotMatch(source, /function (Card|KpiCard|StatCard|StatusChip)\b/, file);
  }
});
