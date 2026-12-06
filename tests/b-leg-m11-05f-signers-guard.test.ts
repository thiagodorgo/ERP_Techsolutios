import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("T-G1 os três assinadores passam pela política do segundo fator", async () => {
  const routes = await readFile(new URL("../src/modules/auth/routes/auth.routes.ts", import.meta.url), "utf8");
  const sessions = await readFile(new URL("../src/modules/auth/services/auth-session.service.ts", import.meta.url), "utf8");

  assert.match(routes, /resolveLoginSecondFactor[\s\S]+createSession\(/);
  assert.match(routes, /findMembershipForIdentity[\s\S]+resolveLoginSecondFactor[\s\S]+createSession\(/);
  assert.match(sessions, /resolveSecondFactorRequirement[\s\S]+signAccessToken\(/);
  assert.equal((routes.match(/router\.post\("\/mfa\/(?:verify|challenge\/enroll|challenge\/confirm)"/g) ?? []).length, 3);
});

test("T-G1 challengeToken só é lido nas três rotas públicas do desafio", async () => {
  const routes = await readFile(new URL("../src/modules/auth/routes/auth.routes.ts", import.meta.url), "utf8");
  assert.equal((routes.match(/body\.challengeToken/g) ?? []).length, 3);
});

test("T-A1 auditoria do desafio usa allowlist e nunca recebe passe ou código", async () => {
  const repository = await readFile(
    new URL("../src/modules/auth/repositories/account-security.repository.ts", import.meta.url),
    "utf8",
  );
  const challengeAudit = repository.match(
    /action: "auth\.login\.second_factor_required"[\s\S]*?metadata: \{([^}]*)\}/,
  );
  assert.ok(challengeAudit, "evento de auditoria do desafio ausente");
  assert.match(challengeAudit[1] ?? "", /purpose/);
  assert.match(challengeAudit[1] ?? "", /origin/);
  assert.doesNotMatch(challengeAudit[1] ?? "", /token|code|secret|recovery/i);
});
