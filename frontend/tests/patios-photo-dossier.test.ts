import assert from "node:assert/strict";
import test from "node:test";

import { adaptInspectionResponse } from "../src/modules/patios/processes/processes.adapter";
import { DOSSIE_TABS } from "../src/modules/patios/processes/components/VehicleDossieModal";

test("B-LEG-M02-06b: dossiê oferece a aba Fotos logo após a vistoria", () => {
  const inspectionIndex = DOSSIE_TABS.findIndex((tab) => tab.id === "inspection");
  assert.equal(DOSSIE_TABS[inspectionIndex + 1]?.id, "photos");
  assert.equal(DOSSIE_TABS[inspectionIndex + 1]?.label, "Fotos");
});

test("B-LEG-M02-06b: adapter preserva catálogo seguro, nomes e alerta de duplicidade", () => {
  const view = adaptInspectionResponse({
    inspection: { id: "i-1", processId: "p-1", signatureStatus: "ABSENT" },
    photos: [{
      id: "f-1", stage: "ENTRY", position: "FRONT", downloadPath: "/api/v1/photo",
      status: "stored", createdAt: "2026-12-03T10:00:00Z", uploadedByName: "Operador de teste", duplicate: true,
    }],
    requiredSets: ["FRONT"],
    complete: false,
    stages: [{ code: "ENTRY", label: "Entrada" }],
    positions: [{ stage: "ENTRY", code: "FRONT", label: "Frente do veículo", howTo: "Enquadre o veículo.", recommended: false }],
  });
  assert.ok(view);
  assert.equal(view.photos[0]?.uploadedByName, "Operador de teste");
  assert.equal(view.photos[0]?.duplicate, true);
  assert.equal(view.positions[0]?.label, "Frente do veículo");
});
