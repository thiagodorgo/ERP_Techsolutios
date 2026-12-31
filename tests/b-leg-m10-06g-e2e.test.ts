import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import { deriveImpoundQrKey, signImpoundQrCode, verifyImpoundQrCode } from "../src/modules/impound/impound.qr-code.js";
import { buildHarness, lookupFlow, seedProcess, seedYard, VEHICLE_RENAVAM, withApp } from "./helpers/owner-portal-http.js";

// T-06G-01 · ensaio ponta a ponta do dossiê/QR.
// A jornada correlaciona os recibos de UMA MESMA custódia pelos dois pátios públicos:
//   (1) 06c — a etiqueta é um código ASSINADO e OPACO (só processId + HMAC): resolve ao processo da etiqueta,
//       é recusado sob outra chave ou adulterado, e NÃO carrega placa, documento, nome nem organização;
//   (2) 06e — a consulta pública (placa + documento do proprietário + PoW) acha o MESMO processo pela via
//       opaca e devolve uma projeção allowlist que também não expõe placa/documento/id.
// Antes do bloco, essas integrações eram provadas em suítes separadas; aqui elas se correlacionam numa jornada só.

test("T-06G-01 · etiqueta QR assinada e consulta pública correlacionam o MESMO processo sem vazar dado", async () => {
  const { service } = buildHarness();
  const yardName = "Pátio Central E2E";
  const yardId = await seedYard(yardName, "Rua das Acácias, 100");
  const process = await seedProcess({ plate: "E2E1A11", ownerDocument: "12345678901", yardId });

  // ── (1) 06c — código assinado e opaco ────────────────────────────────────────────────────────────────
  const qrKey = deriveImpoundQrKey(randomBytes(32).toString("hex"));
  const code = signImpoundQrCode(qrKey, process.id);
  assert.equal(verifyImpoundQrCode(qrKey, code), process.id, "o QR resolve ao processo da etiqueta");

  // O código transporta só processId + HMAC; nada do veículo, do dono ou da organização.
  assert.equal(code.includes("E2E1A11"), false, "o QR não carrega a placa");
  assert.equal(code.includes("12345678901"), false, "o QR não carrega o documento do proprietário");
  assert.equal(code.includes(VEHICLE_RENAVAM), false, "o QR não carrega o Renavam");
  assert.equal(code.includes(process.id), false, "o processId aparece codificado em base64url, nunca em claro como UUID");

  // Adulterar o alvo do QR (outro processo) não resolve ao processo original; outra chave recusa.
  const foreign = signImpoundQrCode(qrKey, "11111111-1111-4111-8111-111111111111");
  assert.notEqual(verifyImpoundQrCode(qrKey, foreign), process.id);
  assert.equal(verifyImpoundQrCode(deriveImpoundQrKey(randomBytes(32).toString("hex")), code), undefined, "outra chave recusa o código");

  // ── (2) 06e — a mesma custódia pela consulta pública ─────────────────────────────────────────────────
  await withApp(service, async (baseUrl) => {
    const found = await lookupFlow(baseUrl, { plate: "E2E1A11", ownerDocument: "12345678901" });
    assert.equal(found.status, 200);
    const payload = JSON.parse(found.text).data as { found: boolean; process: Record<string, unknown> | null };
    assert.equal(payload.found, true);
    assert.ok(payload.process, "a consulta pública devolve a projeção do processo");
    assert.equal(payload.process.status, process.status);
    assert.equal(payload.process.yardPublicName, yardName, "recibo correlacionado: o pátio público é o mesmo semeado");

    // A projeção pública é allowlist (§2.8): não volta id interno, placa, documento nem Renavam.
    const serialized = found.text;
    for (const secret of [process.id, "E2E1A11", "12345678901", VEHICLE_RENAVAM]) {
      assert.equal(serialized.includes(secret), false, `a projeção pública não expõe ${secret}`);
    }

    // Desfecho negativo (documento errado) é indistinguível: a mesma via pública, sem vazar o positivo.
    const mismatch = await lookupFlow(baseUrl, { plate: "E2E1A11", ownerDocument: "00000000000" });
    assert.equal(mismatch.status, 200);
    assert.equal(mismatch.text, JSON.stringify({ data: { found: false, process: null, session: null } }));
  });
});