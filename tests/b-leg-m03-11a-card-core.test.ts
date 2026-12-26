import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeLegacyCardRow } from "../src/modules/legacy-import/card-sanitizer.js";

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

test("known gateway identifier remains intact", () => {
  const occurrences: Array<{ table: string; column: string }> = [];
  const result = sanitizeLegacyCardRow({ ct_idtransaction: "4111111111111111" }, "contas", occurrences);
  assert.equal(result.ct_idtransaction, "4111111111111111");
  assert.deepEqual(occurrences, []);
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
