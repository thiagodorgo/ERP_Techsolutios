import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChecklistRunsPanel } from "../src/modules/patios/processes/components/ChecklistRunsPanel";
import type { ChecklistRunSummaryItem } from "../src/modules/patios/processes/processes.types";

// B-LEG-M02-04 04c — no dossiê, a vistoria de entrada e a de saída aparecem separadas pela etapa.
const run = (id: string, role: string | null): ChecklistRunSummaryItem => ({
  id, status: "completed", templateName: "Vistoria do veículo", templateVersion: 1, role,
  startedAt: "2026-12-01T12:00:00.000Z", completedAt: "2026-12-01T13:00:00.000Z",
  reopenedFromRunId: null, supersededByRunId: null, currentRunId: id, collectionJustification: null,
}) as ChecklistRunSummaryItem;

test("cada linha diz a etapa: entrada, saída, ou não informada", () => {
  const html = renderToStaticMarkup(
    React.createElement(ChecklistRunsPanel, { runs: [run("e", "custody_yard"), run("s", "custody_exit"), run("x", null)], loading: false, error: null, denied: false, onRetry: () => undefined, showStage: true }),
  );
  const rows = [...html.matchAll(/<tr id="vistoria-(\w)"[\s\S]*?<\/tr>/g)].map((match) => [match[1], match[0]]);
  assert.equal(rows.length, 3);
  assert.match(rows[0]![1]!, /Entrada no pátio/);
  assert.match(rows[1]![1]!, /Saída do pátio/);
  assert.match(rows[2]![1]!, /Não informada/);
  assert.doesNotMatch(html, /custody_/);
});
