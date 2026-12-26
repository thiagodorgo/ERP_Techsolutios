import assert from "node:assert/strict";
import test from "node:test";

import { extractNdjsonTable } from "../scripts/legacy-import/extract.mjs";
import { sanitizeLegacyCardRow } from "../src/modules/legacy-import/card-sanitizer.js";

test("legacy extractor and runner share one card screening core", () => {
  const row = {
    id: "1",
    note: ["4111", "1111", "1111", "1111"].join(""),
    body: JSON.stringify({ security_code: 123, text: "preserve" }),
  };
  const columns = Object.keys(row);
  const ndjson = [JSON.stringify({ $columns: columns }), JSON.stringify(row)].join("\n");
  const result = extractNdjsonTable(ndjson, columns);
  assert.equal(JSON.stringify(result.rows).includes(row.note), false);
  assert.equal(JSON.stringify(result.rows).includes("123"), false);
  assert.deepEqual(result.rows[0], sanitizeLegacyCardRow(row));
});

test("M03 inventory maps all fourteen tables and 113 columns exactly once", async () => {
  const { M03_ARCHIVE_FINANCIAL_SOURCES, compileM03ColumnPlan } = await import("../src/modules/legacy-import/importers/m03.js");
  const { readFileSync } = await import("node:fs");
  const rows = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, description, usage] = line.split(";");
      return { itemId: table + "." + column, description, usage };
    });
  const compiled = compileM03ColumnPlan(rows);
  assert.equal(compiled.length, 113);
  assert.deepEqual([...new Set(compiled.map((column) => column.table))].sort(), [...M03_ARCHIVE_FINANCIAL_SOURCES].sort());
  assert.deepEqual(compiled.map((column) => column.itemId).sort(), rows.map((column) => column.itemId).sort());
  assert.equal(compiled.find((column) => column.itemId === "conta_corrente.cc_json")?.destination, "credential_removed");
  assert.equal(compiled.find((column) => column.itemId === "conta_corrente.cc_cart_num")?.destination, "credential_removed");
  for (const itemId of ["plataforma.pl_token", "plataforma.pl_secretkey", "plataforma.pl_tokensandbox", "plataforma.pl_secretkeysandbox",
    "plataforma_pessoa.pp_token", "plataforma_pessoa.pp_secretkey", "plataforma_pessoa.pp_tokensandbox",
    "plataforma_pessoa.pp_secretkeysandbox", "conta_corrente.cc_cart_token"]) {
    assert.equal(compiled.find((column) => column.itemId === itemId)?.destination, "credential_removed", itemId);
  }
  const { FINANCIAL_LEGACY_SOURCES, SCREEN_SOURCES } = await import("../src/modules/legacy-archive/legacy-archive.validators.js");
  for (const source of new Set(compiled.map((column) => column.table))) {
    assert.ok(FINANCIAL_LEGACY_SOURCES.some((table) => table === source), source);
    assert.ok(SCREEN_SOURCES.yard.some((table) => table === source), source);
  }
  assert.throws(() => compileM03ColumnPlan(rows.slice(1)), /legacy_m03_inventory_mismatch/);
});

test("closed open dirty and credential rows choose archive work hold and removed-secret", async () => {
  const { classifyM03Row } = await import("../src/modules/legacy-import/importers/m03.js");
  assert.equal(classifyM03Row({ periodState: "closed", issues: [] }), "archive");
  assert.equal(classifyM03Row({ periodState: "open", issues: [] }), "work");
  assert.equal(classifyM03Row({ periodState: "open", issues: [{ severity: "blocking", issueCode: "MONEY_UNEXPLAINED" }] }), "hold");
  assert.equal(classifyM03Row({ periodState: "historical", issues: [{ severity: "info", issueCode: "CREDENTIAL_REMOVED" }] }), "removed-secret");
});

test("Legacy card screening covers every text and JSON carrier by property", async () => {
  const { readFileSync } = await import("node:fs");
  const { legacyCarrierFormatClass } = await import("../src/modules/legacy-import/card-screening.mjs");
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/legacy-card-carriers.json", import.meta.url), "utf8")) as {
    table: string; column: string; type_base: string; format_class: string;
  }[];
  const scheme = readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8");
  const expected = scheme.trim().split(/\r?\n/).slice(1).map((line) => line.split(";").slice(0, 2).join(".")).sort();
  assert.equal(fixture.length, 1674);
  assert.deepEqual(fixture.map(({ table, column }) => table + "." + column).sort(), expected);
  const validTypes = new Set(["char", "varchar", "int", "decimal", "date", "datetime", "timestamp", "blob", "longblob"]);
  const validFormats = new Set(["cnpj_cpf", "phone", "boleto_line", "nfe_key", "protocol", "none"]);
  const pan = ["4111", "1111", "1111", "1111"].join("");
  for (const { table, column, type_base, format_class } of fixture) {
    assert.ok(validTypes.has(type_base), table + "." + column);
    assert.ok(validFormats.has(format_class), table + "." + column);
    assert.equal(legacyCarrierFormatClass(column, table), format_class, table + "." + column);
    for (const value of ["reference " + pan, JSON.stringify({ entries: [{ note: pan, cvc: 839 }] })]) {
      const safe = sanitizeLegacyCardRow({ [column]: value }, table);
      assert.equal(JSON.stringify(safe).includes(pan), false, table + "." + column);
      assert.equal(JSON.stringify(safe).includes("839"), false, table + "." + column);
      const ndjson = [JSON.stringify({ $columns: [column] }), JSON.stringify({ [column]: value })].join("\n");
      const extracted = extractNdjsonTable(ndjson, [column], table);
      assert.equal(JSON.stringify(extracted.rows).includes(pan), false, table + "." + column);
      assert.equal(JSON.stringify(extracted.rows).includes("839"), false, table + "." + column);
    }
  }
});

test("gateway JSON derives a mask and holds unknown content without copying it", () => {
  const pan = ["4111", "1111", "1111", "1111"].join("");
  const source = { cc_json: JSON.stringify({ card: { number: pan, cvc: 839, unknown: "held-value" }, recipients: "held-recipient" }) };
  const occurrences: { table: string; column: string }[] = [];
  const safe = sanitizeLegacyCardRow(source, "conta_corrente", occurrences);
  assert.deepEqual(safe.cc_json, { hold: true, card_last4: "************1111" });
  assert.deepEqual(occurrences, [{ table: "conta_corrente", column: "cc_json" }]);
  assert.equal(JSON.stringify(safe).includes("held-value"), false);
  assert.equal(JSON.stringify(safe).includes("held-recipient"), false);
});

test("CNPJ ambiguous with a card is held and an ordinary CNPJ is kept", () => {
  const company = (base: string) => {
    const check = (text: string, weights: readonly number[]) => {
      const remainder = [...text].reduce((sum, digit, i) => sum + Number(digit) * weights[i]!, 0) % 11;
      return remainder < 2 ? "0" : String(11 - remainder);
    };
    const first = base + check(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return first + check(first, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  };
  const passesLuhn = (value: string) => [...value].reverse().reduce((sum, digit, i) => {
    const doubled = Number(digit) * (i % 2 === 0 ? 1 : 2);
    return sum + (doubled > 9 ? doubled - 9 : doubled);
  }, 0) % 10 === 0;
  const findDocument = (prefix: string) => Array.from({ length: 1000 }, (_, i) => company(prefix + String(i).padStart(10, "0"))).find(passesLuhn);
  const ambiguous = findDocument("36");
  const ordinary = findDocument("92");
  assert.ok(ambiguous !== undefined);
  assert.ok(ordinary !== undefined);
  const occurrences: { table: string; column: string }[] = [];
  const safe = sanitizeLegacyCardRow({ ct_cpfcnpj: ambiguous }, "contas", occurrences);
  assert.equal(safe.ct_cpfcnpj === "[REDACTED]", true, "documento ambíguo deve receber marcador");
  assert.deepEqual(occurrences, [{ table: "contas", column: "ct_cpfcnpj" }]);
  assert.equal(sanitizeLegacyCardRow({ ct_cpfcnpj: ordinary }, "contas").ct_cpfcnpj === ordinary, true);
});

test("M03 rejects missing or unexpected columns and holds newly populated structure fields", async () => {
  const { readFileSync } = await import("node:fs");
  const { composeM03Archive } = await import("../src/modules/legacy-import/importers/m03.import.js");
  const { M03_ARCHIVE_FINANCIAL_SOURCES } = await import("../src/modules/legacy-import/importers/m03.js");
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, description, usage] = line.split(";");
      return { itemId: table + "." + column, description, usage };
    });
  const account = Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith("conta_corrente."))
    .map(({ itemId }) => [itemId.split(".")[1], null]));
  const manifest = Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [table, table === "conta_corrente" ? 1 : 0])) as
    Record<(typeof M03_ARCHIVE_FINANCIAL_SOURCES)[number], number>;
  const compose = (row: Record<string, unknown>) => composeM03Archive("patio_legacy", {
    inventory, manifest, rows: { conta_corrente: [row] },
  }, new Map(), new Map(), {});
  const source = { ...account, cc_id: "9", cc_saldo: "10.10", cc_pix_id: "referencia-review" };
  const [held] = compose(source);
  assert.equal(held?.destination, "hold");
  assert.equal(held?.record.payload.cc_pix_id, "referencia-review");
  assert.ok(held?.issues.some(({ issueCode, severity }) => issueCode === "UNKNOWN_CODE" && severity === "blocking"));
  const { cc_saldo, ...missing } = source;
  assert.equal(cc_saldo, "10.10");
  assert.throws(() => compose(missing), /legacy_m03_row_columns_mismatch/);
  assert.throws(() => compose({ ...source, unexpected: "safe" }), /legacy_m03_row_columns_mismatch/);
});

test("legacy money conversion rejects unsafe JSON numbers and keeps exact decimal text", async () => {
  const { decimalToCents } = await import("../src/modules/legacy-import/legacy-row.transformer.js");
  assert.throws(() => decimalToCents(JSON.parse("9007199254740993"), "x"), /legacy_money_invalid/);
  assert.throws(() => decimalToCents(12345678901234.5, "x"), /legacy_money_invalid/);
  assert.equal(decimalToCents(1234.56, "x"), "123456");
  assert.equal(decimalToCents(-5, "x"), "-500");
  assert.equal(decimalToCents("9007199254740993", "x"), "900719925474099300");
});

test("M03 gateway payload cannot be attached and webhook storage receives the screened body", async () => {
  const { LegacyMediaIngestor } = await import("../src/modules/legacy-import/media/ingest.js");
  const pan = ["4111", "1111", "1111", "1111"].join("");
  let stored: Buffer | undefined;
  let attachmentWrites = 0;
  const ingestor = new LegacyMediaIngestor({
    storeVerified: async () => { throw new Error("unexpected-media-write"); },
    storeEncrypted: async ({ plaintext }) => {
      stored = plaintext;
      return { storageProvider: "local", storageKey: "synthetic-key", checksumSha256: "synthetic-checksum", sizeBytes: plaintext.byteLength };
    },
  }, {
    storeAttachment: async () => { attachmentWrites++; return { id: "synthetic-attachment" }; },
  });
  const identity = { tenantId: "synthetic-tenant", importBatchId: "synthetic-batch", historicalRecordId: "synthetic-record", manifestRef: "synthetic-ref" };
  const contents = JSON.stringify({ note: pan, cvv: 839 });
  await assert.rejects(ingestor.ingestBase64({
    ...identity, sourceTable: "conta_corrente", sourceColumn: "cc_json", kind: "photo",
    base64: Buffer.from(contents).toString("base64"),
  }), { reason: "legacy_card_carrier_not_attachable" });
  assert.equal(attachmentWrites, 0);
  await ingestor.archiveWebhookBody({ ...identity, body: contents });
  assert.equal(attachmentWrites, 1);
  const safe = stored?.toString("utf8") ?? "";
  assert.equal(safe.includes(pan), false);
  assert.equal(safe.includes("839"), false);
  assert.equal(safe.includes("************1111"), true);
});
