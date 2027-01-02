// D-DONO-0101-VIATURAS-E-COMPRAS-NO-PERFIL e D-DONO-0101-FROTA-TABELA-APROVADA — o Estoque pede compra e escolhe fornecedor
// e pátio, sem abrir as telas dos dois cadastros; o Operador do escritório não tem Pedidos de compra. App inteiro em memória.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";
process.env.LOG_LEVEL = "silent";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const ID = "10000000-0000-4000-8000-000000000001";
type MenuNode = { readonly path: string; readonly children?: readonly MenuNode[] };
const pathsOf = (items: readonly MenuNode[]): string[] => items.flatMap((item) => [item.path, ...pathsOf(item.children ?? [])]);

test("Estoque escolhe fornecedor e pátio sem abrir os cadastros; Operador do escritório fica sem Pedidos de compra", async (t) => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { signAccessToken }, { CANONICAL_MODULE_KEYS }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/platform/platform-modules.service.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = await core.createTenant({ name: "Organização fictícia", modules: [...CANONICAL_MODULE_KEYS] as never });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const person = async (role: string) => {
    const email = `${randomUUID()}@example.invalid`;
    const user = await core.createUser({ tenantId: tenant.id, name: "Pessoa fictícia", email, roles: [role] as never });
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: [role] as never });
    const call = async (method: string, path: string) => {
      const response = await fetch(base + path, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }),
      });
      return { status: response.status, data: ((await response.json().catch(() => ({}))) as { data?: unknown }).data };
    };
    return { call, menu: pathsOf((await call("GET", "/navigation/menu")).data as MenuNode[]) };
  };

  const admin = await person("tenant_admin");

  const stock = await person("inventory");
  assert.ok(stock.menu.includes("/fleet/purchase-orders") && stock.menu.includes("/fleet/purchase-quotes"), "o Estoque pede compra");
  assert.equal(stock.menu.includes("/patios/patios"), false, "menu do Estoque sem Pátios");
  assert.equal(admin.menu.includes("/patios/patios"), true, "controle: o administrador tem Pátios");
  // As rotas web /cadastros/fornecedores e /patios/patios exigem estas duas leituras; a barra do Estoque é do san3-04a-menu-front-x-catalogo.
  for (const key of ["suppliers:read", "yard:read"]) assert.equal((ROLE_PERMISSIONS.inventory as readonly string[]).includes(key), false, key);
  for (const path of ["/yards", "/suppliers", "/purchase-orders", "/purchase-quotes"]) assert.equal((await stock.call("GET", path)).status, 200, `Estoque ${path}`);
  for (const [method, path] of [
    ["GET", `/yards/${ID}`], ["GET", `/yards/${ID}/occupancy`], ["GET", `/yards/${ID}/areas`], ["POST", "/yards"], ["PATCH", `/yards/${ID}`],
    ["GET", `/suppliers/${ID}`], ["POST", "/suppliers"], ["PATCH", `/suppliers/${ID}`],
  ] as const) assert.equal((await stock.call(method, path)).status, 403, `Estoque ${method} ${path}`);

  const office = await person("operator");
  assert.equal(office.menu.some((path) => path.startsWith("/fleet/purchase-")), false, "menu sem Pedidos nem Cotações");
  for (const [method, path] of [["GET", "/purchase-orders"], ["POST", "/purchase-orders"], ["GET", `/purchase-orders/${ID}`], ["GET", "/purchase-quotes"]] as const) {
    assert.equal((await office.call(method, path)).status, 403, `Escritório ${method} ${path}`);
  }

  // Controle: quem não pede compra, não lança conta a pagar nem lê Pátios continua sem a lista.
  for (const role of ["support"]) assert.equal((await (await person(role)).call("GET", "/yards")).status, 403, role);
});

test("listas de escolha: quem chega por compras recebe s� identificador, nome e situa��o", async () => {
  const [{ SupplierController }, { YardController }] = await Promise.all([
    import("../src/modules/suppliers/supplier.controller.js"), import("../src/modules/yard/yard.controller.js"),
  ]);
  const now = new Date("2027-01-01T12:00:00.000Z");
  const row = {
    id: ID, name: "Cadastro fict�cio", document: "00000000000191", email: "contato@example.invalid", phone: "11900000000", category: "Pe�as",
    isWorkshop: false, workshopSpecialties: [], status: "active", isActive: true, active: true, address: "Rua fict�cia", timezone: "America/Sao_Paulo", createdAt: now,
  };
  const service = async () => ({ list: async () => ({ items: [row], limit: 50, offset: 0, total: 1 }) }) as never;
  const keysFor = async (controller: { list(request: never): Promise<{ body: unknown }> }, permissions: readonly string[]) => {
    const { body } = await controller.list({ query: {}, tenantContext: { tenantId: ID, userId: ID, roles: ["inventory"], permissions } } as never);
    return Object.keys((body as { items: object[] }).items[0]!).sort();
  };
  const buyer = ["purchase_orders:create", "purchase_quotes:create"];
  assert.deepEqual(await keysFor(new SupplierController(service), buyer), ["id", "isActive", "name"]);
  assert.deepEqual(await keysFor(new YardController(service), buyer), ["active", "id", "name"]);
  // Controle: quem l� o cadastro segue recebendo a linha inteira.
  assert.ok((await keysFor(new SupplierController(service), [...buyer, "suppliers:read"])).includes("email"));
  assert.ok((await keysFor(new YardController(service), [...buyer, "yard:read"])).includes("address"));
});
