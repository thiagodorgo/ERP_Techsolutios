import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-CADASTROS-COMPLETOS (correção) — a tela de Guincheiros com os efeitos rodando: "Novo guincheiro" só para quem o
// servidor deixa criar (GET /me); Editar relê do servidor e resposta atrasada é descartada; falha ao carregar
// fornecedores aparece na tela; as chaves de erro são as que o servidor manda. DOM instalado ANTES do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();

const driver = (fullName: string) => ({
  id: "td-1", fullName, userId: null, supplierId: "sup-1", yardId: "yard-1", isActive: true, createdAt: "2026-12-24T00:00:00.000Z",
});
const lista = (items: unknown[]) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Cenario = { wholeCompany: boolean; suppliersFail?: boolean; detail?: () => Promise<Response> | Response };

async function montar(cenario: Cenario) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.startsWith("/api/v1/me")) return json({ data: { accessScope: { organizationWide: cenario.wholeCompany } } });
    if (url === "/api/v1/tow-drivers/td-1") return cenario.detail ? cenario.detail() : json(driver("Ana Guincheira"));
    if (url.startsWith("/api/v1/tow-drivers")) return json(lista([driver("Ana Guincheira")]));
    if (url.startsWith("/api/v1/suppliers")) return cenario.suppliersFail ? json({ error: { message: "falhou" } }, 500) : json(lista([]));
    if (url.startsWith("/api/v1/yards")) return json(lista([]));
    return json({ error: { message: "rota não prevista" } }, 404);
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { GuincheirosPage } = await import("../src/modules/fleet/guincheiros/pages/GuincheirosPage");

  const permissions = ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"];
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
      <MemoryRouter initialEntries={["/cadastros/guincheiros"]}>
        <AuthProvider><TenantProvider><PermissionProvider><GuincheirosPage /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const botao = (texto: string) => elements(container, (el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const clicar = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const abrirDetalhe = async () => {
    const clicaveis = elements(container, (el) => el.textContent.includes("Ana Guincheira") && typeof propsOf(el).onClick === "function");
    await clicar(clicaveis[clicaveis.length - 1]!);
  };
  const html = () => serialize(container);
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  const leituras = () => calls.filter((call) => call === "GET /api/v1/tow-drivers/td-1").length;
  const campos = () => elements(container, (el) => el.localName === "input").map((el) => el.value);
  return { botao, clicar, abrirDetalhe, html, fechar, esperar, leituras, campos, act };
}

test("'Novo guincheiro' e 'Editar' aparecem só para quem vê a empresa inteira (GET /me)", async () => {
  const restrito = await montar({ wholeCompany: false });
  await restrito.abrirDetalhe();
  assert.equal(restrito.botao("Novo guincheiro"), undefined);
  assert.equal(restrito.botao("Editar"), undefined);
  await restrito.fechar();

  const amplo = await montar({ wholeCompany: true });
  assert.ok(amplo.botao("Novo guincheiro"), "quem vê a empresa inteira pode criar");
  await amplo.abrirDetalhe();
  assert.ok(amplo.botao("Editar"));
  await amplo.fechar();
});

test("Editar relê do servidor e descarta a resposta atrasada", async () => {
  const pendentes: Array<(resposta: Response) => void> = [];
  let segurar = false;
  const tela = await montar({
    wholeCompany: true,
    detail: () => (segurar ? new Promise<Response>((resolve) => pendentes.push(resolve)) : json(driver("Ana Guincheira"))),
  });
  await tela.abrirDetalhe();
  assert.equal(tela.leituras(), 1);

  segurar = true;
  const editar = tela.botao("Editar")!;
  await tela.clicar(editar);
  await tela.clicar(editar);
  assert.equal(tela.leituras(), 3, "cada Editar relê do servidor");

  await tela.act(async () => { pendentes[1]!(json(driver("Nome novo"))); });
  await tela.esperar();
  assert.ok(tela.campos().includes("Nome novo"));
  await tela.act(async () => { pendentes[0]!(json(driver("Nome velho"))); });
  await tela.esperar();
  assert.ok(tela.campos().includes("Nome novo"), "a resposta atrasada não sobrescreve a mais nova");
  assert.ok(!tela.campos().includes("Nome velho"));
  await tela.fechar();
});

test("falha ao carregar fornecedores aparece na tela", async () => {
  const tela = await montar({ wholeCompany: true, suppliersFail: true });
  assert.match(tela.html(), /data-state="error"[\s\S]*Não foi possível carregar fornecedores ou pátios/);
  assert.match(tela.html(), /Os nomes podem aparecer em branco/);
  assert.match(tela.html(), /Ana Guincheira/);
  assert.doesNotMatch(tela.html(), /Nenhum guincheiro cadastrado/);
  await tela.fechar();
});

test("as mensagens de erro usam os motivos que o servidor manda", async () => {
  const { describeGuincheiroError } = await import("../src/modules/fleet/guincheiros/guincheiros.adapter");
  const { ApiError } = await import("../src/services/api/client");
  const erro = (reason: string) => Object.assign(Object.create(ApiError.prototype) as object, { reason, message: "mensagem crua" });
  for (const reason of ["missing_required_fields", "yard_not_found", "user_already_linked"]) {
    const texto = describeGuincheiroError(erro(reason), "genérica");
    assert.notEqual(texto, "mensagem crua", reason);
    assert.notEqual(texto, "genérica", reason);
  }
});
