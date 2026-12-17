import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const portalSource = readFileSync(
  new URL("../portals/authority-portal/src/main.ts", import.meta.url),
  "utf8",
);

test("aviso de localização usa linguagem de negócio nos textos visíveis", () => {
  const gateStart = portalSource.indexOf("function renderNoticeGate");
  const gateEnd = portalSource.indexOf("function runAcceptNotice", gateStart);

  assert.ok(gateStart >= 0 && gateEnd > gateStart, "funções visíveis do aviso de localização encontradas");

  const visibleGateSource = portalSource
    .slice(gateStart, gateEnd)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  assert.doesNotMatch(visibleGateSource, /\bservidor\b/i);
});
