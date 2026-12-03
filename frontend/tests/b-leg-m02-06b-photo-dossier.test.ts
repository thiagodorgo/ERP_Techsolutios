import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";

import { buildQuery } from "../src/modules/patios/processes/processes.service";
import {
  buildInspectionPhotoRows,
  canUploadInspectionPhotoStage,
  PhotoGallery,
  PhotoStageProgressButton,
} from "../src/modules/patios/processes/components/InspectionPhotosPanel";
import { createdProcessPhotoTarget } from "../src/modules/patios/processes/processes.list";
import type { InspectionPhotoItem, InspectionView } from "../src/modules/patios/processes/processes.types";

const photo = (id: string, stage: "ENTRY" | "EXIT", position: string): InspectionPhotoItem => ({
  id,
  stage,
  position,
  set: position,
  fileUrl: `/api/v1/impound-processes/process-test/inspection/photos/${id}/download`,
  status: "stored",
  createdAt: "2026-12-03T12:00:00.000Z",
  uploadedByName: "Agente de teste",
  duplicate: false,
});

const view: NonNullable<InspectionView> = {
  inspection: {
    id: "inspection-test",
    processId: "process-test",
    inspectedAt: "2026-12-03T12:00:00.000Z",
    agentName: null,
    bodyworkState: null,
    paintState: null,
    tiresState: null,
    internalObjects: null,
    missingEquipment: null,
    odometerKm: null,
    observations: null,
    signerName: null,
    signatureStatus: "ABSENT",
    signatureStatusLabel: "Ausente",
    signedAt: null,
    completedAt: null,
  },
  photos: [photo("entry-front", "ENTRY", "FRONT"), photo("exit-front", "EXIT", "PHOTO_01")],
  requiredSets: ["FRONT", "REAR"],
  complete: false,
  stages: [
    { code: "ENTRY", label: "Entrada" },
    { code: "EXIT", label: "Saída" },
    { code: "DOCUMENTS", label: "Documentos" },
    { code: "REPAIRS", label: "Reparos" },
  ],
  positions: [
    { stage: "ENTRY", code: "FRONT", label: "Frente", howTo: "Fotografe a frente.", recommended: false, compareKey: "FRONT" },
    { stage: "ENTRY", code: "REAR", label: "Traseira", howTo: "Fotografe a traseira.", recommended: false, compareKey: "REAR" },
    { stage: "EXIT", code: "PHOTO_01", label: "Frente na saída", howTo: "Fotografe a frente.", recommended: false, compareKey: "FRONT" },
  ],
};

test("t1-13 conduz o processo recém-criado ao trecho de vistoria e fotos do mesmo id", () => {
  assert.equal(createdProcessPhotoTarget("process-test"), "/patios/processos/process-test#vistoria-fotos");
});

test("t1-18 pareia as imagens reais de entrada e saída pela compareKey", () => {
  const model = buildInspectionPhotoRows(view, "ENTRY", []);
  const pair = model.comparisons.find((item) => item.key === "FRONT");
  assert.equal(pair?.entry?.id, "entry-front");
  assert.equal(pair?.exit?.id, "exit-front");
  assert.equal(model.firstMissingEntry?.code, "REAR");
  assert.equal(model.stages.find((stage) => stage.code === "ENTRY")?.filled, 1);
  assert.equal(model.stages.find((stage) => stage.code === "ENTRY")?.positions, 2);
});

test("t1-17 marca em vermelho a barra da etapa com foto obrigatória pendente", () => {
  const html = renderToString(React.createElement(PhotoStageProgressButton, {
    label: "Entrada",
    filled: 1,
    positions: 2,
    missing: 1,
    onClick: () => undefined,
  }));
  assert.match(html, /class="is-missing"/);
  assert.match(html, /1 obrigatória\(s\) pendente\(s\)/);
});

test("t1-09/12 galeria expõe miniaturas selecionáveis e metadados de autoria/data", () => {
  const html = renderToString(React.createElement(PhotoGallery, {
    photos: view.photos,
    index: 0,
    context: {},
    onIndex: () => undefined,
    onClose: () => undefined,
  }));
  assert.match(html, /Miniaturas da galeria/);
  assert.match(html, /Abrir foto 1/);
  assert.match(html, /Abrir foto 2/);
  assert.match(html, /Agente de teste/);
  assert.match(html, /03\/12\/2026/);
});

test("A-01 mantém escrita estreita por etapa sem conceder vistoria geral", () => {
  assert.equal(canUploadInspectionPhotoStage("DOCUMENTS", ["screen:patios:processo:fotos", "impound:photos_upload_documents"]), true);
  assert.equal(canUploadInspectionPhotoStage("REPAIRS", ["screen:patios:processo:fotos", "impound:photos_upload_repairs"]), true);
  assert.equal(canUploadInspectionPhotoStage("ENTRY", ["screen:patios:processo:fotos", "impound:photos_upload_documents"]), false);
});

test("t1-19 envia o filtro explícito ao servidor", () => {
  assert.match(buildQuery({ missingRequiredEntryPhotos: true }), /missing_required_entry_photos=true/);
});
