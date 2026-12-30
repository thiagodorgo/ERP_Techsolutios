import assert from "node:assert/strict";
import test, { after } from "node:test";

import { assertSemErroNoConsole, calls, montar, servidor } from "./helpers/pagina-viva";

const { ClientesPage } = await import("../src/modules/registry/customers/pages/ClientesPage");
after(assertSemErroNoConsole);

// A tela mostra o esqueleto enquanto o servidor não responde: o vazio só vale depois da resposta.
async function openClientes(permissions: readonly string[]) {
  servidor((call) => call.path === "/customers" ? { body: { data: [], items: [], pagination: { limit: 20, offset: 0, total: 0 } } } : null);
  const view = await montar({ page: ClientesPage, route: "/cadastros/clientes", permissions });
  const shown = view.text();
  await view.unmount();
  assert.ok(calls.some((call) => call.path === "/customers"), "a lista vem do servidor");
  return shown;
}

test("clientes page renderiza cabecalho, acao de criar e estado vazio (D-007)", async () => {
  const shown = await openClientes(["customers:read", "customers:create", "customers:update"]);

  assert.match(shown, /Clientes/);
  assert.match(shown, /Novo cliente/);
  assert.match(shown, /Nenhum cliente cadastrado/);
  // D-007: sem linhas do servidor, a tela não fabrica nenhuma.
  assert.doesNotMatch(shown, /Transportes Aurora|cus-1/);
});

test("clientes page esconde 'Novo cliente' sem permissao de criacao", async () => {
  const shown = await openClientes(["customers:read"]);

  assert.match(shown, /Clientes/);
  assert.match(shown, /Nenhum cliente cadastrado/);
  assert.doesNotMatch(shown, /Novo cliente/);
});
