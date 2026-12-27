import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { renderNationalDanfseForDrawing } from "../src/modules/fiscal/providers/national/national-danfse.renderer.js";

const xml = Buffer.from('<NFSe versao="1.02"><numero>123</numero></NFSe>');
const digest = createHash("sha256").update(xml).digest("hex");

test("[CA-04] DANFSe só encaminha XML íntegro e marca cancelamento", async (t) => {
  await t.test("XML confirmado íntegro chega ao desenho", () => {
    const result = renderNationalDanfseForDrawing({ xmlBytes: xml, persistedSha256: digest, status: "CONFIRMED" }, (model) => {
      assert.deepEqual(Buffer.from(model.xmlBytes), xml);
      assert.equal(model.cancellationMark, null);
      return "desenho sintetico";
    });
    assert.equal(result, "desenho sintetico");
  });

  for (const [name, bytes, hash, status] of [
    ["byte alterado", Buffer.from(xml.map((byte, i) => i === 0 ? byte ^ 1 : byte)), digest, "CONFIRMED"],
    ["digest ausente", xml, null, "CONFIRMED"],
    ["estado em curso", xml, digest, "PROCESSING"],
  ] as const) {
    await t.test(name, () => {
      let called = false;
      assert.throws(() => renderNationalDanfseForDrawing({ xmlBytes: bytes, persistedSha256: hash, status }, () => {
        called = true;
      }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /^DANFSE_(INTEGRITY|STATUS)_INVALID$/);
        assert.ok(!String(error).includes(xml.toString()));
        return true;
      });
      assert.equal(called, false);
    });
  }

  await t.test("cancelado íntegro entrega marca inequívoca ao desenho", () => {
    renderNationalDanfseForDrawing({ xmlBytes: xml, persistedSha256: digest, status: "CANCELLED" }, (model) => {
      assert.deepEqual(Buffer.from(model.xmlBytes), xml);
      assert.equal(model.cancellationMark, "CANCELADA");
    });
  });
});
