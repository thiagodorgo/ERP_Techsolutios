import assert from "node:assert/strict";
import test from "node:test";

import {
  parsePlatformPayoutShareActivateBody,
  parsePlatformPayoutShareContractApproveBody,
  parsePlatformPayoutShareVersionCreateBody,
} from "../src/modules/platform/platform-payout-share.controller.js";
import { PayoutError } from "../src/modules/payouts/payout.types.js";

const activateBody = { reason: "r", client_action_id: "a" };
const approveBody = { ...activateBody, approval_reference: "c" };
const createBody = { ...activateBody, rate_percent: "0" };

const operations = [
  { kind: "VERSION_CREATE", parse: parsePlatformPayoutShareVersionCreateBody, body: createBody },
  { kind: "CONTRACT_APPROVE", parse: parsePlatformPayoutShareContractApproveBody, body: approveBody },
  { kind: "ACTIVATE", parse: parsePlatformPayoutShareActivateBody, body: activateBody },
];

function assertBodyError(parse: (body: unknown) => unknown, body: unknown, field: string): void {
  assert.throws(() => parse(body), { name: PayoutError.name, statusCode: 400, reason: "invalid_body_field" }, field);
}

test("T-17a-CORPO normaliza os três corpos e devolve exatamente seus campos", () => {
  assert.deepEqual(
    parsePlatformPayoutShareVersionCreateBody({ ...createBody, rate_percent: "12.3", reason: "  motivo  " }),
    { ...createBody, rate_percent: "12.300000", reason: "motivo" },
  );
  assert.deepEqual(parsePlatformPayoutShareContractApproveBody(approveBody), approveBody);
  assert.deepEqual(parsePlatformPayoutShareActivateBody(activateBody), activateBody);
});

test("T-17a-CORPO aceita os limites de reason, client_action_id e approval_reference", () => {
  const maxText = { reason: "r".repeat(500), client_action_id: "a".repeat(128) };
  for (const { kind, parse, body } of operations) {
    assert.deepEqual(parse({ ...body, ...maxText }), {
      ...body,
      ...maxText,
      ...("rate_percent" in body ? { rate_percent: "0.000000" } : {}),
    }, kind);
  }

  const maxReference = { ...approveBody, approval_reference: "c".repeat(200) };
  assert.deepEqual(parsePlatformPayoutShareContractApproveBody(maxReference), maxReference);
});

test("T-17a-CORPO rejeita textos vazios, acima dos limites ou de tipo incorreto", () => {
  for (const { kind, parse, body } of operations) {
    for (const reason of [undefined, "", "   ", "r".repeat(501), 1]) {
      assertBodyError(parse, { ...body, reason }, kind + ".reason");
    }
    for (const client_action_id of [undefined, "", "a".repeat(129), 1]) {
      assertBodyError(parse, { ...body, client_action_id }, kind + ".client_action_id");
    }
  }
  for (const approval_reference of [undefined, "", "c".repeat(201), 1]) {
    assertBodyError(parsePlatformPayoutShareContractApproveBody, { ...approveBody, approval_reference }, "approval_reference");
  }
});

test("T-17a-CORPO exige reason no corpo de ACTIVATE", () => {
  assertBodyError(parsePlatformPayoutShareActivateBody, { client_action_id: "a" }, "ACTIVATE.reason ausente");
});

test("T-17a-CORPO rejeita campos excedentes e corpos que não são objetos", () => {
  for (const { kind, parse, body } of operations) {
    for (const field of ["tenant_id", "organization_id", "rate_id", "version", "extra"]) {
      assertBodyError(parse, { ...body, [field]: "x" }, kind + "." + field);
    }
    for (const invalidBody of [undefined, null, [], ""]) {
      assertBodyError(parse, invalidBody, kind);
    }
  }
  assertBodyError(parsePlatformPayoutShareVersionCreateBody, { ...createBody, approval_reference: "c" }, "VERSION_CREATE.approval_reference");
  assertBodyError(parsePlatformPayoutShareContractApproveBody, { ...approveBody, rate_percent: "0" }, "CONTRACT_APPROVE.rate_percent");
  assertBodyError(parsePlatformPayoutShareActivateBody, approveBody, "ACTIVATE.approval_reference");
});

test("T-17a-CORPO aceita percentual textual exato de 0 a 100 e normaliza para seis casas", () => {
  for (const [input, expected] of [
    ["0", "0.000000"], ["0.000001", "0.000001"], ["99.999999", "99.999999"],
    ["100", "100.000000"], ["100.000000", "100.000000"],
  ]) {
    assert.equal(parsePlatformPayoutShareVersionCreateBody({ ...createBody, rate_percent: input }).rate_percent, expected);
  }
});

test("T-17a-CORPO retorna invalid_rate para percentual inválido, inclusive JSON numérico", () => {
  for (const rate_percent of [
    undefined, null, 10, "", "-0.000001", "101", "100.000001", "0.1234567",
    "1e1", "1,5", " 10 ", "01",
  ]) {
    assert.throws(
      () => parsePlatformPayoutShareVersionCreateBody({ ...createBody, rate_percent }),
      { name: PayoutError.name, statusCode: 422, reason: "invalid_rate" },
      String(rate_percent),
    );
  }
  assert.throws(
    () => parsePlatformPayoutShareVersionCreateBody(activateBody),
    { name: PayoutError.name, statusCode: 422, reason: "invalid_rate" },
  );
});
