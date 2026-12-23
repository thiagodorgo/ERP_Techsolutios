import assert from "node:assert/strict";
import test from "node:test";

// B-LEG-M02-05 — o backend trocou set/fileUrl por stage/position/downloadPath; o adapter precisa consumir o
// contrato novo sem descartar as fotos da vistoria existente (achado ALTA da conferência do PR #669).
test("processes adapter: contrato novo (stage/position/downloadPath) preserva as fotos da vistoria", async () => {
  const { adaptInspectionResponse, groupPhotosBySet } = await import("../src/modules/patios/processes/processes.adapter");

  const view = adaptInspectionResponse({
    data: {
      inspection: { id: "insp-1", processId: "proc-1", inspectedAt: "2026-07-20T10:00:00.000Z" },
      photos: [
        {
          id: "ph-1",
          stage: "ENTRY",
          position: "FRONT",
          downloadPath: "/api/v1/impound-processes/proc-1/inspection/photos/ph-1/download",
          status: "stored",
          createdAt: "2026-07-20T10:00:00.000Z",
        },
      ],
      requiredSets: ["FRONT"],
      complete: false,
    },
  });

  assert.notEqual(view, null);
  assert.equal(view!.photos.length, 1);
  assert.equal(view!.photos[0].id, "ph-1");
  assert.equal(view!.photos[0].stage, "ENTRY");
  assert.equal(view!.photos[0].position, "FRONT");
  assert.equal(view!.photos[0].set, "FRONT");
  assert.equal(view!.photos[0].fileUrl, "/api/v1/impound-processes/proc-1/inspection/photos/ph-1/download");
  assert.equal(view!.photos[0].status, "stored");
  assert.deepEqual(groupPhotosBySet(view!.photos).map((group) => group.set), ["FRONT"]);
});

test("processes adapter: contrato antigo (set/fileUrl) continua aceito", async () => {
  const { adaptInspectionResponse } = await import("../src/modules/patios/processes/processes.adapter");

  const view = adaptInspectionResponse({
    inspection: { id: "insp-1" },
    photos: [
      { id: "ph-1", set: "FRONT", fileUrl: "https://media.example/ph-1.jpg", status: "stored", createdAt: "2026-07-20T10:00:00.000Z" },
    ],
    requiredSets: [],
    complete: false,
  });

  assert.notEqual(view, null);
  assert.equal(view!.photos[0].stage, null);
  assert.equal(view!.photos[0].position, null);
  assert.equal(view!.photos.length, 1);
  assert.equal(view!.photos[0].set, "FRONT");
  assert.equal(view!.photos[0].fileUrl, "https://media.example/ph-1.jpg");
});

test("adaptador do detalhe lê regimeEntryCompositionRequired", async () => {
  const { adaptProcessDetailResponse } = await import("../src/modules/patios/processes/processes.adapter");
  const view = adaptProcessDetailResponse({ data: { id: "p-1", status: "RECEPTION", regimeEntryCompositionRequired: true } });
  assert.equal(view?.regimeEntryCompositionRequired, true);
});
