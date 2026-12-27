// B-LEG-M06-08 08d (E2.4) — a data VERDADEIRA da venda antiga: o dia civil `auctioned_on` fica separado do
// instante contábil do congelamento (`frozenAt`). Com data antiga válida, a trava cai no FIM do dia do leilão no
// fuso do PÁTIO DE DESTINO (régua da L0, `auctionDailyStop`; a L0 lê `yards.timezone`); sem data, o congelamento
// da virada continua só como trava e o livro fica com a data da venda em branco — o dia da virada nunca aparece
// como data do leilão.
import assert from "node:assert/strict";
import test from "node:test";

import { buildLegacySaleData, buildLegacySaleDraft } from "../src/modules/legacy-import/importers/m06-legacy-sale.js";

// Mesmo teto dos vizinhos (b-grv-carga-excluidos / leg-m06-08-legacy-sale-db): a data do original da virada.
const cutoverDate = "2026-11-18";
const cutoverLockIso = "2026-11-18T03:00:00.000Z"; // começo do dia da virada em America/Sao_Paulo (UTC-3)

const SEM_COBRANCA = [
  "auctioned_on", "origin", "outcome", "process_id", "recorded_by", "round_number", "sold_amount", "tenant_id",
  "winner_ref",
];

test("venda datada no dia da virada: dia civil gravado e trava no fim do dia do pátio", () => {
  const draft = buildLegacySaleDraft({ sourceKey: "V1", ve_leilao_data: "2026-11-18", ve_valor_pago: "125.55" }, cutoverDate);
  assert.equal(draft.auctionedOn, "2026-11-18");
  // 23:59:59.999 de 18/11 em São Paulo = 02:59:59.999Z do dia UTC seguinte: a virada de dia do UTC não muda o dia civil.
  assert.equal(draft.frozenAt.toISOString(), "2026-11-19T02:59:59.999Z");
  const data = buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1");
  assert.equal(data.auctioned_on?.toISOString(), "2026-11-18T00:00:00.000Z");
  assert.equal(data.sold_amount, "125.55");
  assert.deepEqual(Object.keys(data).sort(), SEM_COBRANCA);
});

test("venda datada na véspera da virada: trava fecha antes do instante da virada, dia civil preservado", () => {
  const draft = buildLegacySaleDraft({ sourceKey: "V2", ve_leilao_data: "2026-11-17", ve_valor_pago: "900.00" }, cutoverDate);
  assert.equal(draft.auctionedOn, "2026-11-17");
  assert.equal(draft.frozenAt.toISOString(), "2026-11-18T02:59:59.999Z");
  assert.ok(draft.frozenAt.getTime() < new Date(cutoverLockIso).getTime(), "a trava do leilão datado precede a trava da virada");
  assert.equal(buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1").auctioned_on?.toISOString(), "2026-11-17T00:00:00.000Z");
});

test("venda datada longe da virada: mesma régua de fim do dia do pátio", () => {
  const draft = buildLegacySaleDraft({ sourceKey: "V3", ve_leilao_data: "2025-08-15", ve_valor_pago: "100.00" }, cutoverDate);
  assert.equal(draft.auctionedOn, "2025-08-15");
  assert.equal(draft.frozenAt.toISOString(), "2025-08-16T02:59:59.999Z");
  assert.equal(buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1").auctioned_on?.toISOString(), "2025-08-15T00:00:00.000Z");
});

test("venda sem data: trava da virada preservada e data do leilão em branco", () => {
  for (const ve_leilao_data of [undefined, null, ""]) {
    const draft = buildLegacySaleDraft({ sourceKey: "V4", ve_leilao_data, ve_valor_pago: "100.00" }, cutoverDate);
    assert.equal(draft.auctionedOn, null, `ve_leilao_data=${String(ve_leilao_data)}`);
    assert.equal(draft.frozenAt.toISOString(), cutoverLockIso);
    const data = buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1");
    // O dia da virada é só trava contábil: nunca vira `auctioned_on`.
    assert.equal(data.auctioned_on, null);
    assert.deepEqual(Object.keys(data).sort(), SEM_COBRANCA);
  }
});

test("venda com data inválida ou futura: trata como sem data", () => {
  for (const ve_leilao_data of ["abc", "2026-13-40", "2026-12-01"]) {
    const draft = buildLegacySaleDraft({ sourceKey: "V5", ve_leilao_data }, cutoverDate);
    assert.equal(draft.auctionedOn, null, `ve_leilao_data=${ve_leilao_data}`);
    assert.equal(draft.frozenAt.toISOString(), cutoverLockIso);
    assert.equal(buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1").auctioned_on, null);
  }
});

test("G1: venda datada em pátio de Manaus — a trava segue o fuso do PÁTIO de destino, não o fixo da origem", () => {
  // Fim do dia 15/08/2025 em America/Manaus (UTC-4, sem DST) = 2025-08-16T03:59:59.999Z, uma hora depois do
  // fim do dia em São Paulo (UTC-3). O dia civil gravado não muda com o fuso do pátio.
  const draft = buildLegacySaleDraft({ sourceKey: "V7", ve_leilao_data: "2025-08-15", ve_valor_pago: "125.55" }, cutoverDate, "America/Manaus");
  assert.equal(draft.auctionedOn, "2025-08-15");
  assert.equal(draft.frozenAt.toISOString(), "2025-08-16T03:59:59.999Z");
  assert.equal(buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1").auctioned_on?.toISOString(), "2025-08-15T00:00:00.000Z");
  // Sem data, a trava contábil da virada NÃO depende do fuso do pátio: continua no instante da virada da origem.
  const semData = buildLegacySaleDraft({ sourceKey: "V8", ve_valor_pago: "100.00" }, cutoverDate, "America/Manaus");
  assert.equal(semData.auctionedOn, null);
  assert.equal(semData.frozenAt.toISOString(), cutoverLockIso);
});

test("linha da venda continua sem cobrança, nota ou repasse", () => {
  const draft = buildLegacySaleDraft({ sourceKey: "V6", ve_leilao_data: "2026-11-18" }, cutoverDate);
  const data = buildLegacySaleData(draft, "tenant-1", "processo-1", "ator-1");
  assert.deepEqual(
    [data.round_number, data.outcome, data.origin, data.recorded_by, data.winner_ref, data.sold_amount],
    [1, "SOLD", "LEGACY_IMPORT", "ator-1", "não informado no sistema antigo", null],
  );
  assert.deepEqual(Object.keys(data).sort(), SEM_COBRANCA);
});
