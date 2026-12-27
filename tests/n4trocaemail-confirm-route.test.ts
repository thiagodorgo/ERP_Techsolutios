import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.DATABASE_URL ??= "postgresql://x:x@localhost:5432/x";

test("confirmação pública recebe token no corpo e devolve resultado sem revelar o token", async () => {
  const [{ default: express }, { createAuthRouter }] = await Promise.all([import("express"), import("../src/modules/auth/routes/auth.routes.js")]);
  const seen: string[] = [];
  const app = express();
  app.use(express.json());
  app.use(createAuthRouter({ getEmailChangeService: async () => ({ confirm: async (token: string) => { seen.push(token); return token === "valid"; } }) } as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const send = (token: string) => fetch(`${base}/email-change/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    const ok = await send("valid");
    assert.equal(ok.status, 200);
    assert.doesNotMatch(await ok.text(), /valid/);
    const invalid = await send("invalid");
    assert.equal(invalid.status, 400);
    assert.deepEqual(seen, ["valid", "invalid"]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
