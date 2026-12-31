import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";
import {
  FotosSaidaPanel,
  FotosSaidaPanelView,
  canUploadExitPhoto,
  groupExitPhotos,
  performExitPhotoInvalidation,
  performExitPhotoUpload,
  submitExitPhoto,
  type FotosSaidaRenderState,
} from "../src/modules/patios/release/components/FotosSaidaPanel";
import type { InspectionPhotoItem, InspectionView } from "../src/modules/patios/processes/processes.types";

installMiniDom();
const { createRoot } = await import("react-dom/client");
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};

const exitPhoto: InspectionPhotoItem = {
  id: "exit-front",
  stage: "EXIT",
  position: "FRONT",
  set: "EXIT",
  fileUrl: "https://example.invalid/exit-front.jpg",
  status: "VALID",
  createdAt: "2026-12-19T18:00:00.000Z",
  uploadedByName: "Operador",
  duplicate: false,
};

const entryPhoto: InspectionPhotoItem = { ...exitPhoto, id: "entry-front", stage: "ENTRY" };

function inspection(photos: InspectionPhotoItem[] = [entryPhoto, exitPhoto]): NonNullable<InspectionView> {
  return {
    inspection: {
      id: "inspection-1",
      processId: "process-1",
      inspectedAt: "2026-12-19T17:00:00.000Z",
      agentName: null,
      bodyworkState: null,
      paintState: null,
      tiresState: null,
      internalObjects: null,
      missingEquipment: null,
      odometerKm: null,
      observations: null,
      signerName: null,
      signatureStatus: "PENDING",
      signatureStatusLabel: "Pendente",
      signedAt: null,
      completedAt: null,
    },
    photos,
    requiredSets: [],
    complete: false,
    stages: [{ code: "ENTRY", label: "Entrada" }, { code: "EXIT", label: "Saída" }],
    positions: [
      { stage: "EXIT", code: "FRONT", label: "Frente", howTo: "Fotografe a frente.", recommended: true, compareKey: "FRONT" },
      { stage: "EXIT", code: "REAR", label: "Traseira", howTo: "Fotografe a traseira.", recommended: true, compareKey: "REAR" },
    ],
  };
}

const noop = () => undefined;
const handlers = {
  onRetry: noop,
  onSelectPosition: (_position: string) => undefined,
  onTogglePhoto: (_photoId: string) => undefined,
  onChooseFile: (_file: File | null) => undefined,
  onUpload: noop,
  onStartInvalidation: (_photoId: string) => undefined,
  onInvalidationReasonChange: (_reason: string) => undefined,
  onInvalidate: noop,
};

function state(overrides: Partial<FotosSaidaRenderState> = {}): FotosSaidaRenderState {
  return {
    status: "ready",
    rows: groupExitPhotos(inspection()),
    stale: false,
    canUpload: true,
    canInvalidate: true,
    busy: false,
    pendingFile: null,
    actionError: null,
    selectedPosition: "FRONT",
    expandedPhotoId: null,
    invalidationPhotoId: null,
    invalidationReason: "",
    ...overrides,
  };
}

test("a foto de saída grava com stage EXIT e a posição escolhida", async () => {
  const rows = groupExitPhotos(inspection());
  assert.deepEqual(rows.map((row) => [row.position.code, row.photos.map((photo) => photo.id)]), [
    ["FRONT", ["exit-front"]],
    ["REAR", []],
  ]);

  const calls: unknown[][] = [];
  const file = new File(["foto"], "saida.jpg", { type: "image/jpeg" });
  await performExitPhotoUpload({}, "process-1", "REAR", file, async (...args) => {
    calls.push(args);
    return null;
  });
  assert.deepEqual(calls, [[{}, "process-1", "EXIT", "REAR", file]]);
});

test("sem permissão, a ação de upload não aparece e a invalidação não apaga", async () => {
  assert.equal(canUploadExitPhoto(["screen:patios:processo:fotos"]), false);
  assert.equal(canUploadExitPhoto(["screen:patios:processo:fotos", "impound:inspect"]), true);

  const withoutUpload = renderToString(<FotosSaidaPanelView appearance="A" state={state({ canUpload: false })} handlers={handlers} />);
  assert.doesNotMatch(withoutUpload, /Adicionar foto de saída/);
  assert.match(withoutUpload, /Frente/);

  const calls: unknown[][] = [];
  await performExitPhotoInvalidation({}, "process-1", "exit-front", "Imagem sem nitidez", async (...args) => {
    calls.push(args);
    return null;
  });
  assert.deepEqual(calls, [[{}, "process-1", "exit-front", "Imagem sem nitidez"]]);

  const panelSource = readFileSync(new URL("../src/modules/patios/release/components/FotosSaidaPanel.tsx", import.meta.url), "utf8");
  const hostSource = readFileSync(new URL("../src/modules/patios/release/components/LiberacaoPanel.tsx", import.meta.url), "utf8");
  assert.match(panelSource, /invalidateInspectionPhoto/);
  assert.doesNotMatch(panelSource, /deleteInspectionPhoto|removeInspectionPhoto/);
  // B-LEG-M01-06b — a lista de pré-condições subiu para o topo do painel (referência `liberacao-transporte.reference.html`).
  // O que se prende é a regra: as fotos continuam no painel, FORA da lista, e não entram na conta da conclusão.
  const gateSource = readFileSync(new URL("../src/modules/patios/release/components/GateLiberacaoChecklist.tsx", import.meta.url), "utf8");
  const gateUse = hostSource.slice(hostSource.indexOf("<GateLiberacaoChecklist"));
  assert.equal(hostSource.split("<FotosSaidaPanel").length - 1, 1, "fotos no painel, uma vez");
  assert.doesNotMatch(gateSource, /foto/i, "a lista de pré-condições não conhece as fotos");
  assert.doesNotMatch(gateUse.slice(0, gateUse.indexOf("/>")), /foto/i, "e não as recebe");
});

test("sem a permissão da tela, o painel não monta nem chama o GET das fotos", async () => {
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ inspection: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const container = document.createElement("div") as unknown as MiniDomElement;
  (document.body as unknown as MiniDomElement).appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => {
      root.render(<FotosSaidaPanel processId="process-1" context={{ permissions: ["impound:read"] }} />);
    });
    assert.doesNotMatch(text(container), /Fotos de saída/);
    assert.deepEqual(requests, [], "o GET da vistoria não é chamado sem a permissão da superfície");
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("a aparência B mantém cada linha em 44 px, com reticências e tooltip completo", () => {
  const longLabel = "Lateral traseira direita com descrição extensa para conferir a saída";
  const rows = groupExitPhotos(inspection()).map((row, index) => index === 0
    ? { ...row, position: { ...row.position, label: longLabel } }
    : row);
  const html = renderToString(<FotosSaidaPanelView appearance="B" state={state({ rows })} handlers={handlers} />);
  assert.match(html, /data-appearance-b-row="true"/);
  // Os 44 px moram na classe do botão da linha, na folha das telas.
  const css = readFileSync(new URL("../src/styles/ondas-web.css", import.meta.url), "utf8");
  assert.match(html, /<button type="button" class="ondas-fotossaidapanel-6"/);
  assert.match(css, /\.ondas-fotossaidapanel-6 \{[^}]*[\s;]height: 44px;[^}]*max-height: 44px;/);
  assert.match(html, /white-space:nowrap/);
  assert.match(html, /text-overflow:ellipsis/);
  assert.match(html, new RegExp(`title="${longLabel} · 1 foto`));
});

test("os estados loading/vazio/erro cobrem o painel", async () => {
  const loading = renderToString(<FotosSaidaPanelView appearance="A" state={state({ status: "loading", rows: [] })} handlers={handlers} />);
  const empty = renderToString(<FotosSaidaPanelView appearance="B" state={state({ rows: groupExitPhotos(inspection([])) })} handlers={handlers} />);
  const error = renderToString(<FotosSaidaPanelView appearance="C" state={state({ status: "error", rows: [], actionError: "Falha de rede" })} handlers={handlers} />);
  const pending = new File(["foto"], "saida.jpg", { type: "image/jpeg" });
  const stale = renderToString(<FotosSaidaPanelView appearance="C" state={state({ stale: true, actionError: "Falha ao enviar", pendingFile: pending })} handlers={handlers} />);

  assert.match(loading, /aria-busy="true"/);
  assert.match(empty, /Nenhuma foto de saída registrada/);
  assert.match(error, /Não foi possível carregar as fotos de saída/);
  assert.match(stale, /Dados desatualizados/);
  assert.match(stale, /Falha ao enviar/);
  assert.match(stale, /saida\.jpg/, "o arquivo escolhido continua disponível após a falha");
  assert.match(stale, /data-aparencia="C"/);
  for (const appearance of ["A", "B", "C"] as const) {
    assert.match(renderToString(<FotosSaidaPanelView appearance={appearance} state={state()} handlers={handlers} />), new RegExp(`data-aparencia="${appearance}"`));
  }

  const failed = await submitExitPhoto({}, "process-1", "FRONT", pending, async () => {
    throw new Error("Falha ao enviar");
  });
  assert.equal(failed.error, "Falha ao enviar");
  assert.equal(failed.pendingFile, pending, "o handler preserva o arquivo escolhido quando o envio falha");
});
