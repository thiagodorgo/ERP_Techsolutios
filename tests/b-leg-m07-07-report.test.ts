import assert from "node:assert/strict";
import test from "node:test";
import { Jimp } from "jimp";
import { renderFiscalDocumentReport } from "../src/modules/fiscal/fiscal-document-report.js";

const encoded = (value: string) => `<${Buffer.from(value, "latin1").toString("hex")}>`;

test("T-IMP2 PDF A4 repete o cabeçalho e a marca, conserva as 100 linhas e imprime o total uma vez", async () => {
  const image = new Jimp({ width: 2, height: 3, color: 0x334455ff });
  const jpeg = await image.getBuffer("image/jpeg");
  const data: Parameters<typeof renderFiscalDocumentReport>[0] = {
    filters: { status: "CONFIRMED", issued_from: "2026-12-01T03:00:00Z", issued_to: "2026-12-03T02:59:59Z" },
    generated_at: "2026-12-03T13:00:00Z",
    total_items: 100,
    total_amount_cents: 12_345,
    items: Array.from({ length: 100 }, (_, index) => ({
      id: String(index), documentType: "NFSE", processId: "process", chargeId: "charge", yardId: "yard",
      status: "CONFIRMED", isStuck: false, totalAmount: "1.00", currency: "BRL", recipientRole: "OWNER",
      number: `NF-${String(index).padStart(3, "0")}`, issuedAt: "2026-12-01T13:00:00Z",
      plate: "TSQ1A00", partyName: "T. E.", amount_cents: 100,
    })),
  };
  const pdf = renderFiscalDocumentReport(data, { bytes: jpeg, width: image.width, height: image.height }).toString("ascii");
  const pageCount = [...pdf.matchAll(/\/Type \/Page\b/g)].length;
  assert.ok(pageCount > 1);
  assert.equal([...pdf.matchAll(/\/Logo Do/g)].length, pageCount);
  assert.match(pdf, /\/Subtype \/Image \/Width 2 \/Height 3/);
  assert.ok(pdf.includes(jpeg.toString("hex") + ">"));
  assert.equal(pdf.split(encoded("Período: 01/12/2026 a 02/12/2026")).length - 1, pageCount);
  for (const row of data.items) assert.equal(pdf.split(encoded(row.number!)).length - 1, 1, row.number!);
  assert.equal(pdf.split(encoded("Valor total")).length - 1, 1);
  assert.ok(pdf.includes(encoded("R$ 123,45")), "o PDF usa o total do servidor");
});
