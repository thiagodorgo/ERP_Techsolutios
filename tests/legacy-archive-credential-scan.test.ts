import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_CREDENTIAL_REMOVED, toLegacyArchiveRecordDto } from "../src/modules/legacy-archive/legacy-archive.dto.js";

test("B-LEG-M14-12: três campos sensíveis ficam fora do índice consultável", () => {
  assert.deepEqual(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.config.redactedFields, ["token_check_tudo"]);
  assert.deepEqual(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.token.redactedFields, ["token"]);
  assert.deepEqual(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.webhook.redactedFields, ["wh_resposta"]);
  assert.equal(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.webhook.payloadFields.includes("wh_resposta" as never), false);
  const dto = toLegacyArchiveRecordDto({
    id: "synthetic", source_table: "webhook", record_class: "historical", period_state: "closed",
    business_date: null, payload: { wh_id: 1 }, payload_schema_version: "webhook@1", imported_at: new Date(),
  });
  assert.equal(dto.payload.wh_resposta, LEGACY_CREDENTIAL_REMOVED);
});

test("B-LEG-M14-12: rotas e repositórios não leem campo de credencial do legado", () => {
  const files = [
    "src/modules/legacy-archive/legacy-archive.routes.ts",
    "src/modules/legacy-archive/legacy-archive-prisma.repository.ts",
    "src/modules/legacy-archive/legacy-archive.repository.ts",
  ];
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  for (const forbidden of ["token_check_tudo", "wh_resposta", "token.token"]) assert.equal(source.includes(forbidden), false);
});
