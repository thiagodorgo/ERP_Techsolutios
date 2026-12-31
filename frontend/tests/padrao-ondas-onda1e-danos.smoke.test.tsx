import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 1E — Danos no padrão: cabeçalho da biblioteca, cartões que filtram, linha sem botão que abre o
// detalhe por clique e teclado, e os estados. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();
const { act } = await import("react");

function confere(value: unknown, message = "a condição do teste vale"): asserts value {
  assert.ok(value, message);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";

const DANOS = (["registrado", "em_tratativa", "resolvido"] as const).map((status, i) => ({
  id: `dano-${i}`, vehicleId: "veh-1", workOrderId: null, responsibleOperatorProfileId: null, disposition: "none", discountStatus: "no_driver",
  discountProposedAmount: null, discountProposedInstallments: null, discountProposedFirstDueDate: null, discountDecidedBy: null, discountDecidedAt: null,
  discountDecisionReason: null, data: AT, gravidade: ["leve", "moderada", "grave"][i], descricao: "Risco na porta", status, tipo: null, origem: null,
  objeto: null, identificacaoObjeto: null, analiseInterna: null, custoEstimado: 1250.5, custoReal: null, statementDebit: null, isActive: true,
  attachments: [], createdAt: AT, updatedAt: AT,
}));

async function montar(cenario: { permissions?: readonly string[]; mode?: "ok" | "fail" | "denied"; items?: readonly object[] } = {}) {
  const server = { mode: cenario.mode ?? ("ok" as "ok" | "fail" | "denied") };
  const items = cenario.items ?? DANOS;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const vazio = { items: [], pagination: { limit: 100, offset: 0, total: 0 } };
    if (/\/api\/v1\/damages(\?|$)/.test(url)) {
      if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
      if (server.mode === "denied") return json({ error: { message: "sem acesso" } }, 403);
      return json({ data: { items, pagination: { limit: 100, offset: 0, total: items.length } } });
    }
    const um = /\/api\/v1\/damages\/([^/?]+)$/.exec(url);
    if (um) return json({ data: DANOS.find((item) => item.id === um[1]) });
    return json(vazio);
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { DanosPage } = await import("../src/modules/fleet/damages/pages/DanosPage");

  const permissions = [...(cenario.permissions ?? ["damages:read", "damages:create", "damages:update"])];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
  }));

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/fleet/damages"]}>
        <AuthProvider><TenantProvider><PermissionProvider><DanosPage /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const clicar = async (el: MiniDomElement | undefined) => {
    confere(el, "o alvo do clique existe");
    await act(async () => { el.click(); });
    await esperar();
  };
  const tecla = async (el: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(el).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { byClass, rows, row, card, state, clicar, tecla, fechar };
}

test("danos: cabeçalho da biblioteca e linha sem botão que abre um detalhe por clique e teclado", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  assert.equal(tela.rows().length, 3);
  confere(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0));
  confere(!tela.byClass("pat-ab-detail-row")[0]);
  await tela.clicar(tela.row("dano-0"));
  confere(tela.byClass("pat-ab-detail-row")[0]!.textContent.includes("Em garagem"));
  await tela.clicar(tela.row("dano-0"));
  confere(!tela.byClass("pat-ab-detail-row")[0]);
  await tela.tecla(tela.row("dano-0"), "Enter");
  confere(tela.byClass("pat-ab-detail-row")[0]);
  await tela.tecla(tela.row("dano-0"), "Escape");
  confere(!tela.byClass("pat-ab-detail-row")[0]);
  await tela.tecla(tela.row("dano-0"), " ");
  await tela.clicar(tela.row("dano-1"));
  assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
  await tela.fechar();
});

test("G4: detalhes e fotos só oferece envio a quem pode editar o dano", async () => {
  for (const canUpdate of [false, true]) {
    const permissions = ["screen:fleet.damages", "damages:read", "damages:create"];
    if (canUpdate) permissions.push("damages:update");
    const tela = await montar({ permissions });
    try {
      await tela.clicar(tela.row("dano-0"));
      const buttons = elements(tela.byClass("pat-ab-detail-row")[0]!, (el) => el.localName === "button");
      await tela.clicar(buttons.find((button) => button.textContent.includes("Detalhes e fotos")));
      assert.ok(elements(doc.body, (el) => el.getAttribute("role") === "dialog").length);
      assert.equal(
        elements(doc.body, (el) => el.getAttribute("aria-label") === "Enviar foto do dano").length,
        canUpdate ? 1 : 0,
        "o envio exige damages:update mesmo para quem pode registrar danos",
      );
    } finally {
      await tela.fechar();
    }
  }
});

test("danos: cartão filtra a lista, fica marcado e o filtro sai com um clique", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("pat-kpi").length, 4, "a tela respeita o teto de quatro indicadores");
  await tela.clicar(tela.card("Resolvidos"));
  assert.equal(tela.rows().length, 1);
  assert.equal(tela.card("Resolvidos").getAttribute("aria-pressed"), "true");
  assert.equal(tela.card("Total de danos").getAttribute("aria-pressed"), "false");
  const chip = tela.byClass("pat-filtro-chip")[0]!;
  await tela.clicar(elements(chip, (el) => el.localName === "button")[0]);
  assert.equal(tela.rows().length, 3);
  await tela.fechar();
});

test("danos: o gráfico de gravidade filtra os dados carregados e o chip remove o filtro", async () => {
  const tela = await montar();
  try {
    const chart = tela.byClass("pat-damages-summary")[0];
    assert.ok(chart, "gráfico entre os indicadores e a lista");
    const bar = elements(chart, (el) => el.localName === "button" && el.getAttribute("data-alvo") === "moderada")[0];
    assert.ok(bar);
    await tela.clicar(bar);
    assert.equal(tela.rows().length, 1);
    assert.equal(bar.getAttribute("aria-pressed"), "true");
    const chip = tela.byClass("pat-filtro-chip")[0];
    assert.ok(chip?.textContent.includes("Gravidade"));
    await tela.clicar(elements(chip, (el) => el.localName === "button")[0]);
    assert.equal(tela.rows().length, 3);
  } finally {
    await tela.fechar();
  }
});

test("danos: vazio, erro e sem permissão em painel de estado", async () => {
  const vazio = await montar({ items: [] });
  assert.equal(vazio.state("empty"), 1);
  await vazio.fechar();

  const erro = await montar({ mode: "fail" });
  assert.equal(erro.state("error"), 1);
  assert.equal(erro.state("empty"), 0);
  await erro.fechar();

  const negado = await montar({ mode: "denied" });
  assert.equal(negado.state("forbidden"), 1);
  assert.equal(negado.rows().length, 0);
  await negado.fechar();
});
