import assert from "node:assert/strict";
import test from "node:test";

import { solveChallenge } from "../src/modules/portal-shared/index.js";
import { buildHarness, lookupFlow, postRaw, seedProcess, withApp } from "./helpers/owner-portal-http.js";

// ── (1) ANTI-ENUMERAÇÃO: placa-existe+documento do proprietário-errado ≡ placa-inexistente (byte-idêntico) ────────────────────────
test("enumeração: placa existente + documento do proprietário errado devolve resposta BYTE-IDÊNTICA a placa inexistente", async () => {
  const { service } = buildHarness();
  await seedProcess({ plate: "ABC1D23", ownerDocument: "12345678901" });
  await seedProcess({ plate: "PWN1E11" });
  await withApp(service, async (baseUrl) => {
    const undocumented = await lookupFlow(baseUrl, { plate: "PWN1E11", ownerDocument: "00000000000" });
    const mismatch = await lookupFlow(baseUrl, { plate: "ABC1D23", ownerDocument: "00000000000" }); // existe, documento do proprietário errado
    const absent = await lookupFlow(baseUrl, { plate: "ZZZ9Z99", ownerDocument: "00000000000" }); // não existe
    assert.equal(mismatch.status, 200);
    assert.equal(absent.status, 200);
    assert.deepEqual(undocumented, absent, "cadastro sem documento tem a mesma resposta pública");
    assert.equal(mismatch.text, absent.text, "os dois desfechos negativos devem ser byte-idênticos");
    assert.equal(mismatch.text, JSON.stringify({ data: { found: false, process: null, session: null } }));
  });
});

// ── (3) RATE-LIMIT por IP → 429 genérico ────────────────────────────────────────────────────────────────────────
test("rate-limit por IP: estourar o balde do IP → 429 genérico + RATE_LIMITED no log", async () => {
  const { service, accessLog } = buildHarness({
    antiAbuse: { ipBucket: { capacity: 2, refillTokens: 2, refillIntervalMs: 3_600_000 } },
  });
  await withApp(service, async (baseUrl) => {
    const r1 = await lookupFlow(baseUrl, { plate: "AAA1A11", ownerDocument: "1" });
    const r2 = await lookupFlow(baseUrl, { plate: "BBB2B22", ownerDocument: "2" });
    const r3 = await lookupFlow(baseUrl, { plate: "CCC3C33", ownerDocument: "3" });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429, "o 3º pedido do mesmo IP estoura o balde");
    assert.equal(JSON.parse(r3.text).error.code, "RATE_LIMITED");
    assert.ok(accessLog.readForTests().some((row) => row.outcome === "RATE_LIMITED"));
  });
});

// ── (3b) RATE-LIMIT por PLACA → 429 genérico ────────────────────────────────────────────────────────────────────
test("rate-limit por PLACA: repetir a MESMA placa → 429 (o brute-force de documento do proprietário numa placa é barrado)", async () => {
  const { service } = buildHarness({
    antiAbuse: {
      ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 3_600_000 },
      plateBucket: { capacity: 2, refillTokens: 2, refillIntervalMs: 3_600_000 },
    },
  });
  await withApp(service, async (baseUrl) => {
    // MESMA placa, documento do proprietário variando (o atacante tentando adivinhar o 2º fator) — a chave de placa é a mesma.
    const r1 = await lookupFlow(baseUrl, { plate: "DDD4D44", ownerDocument: "1" });
    const r2 = await lookupFlow(baseUrl, { plate: "DDD-4D44", ownerDocument: "2" }); // hífen → mesma chave normalizada
    const r3 = await lookupFlow(baseUrl, { plate: "ddd4d44", ownerDocument: "3" }); // caixa → mesma chave
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429, "3 palpites na mesma placa estouram o balde por-placa");
    assert.equal(JSON.parse(r3.text).error.code, "RATE_LIMITED");
  });
});

// ── (4) PoW inválida/expirada/reusada → falha; dificuldade progressiva ──────────────────────────────────────────
test("PoW no lookup: challengeId forjado → 400 CHALLENGE_FAILED + log + dificuldade do IP SOBE", async () => {
  const { service, accessLog } = buildHarness({ antiAbuse: { baseDifficulty: 2, failuresPerStep: 1 } });
  await withApp(service, async (baseUrl) => {
    const before = JSON.parse((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).text).data.difficulty as number;
    const failed = await postRaw(baseUrl, "/portal/v1/owner/lookup", {
      plate: "EEE5E55",
      ownerDocument: "9",
      challengeId: "forged-challenge-id",
      solution: "0",
    });
    assert.equal(failed.status, 400);
    assert.equal(JSON.parse(failed.text).error.code, "CHALLENGE_FAILED");
    const after = JSON.parse((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).text).data.difficulty as number;
    assert.ok(after > before, `a dificuldade deve subir após falha (${before} → ${after})`);
    assert.ok(accessLog.readForTests().some((row) => row.outcome === "CHALLENGE_FAILED"));
  });
});

test("PoW reusado no lookup: mesmo challengeId+solução 2× → 2ª vez 400 CHALLENGE_FAILED", async () => {
  const { service } = buildHarness();
  await seedProcess({ plate: "FFF6F66", ownerDocument: "33333333333" });
  await withApp(service, async (baseUrl) => {
    const ch = JSON.parse((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).text).data as {
      challengeId: string;
      salt: string;
      difficulty: number;
    };
    const solution = solveChallenge(ch.salt, ch.difficulty);
    const body = { plate: "FFF6F66", ownerDocument: "33333333333", challengeId: ch.challengeId, solution };
    const first = await postRaw(baseUrl, "/portal/v1/owner/lookup", body);
    const second = await postRaw(baseUrl, "/portal/v1/owner/lookup", body);
    assert.equal(JSON.parse(first.text).data.found, true);
    assert.equal(second.status, 400);
    assert.equal(JSON.parse(second.text).error.code, "CHALLENGE_FAILED");
  });
});
