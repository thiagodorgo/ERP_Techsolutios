import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { AddressInfo } from "node:net";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

// B-LEG-M01-10 — prova de autorização das 6 rotas novas de planilha de custos do pátio.
// 1) A pilha do roteador (router.stack) tem EXATAMENTE as 6 rotas novas, cada uma com o handler
//    `requirePermission(...)` na cadeia (comparado pelo código-fonte da função, mesmo padrão de
//    tests/ass-11b-cliente-so-p12.test.ts). 2) O mapa PRICE_TABLE_PERMISSIONS e o texto das rotas
//    declaram read para GET, create para POST e update para PATCH — sem permissionamento por baixo
//    do pano (a "autoridade final" é o backend).

type Camada = {
  readonly handle: (...args: never[]) => unknown;
  readonly route?: { readonly path: string; readonly methods: Record<string, boolean>; readonly stack: readonly Camada[] };
};

test("B-LEG-M01-10 · rotas de yard-sheets são guardadas por requirePermission", async () => {
  const [{ createPriceTableRouter }, { requirePermission }] = await Promise.all([
    import("../src/modules/price-tables/price-table.routes.js"),
    import("../src/modules/core-saas/middleware/rbac.middleware.js"),
  ]);

  const router = createPriceTableRouter() as unknown as { readonly stack: readonly Camada[] };
  const rotas = router.stack.filter((camada): camada is Camada & { route: NonNullable<Camada["route"]> } => camada.route !== undefined);

  const ESPERADAS = [
    ["GET", "/price-tables/yard-sheets"],
    ["POST", "/price-tables/yard-sheets"],
    ["GET", "/price-tables/yard-sheets/:sheetId"],
    ["GET", "/price-tables/yard-sheets/:sheetId/items"],
    ["POST", "/price-tables/yard-sheets/:sheetId/items"],
    ["PATCH", "/price-tables/yard-sheet-items/:itemId"],
  ] as const;

  const assinaturas = rotas.map((rota) => {
    const metodos = Object.entries(rota.route.methods)
      .filter(([, ligado]) => ligado)
      .map(([metodo]) => metodo.toUpperCase())
      .sort()
      .join(",");
    return `${metodos} ${rota.route.path}`;
  });
  for (const [metodo, caminho] of ESPERADAS) {
    assert.equal(assinaturas.includes(`${metodo} ${caminho}`), true, `rota ausente: ${metodo} ${caminho}`);
  }

  const guardSource = String(requirePermission("price_tables:read"));
  for (const rota of rotas) {
    const caminho = rota.route.path;
    if (!caminho.includes("yard-sheet")) continue;
    const temGuard = rota.route.stack.some((handler) => typeof handler.handle === "function" && String(handler.handle) === guardSource);
    assert.equal(temGuard, true, `rota sem requirePermission: ${caminho}`);
  }
});

test("B-LEG-M01-10 · permissões read/create/update declaradas nos lugares certos", async () => {
  const { PRICE_TABLE_PERMISSIONS } = await import("../src/modules/price-tables/price-table.routes.js");
  assert.deepEqual(PRICE_TABLE_PERMISSIONS, { read: "price_tables:read", create: "price_tables:create", update: "price_tables:update" });

  const source = fs.readFileSync(new URL("../src/modules/price-tables/price-table.routes.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

  const pares: ReadonlyArray<readonly [string, "read" | "create" | "update"]> = [
    ['router.get(\n    "/price-tables/yard-sheets",\n    requirePermission(PRICE_TABLE_PERMISSIONS.read)', "read"],
    ['router.post(\n    "/price-tables/yard-sheets",\n    requirePermission(PRICE_TABLE_PERMISSIONS.create)', "create"],
    ['router.get(\n    "/price-tables/yard-sheets/:sheetId",\n    requirePermission(PRICE_TABLE_PERMISSIONS.read)', "read"],
    ['router.get(\n    "/price-tables/yard-sheets/:sheetId/items",\n    requirePermission(PRICE_TABLE_PERMISSIONS.read)', "read"],
    ['router.post(\n    "/price-tables/yard-sheets/:sheetId/items",\n    requirePermission(PRICE_TABLE_PERMISSIONS.create)', "create"],
    ['router.patch(\n    "/price-tables/yard-sheet-items/:itemId",\n    requirePermission(PRICE_TABLE_PERMISSIONS.update)', "update"],
  ];
  for (const [trecho] of pares) {
    assert.equal(source.includes(trecho), true, `declaração de rota não encontrada:\n${trecho}`);
  }
});

test("B-LEG-M01-10 · GET /price-tables/yard-sheets responde 200 e não é capturada por :priceTableId", async () => {
  const { createApp } = await import("../src/app.js");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/price-tables/yard-sheets`, {
      method: "GET",
      headers: { "content-type": "application/json", "x-tenant-id": "ten-leg-m01-10", "x-user-id": "usr-leg-m01-10", "x-role": "tenant_admin" },
    });
    const body = (await response.json()) as { items?: unknown; pagination?: unknown; error?: { reason?: string } };
    assert.equal(response.status, 200, `GET yard-sheets deve responder 200, veio ${response.status}: ${JSON.stringify(body)}`);
    assert.equal(body.error, undefined, "não deve vir envelope de erro");
    assert.ok(Array.isArray(body.items), "resposta traz lista de planilhas");
    assert.ok(body.pagination && typeof body.pagination === "object", "resposta traz paginação");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
