import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toProcessExitDto } from "../src/modules/impound/impound.dto.js";
import type { ProcessExit } from "../src/modules/impound/impound.types.js";

// B-LEG-M01-01a (T-13) - allowlist: DTO do ato de saida NAO carrega campos sensiveis (judiciais, saldo, snapshot).
// O detalhe autorizado da 01a e o minimo necessario; os campos judiciais so entram na 01b.

function makeExit(overrides: Partial<ProcessExit> = {}): ProcessExit {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    processId: randomUUID(),
    kind: "OTHER_DESTINATION",
    destinationType: "OTHER",
    destinationLabel: "Destino externo",
    exitAt: now,
    recordedAt: now,
    createdAt: now,
    ...overrides,
  };
}

test("T-13: DTO de saida para outro destino NAO expoe campos judiciais nem saldo", () => {
  const exit = makeExit({
    courtCaseNumber: "0001234-56.2026.8.26.0100",
    courtName: "1a Vara Civel",
    officerName: "Oficial de Justica Fulano",
    orderReference: "Ofício 123/2026",
    debtOpenAmount: "1500.00",
    debtSnapshot: { lines: [{ description: "Diaria", amount: "1500.00" }] },
  });

  const dto = toProcessExitDto(exit);

  assert.equal("courtCaseNumber" in dto, false, "courtCaseNumber nao pode vazar no DTO da 01a");
  assert.equal("courtName" in dto, false, "courtName nao pode vazar no DTO da 01a");
  assert.equal("officerName" in dto, false, "officerName nao pode vazar no DTO da 01a");
  assert.equal("orderReference" in dto, false, "orderReference nao pode vazar no DTO da 01a");
  assert.equal("debtOpenAmount" in dto, false, "debtOpenAmount nao pode vazar no DTO da 01a");
  assert.equal("debtSnapshot" in dto, false, "debtSnapshot nao pode vazar no DTO da 01a");
});

test("T-13: DTO de saida preserva os campos minimos de identificacao do ato", () => {
  const exit = makeExit({ destinationRef: "BO-2026-0001", reason: "Motivo operacional" });
  const dto = toProcessExitDto(exit);

  assert.equal(dto.id, exit.id);
  assert.equal(dto.processId, exit.processId);
  assert.equal(dto.kind, "OTHER_DESTINATION");
  assert.equal(dto.destinationType, "OTHER");
  assert.equal(dto.destinationRef, "BO-2026-0001");
  assert.equal(dto.destinationLabel, "Destino externo");
  assert.equal(typeof dto.exitAt, "string");
  assert.equal(typeof dto.recordedAt, "string");
  assert.equal(dto.reason, "Motivo operacional");
  assert.equal(typeof dto.createdAt, "string");
});

test("T-13: DTO de saida com campos opcionais nulos retorna null sem quebrar", () => {
  const exit = makeExit({ destinationRef: undefined, reason: undefined, createdBy: undefined, destinationYardId: undefined });
  const dto = toProcessExitDto(exit);

  assert.equal(dto.destinationRef, null);
  assert.equal(dto.reason, null);
  assert.equal(dto.createdBy, null);
  assert.equal(dto.destinationYardId, null);
});

// B-LEG-M01-01b (T-13) — o detalhe AUTORIZADO do ato JUDICIAL preserva a referência da ordem, vara, oficial e o
// retrato do débito (a fila R/O e o detalhe permissionado). O DTO nunca carrega chave de infraestrutura.
test("T-13: detalhe autorizado do ato JUDICIAL preserva a referencia judicial e o retrato do debito", () => {
  const snapshot = { debtsSettled: false, settledTotal: "0.00", exigibleCount: 2, dailyShortfall: 0 };
  const exit = makeExit({
    kind: "JUDICIAL",
    destinationType: "AUTHORITY",
    courtCaseNumber: "0001234-56.2026.8.26.0100",
    courtName: "1a Vara Civel",
    officerName: "Oficial de Justica",
    orderReference: "Oficio 123/2026",
    debtOpenAmount: "1500.00",
    debtSnapshot: snapshot,
  });

  // AJUSTE-PEQUENO-SEM-EMENDA (B-GRV-VALOR-SEM-PERMISSAO): o DTO agora exige charging:read para devolver
  // valores; este teste afirma a VISÃO de quem tem (preserva referência e retrato integral) → segundo
  // argumento true. Os demais testes deste arquivo afirmam ausência de chave ou só nomes de chave e
  // seguem com o padrão (false).
  const dto = toProcessExitDto(exit, true);

  assert.equal(dto.kind, "JUDICIAL");
  assert.equal(dto.courtCaseNumber, "0001234-56.2026.8.26.0100");
  assert.equal(dto.courtName, "1a Vara Civel");
  assert.equal(dto.officerName, "Oficial de Justica");
  assert.equal(dto.orderReference, "Oficio 123/2026");
  assert.equal(dto.debtOpenAmount, "1500.00");
  assert.deepEqual(dto.debtSnapshot, snapshot);
});

// B-LEG-M01-01b (T-13) — allowlist de infraestrutura: nem o detalhe judicial nem o resumo carregam
// token/path/bucket/storage_key/base64/tenant_id. O dado de domínio do ato (ordem/oficial/saldo) é permitido
// no detalhe autorizado; o que NUNCA pode aparecer é chave de segredo/infraestrutura.
test("T-13: DTO de saida judicial nao carrega nenhuma chave de infraestrutura proibida", () => {
  const exit = makeExit({
    kind: "JUDICIAL",
    destinationType: "AUTHORITY",
    courtCaseNumber: "0001234-56.2026.8.26.0100",
    courtName: "1a Vara Civel",
    officerName: "Oficial de Justica",
    orderReference: "Oficio 123/2026",
    debtOpenAmount: "1500.00",
    debtSnapshot: { debtsSettled: false, settledTotal: "0.00" },
  });
  const dto = toProcessExitDto(exit);
  const forbidden = /^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|tenant[_-]?id)$/i;
  for (const key of Object.keys(dto)) {
    assert.equal(forbidden.test(key), false, `chave proibida no DTO: ${key}`);
  }
  assert.equal("tenantId" in dto, false);
  assert.equal("tenant_id" in dto, false);
});
