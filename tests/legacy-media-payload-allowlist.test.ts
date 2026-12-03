import assert from "node:assert/strict";
import test from "node:test";

import type { LegacyMediaPublicReference } from "../src/modules/legacy-import/media/ingest.js";

const FORBIDDEN = /(?:storage[_-]?key|storage[_-]?provider|bucket|path|base64|content[_-]?ref|token|tenant[_-]?id)/i;

test("B-LEG-M14-07 P1: contrato público da mídia é allowlist e não expõe localização nem conteúdo", () => {
  const response: LegacyMediaPublicReference = {
    attachment_id: "attachment-safe-id",
    kind: "photo",
    availability: "indisponivel",
  };
  assert.deepEqual(Object.keys(response).sort(), ["attachment_id", "availability", "kind"]);
  assert.equal(FORBIDDEN.test(JSON.stringify(response)), false);
});
