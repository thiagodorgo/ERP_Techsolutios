import assert from "node:assert/strict";
import { test } from "node:test";

import { hashPassword, verifyPassword } from "../src/modules/auth/services/password.service.js";
import { sameCredentialEmail, siblingAcceptsPassword } from "../src/modules/auth/services/password-family.js";

test("a mesma senha confere com hashes de sais distintos", async () => {
  const password = "Senha-de-teste-123";
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first.password_hash, second.password_hash);

  const checked = new Map<string, boolean>();
  assert.equal(await siblingAcceptsPassword(verifyPassword, password, first.password_hash, checked), true);
  assert.equal(await siblingAcceptsPassword(verifyPassword, password, second.password_hash, checked), true);
  assert.equal(await siblingAcceptsPassword(verifyPassword, "outra senha", second.password_hash, new Map()), false);
});

test("a prova ignora credencial ausente e memoriza resultados positivos e negativos por hash", async () => {
  const verified: string[] = [];
  const verify = async (password: string, hash: string) => {
    assert.equal(password, "senha atual");
    verified.push(hash);
    return hash === "correspondente";
  };
  const checked = new Map<string, boolean>();

  assert.equal(await siblingAcceptsPassword(verify, "senha atual", null, checked), false);
  for (let call = 0; call < 2; call++) {
    assert.equal(await siblingAcceptsPassword(verify, "senha atual", "correspondente", checked), true);
    assert.equal(await siblingAcceptsPassword(verify, "senha atual", "divergente", checked), false);
  }
  assert.deepEqual(verified, ["correspondente", "divergente"]);
});

test("a caixa só é a mesma quando os dois endereços normalizados são iguais e não vazios", () => {
  assert.equal(sameCredentialEmail("  Pessoa@EXAMPLE.test ", "pessoa@example.test"), true);
  assert.equal(sameCredentialEmail("pessoa@example.test", "outra@example.test"), false);
  assert.equal(sameCredentialEmail(" ", ""), false);
});
