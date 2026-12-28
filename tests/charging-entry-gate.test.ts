import assert from "node:assert/strict";
import test from "node:test";

import { resolveTransition } from "../src/modules/impound/impound.transitions.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";

const process = { status: "RECEPTION" } as any;

test("charging-entry-gate — snapshot ligado/desligado", () => {
  assert.equal(
    resolveTransition(process, "ACTIVE_CUSTODY", {
      inspectionComplete: true,
      receptionDocumentsConfirmed: true,
      entryCompositionRequired: false,
      entryCompositionResolved: false,
    } as any).to,
    "ACTIVE_CUSTODY",
  );
  assert.equal(
    resolveTransition(process, "ACTIVE_CUSTODY", {
      inspectionComplete: true,
      receptionDocumentsConfirmed: true,
      entryCompositionRequired: true,
      entryCompositionResolved: true,
    } as any).to,
    "ACTIVE_CUSTODY",
  );
  assert.throws(
    () => resolveTransition(process, "ACTIVE_CUSTODY", {
      inspectionComplete: true,
      receptionDocumentsConfirmed: true,
      entryCompositionRequired: true,
      entryCompositionResolved: false,
    } as any),
    (error: unknown) => error instanceof ImpoundError && error.reason === "entry_composition_missing",
  );
});
