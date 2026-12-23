#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const documentPath = path.resolve(process.argv[2] ?? "docs/migracao-legado/segredos-do-legado.md");
const rehearsalDate = process.env.LEGACY_REHEARSAL_1_DATE;
let source;
try {
  source = readFileSync(documentPath, "utf8");
} catch {
  fail("confirmation_document_missing");
}
if (!rehearsalDate || !/^\d{4}-\d{2}-\d{2}$/.test(rehearsalDate)) fail("rehearsal_date_missing");
const action = source.match(/Estado:\s*(GIRADA|DESATIVADA)/i)?.[1]?.toLowerCase();
const confirmedAt = source.match(/Confirmação em:\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
const responsible = /Responsável:\s*responsável técnico do sistema antigo/i.test(source);
if (!action || !confirmedAt || !responsible) fail("rotation_confirmation_missing");
if (confirmedAt >= rehearsalDate) fail("rotation_not_before_rehearsal");
process.stdout.write(`vault-check: ${action}; confirmation-before-rehearsal=ok\n`);

function fail(reason) {
  process.stderr.write(`vault-check: ${reason}\n`);
  process.exit(1);
}
