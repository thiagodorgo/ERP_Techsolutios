import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.DATABASE_URL ??= "postgresql://x:x@localhost:5432/x";

test("troca administrada exige permissão e recusa pedido próprio", async () => {
  const [{ default: express }, { createUsersRouter }, { resolvePermissionsForRoles }] = await Promise.all([
    import("express"), import("../src/modules/core-saas/routes/users.routes.js"), import("../src/modules/core-saas/permissions/catalog.js"),
  ]);
  const requests: unknown[] = [];
  const service = { getUserForTenant: async (id: string) => ({ id }) };
  const changes = { request: async (input: unknown) => { requests.push(input); return { delivery: "not_sent" }; }, cancel: async () => {} };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.header("x-role") === "operator" ? "operator" : "tenant_admin";
    req.tenantContext = { tenantId: "tenant", userId: "admin", roles: [role], permissions: resolvePermissionsForRoles([role]) };
    next();
  });
  app.use(createUsersRouter(service as never, (async () => changes) as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (id: string, role = "tenant_admin") => fetch(`${base}/${id}/email-change`, { method: "POST", headers: { "content-type": "application/json", "x-role": role }, body: JSON.stringify({ email: "new@example.test" }) });
  try {
    assert.equal((await send("target", "operator")).status, 403);
    assert.equal((await send("admin")).status, 403);
    const response = await send("target");
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { data: { delivery: "not_sent" } });
    assert.equal(requests.length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
