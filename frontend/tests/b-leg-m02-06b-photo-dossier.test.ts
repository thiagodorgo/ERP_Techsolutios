import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";

import { adaptRepairPresentationPage } from "../src/modules/patios/processes/processes.adapter";
import { buildQuery, findOpenRepairPresentationId, uploadInspectionPhoto } from "../src/modules/patios/processes/processes.service";
import {
  buildInspectionPhotoRows,
  canUploadInspectionPhotoStage,
  PhotoGallery,
  PhotoStageProgressButton,
} from "../src/modules/patios/processes/components/InspectionPhotosPanel";
import { createdProcessPhotoTarget } from "../src/modules/patios/processes/processes.list";
import type { InspectionPhotoItem, InspectionView } from "../src/modules/patios/processes/processes.types";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const globals = globalThis as unknown as { window?: { localStorage?: unknown; dispatchEvent?: unknown } };
globals.window ??= {};
globals.window.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
globals.window.dispatchEvent ??= () => true;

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
    photos: [...buildInspectionPhotoRows(view, "ENTRY", []).gallery, ...buildInspectionPhotoRows(view, "EXIT", []).gallery],
    index: 0,
    context: {},
    onIndex: () => undefined,
    onClose: () => undefined,
  }));
  assert.match(html, /Miniaturas da galeria/);
  assert.match(html, /Abrir foto 1: Frente/);
  assert.match(html, /Abrir foto 2: Frente/);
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

const jpegFile = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xdb])], "reparo.jpg", { type: "image/jpeg" });

async function withFetchStub<T>(reply: (url: string, init?: RequestInit) => unknown, run: () => Promise<T>): Promise<{ result: T; calls: { url: string; body: unknown }[] }> {
  const calls: { url: string; body: unknown }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body });
    return new Response(JSON.stringify(reply(url, init)), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    return { result: await run(), calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("B-LEG-M02-06b/#722: foto de Reparos leva presentation_id no multipart; as outras etapas não levam", async () => {
  const { calls } = await withFetchStub(() => ({ data: null }), async () => {
    await uploadInspectionPhoto({}, "process-test", "REPAIRS", "PHOTO_01", jpegFile(), "presentation-test");
    await uploadInspectionPhoto({}, "process-test", "ENTRY", "FRONT", jpegFile());
  });

  assert.equal(calls.length, 2);
  assert.match(calls[0]!.url, /\/impound-processes\/process-test\/inspection\/photos$/);
  const repairs = calls[0]!.body as FormData;
  assert.equal(repairs.get("stage"), "REPAIRS");
  assert.equal(repairs.get("presentation_id"), "presentation-test");
  assert.equal((calls[1]!.body as FormData).get("presentation_id"), null);
});

test("B-LEG-M02-06b/#722: obrigação vencida segue aberta; apresentada ou anulada não", () => {
  const page = adaptRepairPresentationPage({
    items: [
      { id: "aberta", processId: "process-test", presentedAt: null, voidedAt: null },
      { id: "apresentada", processId: "process-test", presentedAt: "2026-12-04T12:00:00.000Z", voidedAt: null },
      { id: "anulada", processId: "process-test", presentedAt: null, voidedAt: "2026-12-04T12:00:00.000Z" },
    ],
    total: 3,
  });

  assert.equal(page.total, 3);
  assert.deepEqual(page.items.map((item) => [item.id, item.open]), [
    ["aberta", true],
    ["apresentada", false],
    ["anulada", false],
  ]);
});

test("B-LEG-M02-06b/#722: a busca acha a obrigação aberta do processo na segunda página e ignora as encerradas", async () => {
  const firstPage = Array.from({ length: 100 }, (_unused, index) => ({
    id: `outro-${index}`,
    processId: `outro-processo-${index}`,
    presentedAt: null,
    voidedAt: null,
  }));
  const { result, calls } = await withFetchStub(
    (url) => (url.includes("page=1")
      ? { items: firstPage, total: 102 }
      : {
        items: [
          { id: "encerrada", processId: "process-test", presentedAt: "2026-12-04T12:00:00.000Z", voidedAt: null },
          { id: "obrigacao-do-processo", processId: "process-test", presentedAt: null, voidedAt: null },
        ],
        total: 102,
      }),
    () => findOpenRepairPresentationId({}, "process-test"),
  );

  assert.equal(result, "obrigacao-do-processo");
  assert.equal(calls.length, 2);
  assert.match(calls[0]!.url, /\/impound-presentations\?page=1&page_size=100$/);
  assert.match(calls[1]!.url, /page=2/);
});

test("B-LEG-M02-06b/#722: sem obrigação aberta a busca devolve nulo em vez de inventar vínculo", async () => {
  const { result } = await withFetchStub(
    () => ({ items: [{ id: "encerrada", processId: "process-test", presentedAt: "2026-12-04T12:00:00.000Z", voidedAt: null }], total: 1 }),
    () => findOpenRepairPresentationId({}, "process-test"),
  );

  assert.equal(result, null);
});
