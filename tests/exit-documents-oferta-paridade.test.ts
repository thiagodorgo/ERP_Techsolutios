import assert from "node:assert/strict";
import test from "node:test";

import { exitDocumentOffered, EXIT_DOCUMENT_TYPES } from "../frontend/src/modules/patios/processes/exit-documents.adapter.js";
import { IMPOUND_STATUSES } from "../src/modules/impound/impound.types.js";
import { allowedStatusesFor } from "../src/modules/parties/process-document.js";

test("a tela só oferece o documento de saída que o servidor aceita, em toda situação", () => {
  for (const type of EXIT_DOCUMENT_TYPES) {
    const offered = IMPOUND_STATUSES.filter((status) => exitDocumentOffered(type, status));
    assert.deepEqual(offered, [...allowedStatusesFor(type)], type);
  }
});
