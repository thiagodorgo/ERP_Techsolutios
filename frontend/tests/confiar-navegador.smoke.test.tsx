import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const read = (name: string) => readFileSync(path.join(SRC, name), "utf8");

test("MFA-30: a caixa aparece desmarcada na etapa do código", async () => {
  const { SecondFactorStep } = await import("../src/pages/login/SecondFactorStep");
  const html = renderToStaticMarkup(<SecondFactorStep busy={false} error="" onConfirm={async () => {}} onBack={() => {}} />);
  assert.match(html, /<label class="ps-login__confiar"><input type="checkbox"\/>\s*Confiar neste navegador por 30 dias<\/label>/);
  assert.doesNotMatch(html, /checked/);
});

test("MFA-30: a recuperação não oferece a caixa e alternar a desmarca", () => {
  const step = read("pages/login/SecondFactorStep.tsx");
  assert.match(step, /\{recovery \? null : <label className="ps-login__confiar">/);
  assert.match(step, /setRecovery\(\(value\) => !value\); setCode\(""\); setTrustBrowser\(false\);/);
  assert.match(step, /onConfirm\(code\.trim\(\), trustBrowser && !recovery\)/);
});

test("MFA-30: a escolha só vai no corpo quando marcada, e a chamada leva o cookie", async () => {
  const { verifySecondFactorWithJwt } = await import("../src/modules/auth/auth.adapter");
  const original = globalThis.fetch;
  const calls: RequestInit[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    calls.push(init);
    return new Response(JSON.stringify({ error: { code: "invalid_mfa_code" } }), { status: 401 });
  }) as typeof fetch;
  try {
    await assert.rejects(verifySecondFactorWithJwt("passe", "123456"));
    await assert.rejects(verifySecondFactorWithJwt("passe", "123456", true));
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(calls.map((init) => JSON.parse(String(init.body))), [
    { challengeToken: "passe", code: "123456" },
    { challengeToken: "passe", code: "123456", trustBrowser: true },
  ]);
  assert.deepEqual(calls.map((init) => init.credentials), ["include", "include"]);
});

test("MFA-30: só a entrada, a confirmação e a troca de organização enviam cookie", () => {
  const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name))
    .flatMap((name) => Array.from(read(name).matchAll(/(?:^\s*|credentials: )"include",$/gm), () => name.replace(/\\/g, "/")))
    .sort();
  assert.deepEqual(found, ["modules/auth/auth.adapter.ts", "modules/auth/auth.adapter.ts", "modules/context/repository.ts"]);
});
