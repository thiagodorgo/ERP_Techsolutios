import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { SCREEN_ACCESS_CATALOG, screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

// B-GRV-TESTES-921 — o GET /professional-statements/:groupId exige a tela do DETALHE (`screen:fleet.statementDetail`), a
// mesma que o registro de telas (`screen-access.registry.ts`) mapeia para esse GET e que o PATCH/DELETE já exigem. O plano
// B-FROTA-SEG: "Predicado vivo = módulo exigido AND domínio:read AND screen correspondente, igual no menu, rota e servidor".
// Antes, o GET aceitava a tela da LISTA (`requireAnyPermission([statement, statementDetail])`): quem só tinha a lista lia o
// detalhe — a divergência registro × rota que o porteiro do #921 escalou.

const LIST_SCREEN = "screen:fleet.statement" as Permission;
const DETAIL_SCREEN = "screen:fleet.statementDetail" as Permission;
const DETAIL_GET = "GET /api/v1/professional-statements/:groupId";

test("[B-GRV-TESTES-921] o registro de telas põe o GET do lançamento na tela do detalhe, e a rota exige exatamente essa tela", async () => {
  const owners = SCREEN_ACCESS_CATALOG.filter((screen) => screen.relatedEndpoints.includes(DETAIL_GET)).map((screen) => screen.id);
  assert.deepEqual(screensForOperation("GET", `/api/v1/professional-statements/${randomUUID()}`).map((screen) => screen.permission), [DETAIL_SCREEN]);
  assert.deepEqual(owners, ["fleet.statementDetail"], "o GET do lançamento pertence só à tela do detalhe");

  const routes = await readFile(new URL("../src/modules/professional-statements/professional-statement.routes.ts", import.meta.url), "utf8").then((text) => text.replaceAll("\r\n", "\n"));
  const getAt = routes.indexOf('router.get(\n    "/professional-statements/:groupId"');
  assert.notEqual(getAt, -1, "rota GET /professional-statements/:groupId ausente");
  const getBlock = routes.slice(getAt, routes.indexOf("handleAsyncRoute", getAt));
  assert.match(getBlock, /requirePermission\(STATEMENT_DETAIL_SCREEN_PERMISSION\)/);
  assert.doesNotMatch(getBlock, /STATEMENT_SCREEN_PERMISSION\b/, "a tela da lista não abre o detalhe");
  assert.doesNotMatch(getBlock, /requireAnyPermission/);
});

test("[B-GRV-TESTES-921] servidor: só a tela da lista → 403 no detalhe; a tela do detalhe → passa do portão", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  // `finance` tem `professional_statements:read` e, pela tabela aprovada da Frota, as duas telas do extrato. Este caso
  // parte sem nenhuma e simula só neste processo uma tela de cada vez; no fim as duas voltam.
  const finance = ROLE_PERMISSIONS.finance as Permission[];
  assert.ok(finance.includes("professional_statements:read" as Permission));
  const original = [...finance];
  for (const key of [LIST_SCREEN, DETAIL_SCREEN]) {
    const at = finance.indexOf(key);
    if (at !== -1) finance.splice(at, 1);
  }
  assert.equal(finance.includes(LIST_SCREEN) || finance.includes(DETAIL_SCREEN), false, "o caso parte sem as telas do extrato");

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Extrato detalhe", modules: ["finance"] });
  const user = core.createUser({ tenantId: tenant.id, name: "Financeiro", email: "extrato-detalhe@example.invalid", roles: ["finance"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const headers = { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "finance" };
  const groupId = randomUUID();

  try {
    const base = await listeningAddress(server);

    finance.push(LIST_SCREEN);
    const onlyList = await fetch(`${base}/api/v1/professional-statements/${groupId}`, { headers });
    assert.equal(onlyList.status, 403, "só a tela da lista não abre o detalhe");
    assert.equal(((await onlyList.json()) as { error: { reason: string } }).error.reason, "permission_required");
    const listStillOpen = await fetch(`${base}/api/v1/professional-statements`, { headers });
    assert.notEqual(listStillOpen.status, 403, "a tela da lista segue abrindo a lista");

    finance.splice(finance.indexOf(LIST_SCREEN), 1);
    finance.push(DETAIL_SCREEN);
    const detail = await fetch(`${base}/api/v1/professional-statements/${groupId}`, { headers });
    assert.equal(detail.status, 404, "com a tela do detalhe o portão abre (o grupo inexistente dá 404)");
  } finally {
    finance.splice(0, finance.length, ...original);
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

async function listeningAddress(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}
