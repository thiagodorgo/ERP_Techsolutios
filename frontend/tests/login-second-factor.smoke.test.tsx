import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SecondFactorEnrollmentStep } from "../src/pages/login/SecondFactorEnrollmentStep";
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
