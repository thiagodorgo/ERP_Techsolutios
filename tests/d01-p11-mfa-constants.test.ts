import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS,
  LOGIN_LOCKOUT_MINUTES,
} from "../src/modules/auth/anonymous-login.constants.js";

test("P-736-CONSTANTES-MFA: serviço e persistência usam a fonte única de bloqueio", () => {
  assert.equal(LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS, 5);
  assert.equal(LOGIN_LOCKOUT_MINUTES, 15);
  const service = readFileSync(new URL("../src/modules/auth/services/account-security.service.ts", import.meta.url), "utf8");
  const repository = readFileSync(new URL("../src/modules/auth/repositories/account-security.repository.ts", import.meta.url), "utf8");
  assert.ok(/failedAttempts\s*>=\s*LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS\b/.test(service), "o serviço usa o limite canônico");
  assert.equal(/\bMFA_(?:LOCK_MS|MAX_FAILED_ATTEMPTS)\b/.test(service), false, "sem parâmetros paralelos ou exportação morta");
  assert.ok(/failed_attempts\s*\+\s*1\s*>=\s*\$\{LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS\}/.test(repository), "a persistência usa o limite canônico");
  assert.ok(/make_interval\(mins\s*=>\s*\$\{LOGIN_LOCKOUT_MINUTES\}\)/.test(repository), "a persistência usa a duração canônica");
});
