import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "../../../../../tests/helpers/mini-dom";

// B-CADASTROS-COMPLETOS (F6, T-10) — o campo "Pátio de base" na lista de Viaturas e no modal que a Nova OS também
// abre: obrigatório em viatura nova, falha dos pátios com "Tentar de novo", viatura antiga marcada e editável.
// DOM instalado ANTES do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();

const yards = [{ id: "yard-1", name: "Pátio Central", address: "Endereço sintético", active: true, createdAt: "2026-12-24T00:00:00.000Z" }];
const antiga = { id: "veh-1", plate: "ANT0001", model: "Guincho antigo", status: "active", isActive: true, baseYardId: null, createdAt: "2026-12-24T00:00:00.000Z" };
const comBase = { ...antiga, id: "veh-2", plate: "BAS0002", model: "Guincho com base", baseYardId: "yard-1" };
const lista = (items: unknown[]) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Cenario = { yardsFail?: boolean; semAntiga?: boolean };

async function montar(qual: "pagina" | "modal", cenario: Cenario = {}) {
  const escritas: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      escritas.push({ method, url, body: JSON.parse(String(init?.body ?? "{}")) });
      return json({ data: comBase }, method === "POST" ? 201 : 200);
    }
    if (url.startsWith("/api/v1/vehicles")) return json(lista(cenario.semAntiga ? [comBase] : [antiga, comBase]));
    if (url.startsWith("/api/v1/yards")) return cenario.yardsFail ? json({ error: { message: "falhou" } }, 500) : json(lista(yards));
    return json({ error: { message: "rota não prevista" } }, 404);
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../../../../mocks/auth/context");
  const { setStoredSessionPermissions } = await import("../../../../../tests/helpers/session-permissions");
  const { AuthProvider } = await import("../../../../providers/AuthProvider");
  const { TenantProvider } = await import("../../../../providers/TenantProvider");
  const { PermissionProvider } = await import("../../../../providers/PermissionProvider");
  const { ViaturasPage } = await import("../pages/ViaturasPage");
  const { VehicleFormModal } = await import("../components/VehicleFormModal");

  const permissions = ["vehicles:read", "vehicles:create", "vehicles:update", "yard:read"];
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
      <MemoryRouter initialEntries={["/cadastros/viaturas"]}>
        <AuthProvider><TenantProvider><PermissionProvider>
          {qual === "pagina" ? (
            <ViaturasPage />
          ) : (
            // É assim que a Nova OS abre o modal: viatura nova.
            <VehicleFormModal vehicle={null} context={{ tenantId: "ten-industrial-01" }} onClose={() => {}} onSaved={() => {}} />
          )}
        </PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const botao = (texto: string) => elements(container, (el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const campo = (id: string) => elements(container, (el) => el.getAttribute("id") === id)[0];
  const mudar = async (alvo: MiniDomElement, value: string) => {
    await act(async () => { (propsOf(alvo).onChange as (e: unknown) => void)({ target: { value } }); });
  };
  const enviar = async () => {
    const form = elements(container, (el) => el.localName === "form")[0]!;
    await act(async () => { (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }); });
    await esperar();
  };
  const clicar = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const html = () => serialize(container);
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { botao, campo, mudar, enviar, clicar, html, fechar, escritas };
}

test("viatura nova sem pátio de base não salva; com pátio, envia o pátio (modal da Nova OS)", async () => {
  const tela = await montar("modal");
  assert.match(tela.html(), /Pátio de base \*/);
  await tela.mudar(tela.campo("vehicle-field-plate")!, "NOV0001");
  await tela.mudar(tela.campo("vehicle-field-model")!, "Guincho");
  await tela.enviar();
  assert.equal(tela.escritas.length, 0);
  assert.match(tela.html(), /Escolha o pátio de base\./);
  await tela.mudar(tela.campo("vehicle-field-base-yard")!, "yard-1");
  await tela.enviar();
  assert.equal(tela.escritas.length, 1);
  assert.equal(tela.escritas[0]!.body.baseYardId, "yard-1");
  await tela.fechar();
});

test("na página, 'Nova viatura' abre o campo obrigatório", async () => {
  const tela = await montar("pagina");
  await tela.clicar(tela.botao("Nova viatura")!);
  await tela.mudar(tela.campo("vehicle-field-plate")!, "NOV0002");
  await tela.mudar(tela.campo("vehicle-field-model")!, "Guincho");
  await tela.enviar();
  assert.equal(tela.escritas.length, 0);
  assert.match(tela.html(), /Escolha o pátio de base\./);
  await tela.fechar();
});

test("falha dos pátios mostra 'Tentar de novo' e não salva", async () => {
  const tela = await montar("modal", { yardsFail: true });
  assert.ok(tela.botao("Tentar de novo"));
  await tela.mudar(tela.campo("vehicle-field-plate")!, "NOV0003");
  await tela.mudar(tela.campo("vehicle-field-model")!, "Guincho");
  await tela.enviar();
  assert.equal(tela.escritas.length, 0);
  await tela.fechar();
});

test("lista mostra o pátio, marca e filtra a viatura sem base; a antiga salva sem escolher e manda só o que mudou", async () => {
  const tela = await montar("pagina");
  assert.match(tela.html(), /Pátio de base/);
  assert.match(tela.html(), /Pátio Central/);
  assert.match(tela.html(), /Falta completar \(1\)/);
  await tela.clicar(tela.botao("Falta completar (1)")!);
  assert.match(tela.html(), /ANT0001/);
  assert.doesNotMatch(tela.html(), /BAS0002/);

  await tela.clicar(tela.botao("Editar")!);
  assert.match(tela.html(), /Falta completar/);
  await tela.mudar(tela.campo("vehicle-field-model")!, "Guincho revisado");
  await tela.enviar();
  assert.deepEqual(tela.escritas.map((escrita) => [escrita.method, escrita.body]), [["PATCH", { model: "Guincho revisado" }]]);
  await tela.fechar();
});

test("sem viatura antiga, não há selo nem filtro 'Falta completar'", async () => {
  const tela = await montar("pagina", { semAntiga: true });
  assert.match(tela.html(), /BAS0002/);
  assert.doesNotMatch(tela.html(), /Falta completar/);
  await tela.fechar();
});
