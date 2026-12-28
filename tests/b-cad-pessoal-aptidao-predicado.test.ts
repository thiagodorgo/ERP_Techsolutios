import assert from "node:assert/strict";
import test from "node:test";

import { canEditPersonalDataWithoutLogin } from "../src/modules/core-saas/services/personal-data.service.js";

// CA-F11-6-Y5 · ensaio em memória do predicado de aptidão. O booleano do GET é o MESMO predicado da
// escrita do PATCH (alçada real + alvo gerenciável + ausência de credencial pelo leitor canônico);
// se qualquer prova faltar, falso. O predicado NÃO recebe prazo nem relógio: a mutação M-27-Y5
// (trocar ausência de credencial por prazo nulo) não tem onde se apoiar aqui, e morre no HTTP -db
// pelo caso "com credencial ainda sem relógio" (tests/b-cad-pessoal-gestor-auditoria-db.test.ts).

const provas = (overrides: Partial<{ writeAuthority: boolean; manageable: boolean; hasLoginCredential: boolean }> = {}) => ({
  writeAuthority: true,
  manageable: true,
  hasLoginCredential: false,
  ...overrides,
});

test("funcionário sem credencial é editável pelo gestor com alçada e alcance", () => {
  assert.equal(canEditPersonalDataWithoutLogin(provas()), true);
});

test("usuário com credencial ainda sem relógio NÃO é editável sem login", () => {
  // O relógio nulo (prazoEm null) também ocorre antes do primeiro login de quem TEM credencial:
  // a ausência de credencial é a única prova aceita, nunca o prazo nulo.
  assert.equal(canEditPersonalDataWithoutLogin(provas({ hasLoginCredential: true })), false);
});

test("leitura sem gestão não prova alçada de escrita", () => {
  assert.equal(canEditPersonalDataWithoutLogin(provas({ writeAuthority: false })), false);
});

test("alvo fora do alcance gerenciável não é editável", () => {
  assert.equal(canEditPersonalDataWithoutLogin(provas({ manageable: false })), false);
});

test("faltou qualquer uma das três provas, falso", () => {
  assert.equal(canEditPersonalDataWithoutLogin(provas({ writeAuthority: false, manageable: false })), false);
  assert.equal(canEditPersonalDataWithoutLogin(provas({ writeAuthority: false, hasLoginCredential: true })), false);
  assert.equal(canEditPersonalDataWithoutLogin(provas({ manageable: false, hasLoginCredential: true })), false);
  assert.equal(
    canEditPersonalDataWithoutLogin(provas({ writeAuthority: false, manageable: false, hasLoginCredential: true })),
    false,
  );
});
