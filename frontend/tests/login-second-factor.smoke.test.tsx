import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { startForcedEnrollment } from "../src/modules/auth/auth.adapter";
import { SecondFactorEnrollmentStep } from "../src/pages/login/SecondFactorEnrollmentStep";
import { SecondFactorPasswordStep } from "../src/pages/login/SecondFactorPasswordStep";
import { SecondFactorStep } from "../src/pages/login/SecondFactorStep";

test("T-W2 etapa de confirmação oferece código e recuperação sem exibir o passe", () => {
  const html = renderToStaticMarkup(<SecondFactorStep busy={false} error="" onConfirm={async () => {}} onBack={() => {}} />);
  assert.match(html, /Confirme que é você/);
  assert.match(html, /one-time-code/);
  assert.match(html, /Usar um código de recuperação/);
  assert.doesNotMatch(html, /passe-sentinela/);
});

test("T-W3 e T-W4 cadastro só libera entrada após guardar os dez códigos", () => {
  const codes = Array.from({ length: 10 }, (_, index) => `RECOVERY-${index}`);
  const html = renderToStaticMarkup(<SecondFactorEnrollmentStep
    enrollment={{ secret: "ABCDEFGHIJKLMNOP", otpauthUri: "otpauth://totp/test" }}
    busy={false}
    error=""
    recoveryCodes={codes}
    onConfirm={async () => {}}
    onFinish={() => {}}
    onBack={() => {}}
  />);
  assert.equal((html.match(/RECOVERY-/g) ?? []).length, 10);
  assert.match(html, /Guardei meus códigos/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Entrar/);
  assert.doesNotMatch(html, /challenge|passe/i);
});

test("T-W3 o passe do desafio não entra em localStorage nem sessionStorage", async () => {
  const sources = await Promise.all([
    readFile(new URL("../src/pages/LoginPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/modules/auth/auth.adapter.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(sources.join("\n"), /(?:localStorage|sessionStorage)[\s\S]{0,160}challenge/i);
  assert.doesNotMatch(sources.join("\n"), /challenge[\s\S]{0,160}(?:localStorage|sessionStorage)/i);
});

test("etapa de senha do cadastro forçado mostra o erro, tem Voltar e começa vazia", () => {
  const html = renderToStaticMarkup(<SecondFactorPasswordStep busy={false} error="A senha não confere." onContinue={async () => {}} onBack={() => {}} />);
  assert.match(html, /role="alert"[\s\S]*A senha não confere\./);
  assert.match(html, /<button[^>]*type="button"[^>]*>Voltar<\/button>/);
  assert.match(html, /id="enroll-password"[^>]*value=""/);
});

test("etapa de senha do cadastro forçado diz cada recusa com mensagem própria", async () => {
  const original = globalThis.fetch;
  const cases = [
    { status: 401, error: { code: "UNAUTHORIZED", reason: "invalid_credentials" }, message: "A senha não confere." },
    { status: 409, error: { code: "CONFLICT", reason: "temporary_password_expired" }, message: "Sua senha provisória venceu. Peça uma nova ao administrador da sua organização." },
    { status: 401, error: { code: "invalid_or_expired_challenge" }, message: "O tempo para confirmar acabou. Entre de novo." },
  ];
  try {
    for (const item of cases) {
      globalThis.fetch = async () => new Response(JSON.stringify({ error: item.error }), { status: item.status });
      await assert.rejects(startForcedEnrollment("passe", "senha"), { message: item.message });
    }
  } finally {
    globalThis.fetch = original;
  }
});
