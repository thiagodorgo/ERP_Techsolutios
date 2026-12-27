import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_CARD_POLICY, sanitizeLegacyCardRow, screenLegacyImportInput } from "../src/modules/legacy-import/card-sanitizer.js";
import type { RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";

test("M04 archive rows are screened and their source key is never masked", () => {
  const pan = ["4111", "1111", "1111", "1111"].join("");
  const input = (sourceKey: string) => ({
    tables: [],
    m04Projection: { inventory: [], rows: { contas: [{ sourceKey, row: { ct_id: "7", ct_obs: `ref ${pan}` } }] } },
  }) as unknown as RunLegacyImportInput;
  const screened = screenLegacyImportInput(input("7"), LEGACY_CARD_POLICY);
  assert.deepEqual(screened.m04Projection?.rows.contas, [{ sourceKey: "7", row: { ct_id: "7", ct_obs: "ref ************1111" } }]);
  assert.throws(() => screenLegacyImportInput(input(pan), LEGACY_CARD_POLICY), /legacy_import_sensitive_source_key/);
});

test("sensitive card fields are removed from nested legacy rows", () => {
  const input = { name: "example", card: { number: "4111111111111111", cvv: "123" } };
  const result = sanitizeLegacyCardRow(input);
  assert.equal(JSON.stringify(result).includes("4111111111111111"), false);
  assert.equal(JSON.stringify(result).includes('"123"'), false);
  assert.equal(result.name, "example");
});

test("card data embedded in serialized JSON is redacted", () => {
  const result = sanitizeLegacyCardRow({ neutral: '{"cardNumber":"4111111111111111","cvv":"123"}' });
  assert.equal(JSON.stringify(result).includes("4111111111111111"), false);
  assert.equal(JSON.stringify(result).includes('123'), false);
});

test("neutral text containing a card number is redacted", () => {
  const result = sanitizeLegacyCardRow({ observation: "4111 1111 1111 1111" });
  assert.equal(JSON.stringify(result).includes("4111 1111 1111 1111"), false);
});

test("neutral PAN is masked and reported without its value", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ observation: "ref 4111-1111-1111-1111" }, "contas", occurrences);
  assert.equal(result.observation, "ref ************1111");
  assert.deepEqual(occurrences, [{ table: "contas", column: "observation" }]);
});

test("a gateway identifier without a PAN candidate remains intact", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const id = "transaction-synthetic-f13";
  const result = sanitizeLegacyCardRow({ ct_idtransaction: id }, "contas", occurrences);
  assert.equal(result.ct_idtransaction, id);
  assert.deepEqual(occurrences, []);
});

test("gateway field names do not exempt a PAN candidate", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const fixture = ["4111", "1111", "1111", "1111"].join("");
  const result = sanitizeLegacyCardRow({ ct_idtransaction: fixture }, "contas", occurrences);
  assert.equal(result.ct_idtransaction, "************1111");
  assert.deepEqual(occurrences, [{ table: "contas", column: "ct_idtransaction" }]);
});

test("gateway identifier exemption never applies to nested untrusted data", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ payload: { ct_idtransaction: "4111111111111111" } }, "contas", occurrences);
  assert.deepEqual(result.payload, { ct_idtransaction: "************1111" });
  assert.equal(occurrences.length, 1);
});

test("gateway identifier exemption does not extend through arrays", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ payload: [{ ct_idtransaction: "4111111111111111" }] }, "contas", occurrences);
  assert.deepEqual(result.payload, [{ ct_idtransaction: "************1111" }]);
  assert.equal(occurrences.length, 1);
});

test("serialized neutral JSON preserves safe fields while masking PAN", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ payload: '{"note":"4111111111111111","status":"ok"}' }, "contas", occurrences);
  assert.equal(result.payload, '{"note":"************1111","status":"ok"}');
  assert.deepEqual(occurrences, [{ table: "contas", column: "payload" }]);
});

test("sensitive card security code columns are always redacted", () => {
  const result = sanitizeLegacyCardRow({ security_code: "123", codigo_seguranca: "456", card_number: "4111111111111111" }, "contas");
  assert.equal(result.security_code, "[REDACTED]");
  assert.equal(result.codigo_seguranca, "[REDACTED]");
  assert.equal(result.card_number, "[REDACTED]");
});


test("labeled security code is not preserved in neutral text", () => {
  const result = sanitizeLegacyCardRow({ note: "security code: 123" }, "contas");
  assert.equal(result.note, "[REDACTED]");
});

test("card security code in serialized neutral JSON never reaches output", () => {
  const result = sanitizeLegacyCardRow({ payload: '{"verification_value":"123","message":"safe"}' }, "contas");
  assert.equal(JSON.stringify(result).includes("123"), false);
});

test("unrelated verification value prose remains unchanged", () => {
  const note = "verification value is confirmed";
  assert.equal(sanitizeLegacyCardRow({ note }).note, note);
});

test("serialized verification value does not discard unrelated fields", () => {
  const result = sanitizeLegacyCardRow({ payload: '{"verification_value":"123","message":"safe"}' }, "contas");
  assert.equal(JSON.parse(result.payload as string).message, "safe");
});

test("verification JSON preserves PAN screening in sibling fields", () => {
  const result = sanitizeLegacyCardRow({ payload: '{"verification_value":"123","note":"4111111111111111"}' }, "contas");
  const payload = JSON.parse(result.payload as string);
  assert.equal(payload.note, "************1111");
  assert.equal(payload.verification_value, "[REDACTED]");
});
