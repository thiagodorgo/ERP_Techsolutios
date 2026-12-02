import assert from "node:assert/strict";
import test from "node:test";

import { summarizeLegacyMediaManifest } from "../scripts/legacy-import/media-manifest.mjs";

test("B-LEG-M14-07 M1: manifesto fecha referências e objetos distintos separadamente", () => {
  const summary = summarizeLegacyMediaManifest([
    { status: "stored", object_ref: "objeto-a" },
    { status: "stored", object_ref: "objeto-a" },
    { status: "missing" },
    { status: "quarantine", object_ref: "objeto-b" },
  ]);
  assert.deepEqual(summary, {
    references: 4,
    references_by_status: { stored: 2, missing: 1, quarantine: 1 },
    objects_distinct: 2,
    objects_by_status: { stored: 1, quarantine: 1 },
  });
});

test("B-LEG-M14-07 M2: manifesto vazio fecha em zero e objeto presente exige referência opaca", () => {
  assert.deepEqual(summarizeLegacyMediaManifest([]), {
    references: 0,
    references_by_status: { stored: 0, missing: 0, quarantine: 0 },
    objects_distinct: 0,
    objects_by_status: { stored: 0, quarantine: 0 },
  });
  assert.throws(() => summarizeLegacyMediaManifest([{ status: "stored" }]), /object_ref_required/);
});
