import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToString } from "react-dom/server";
import { NovoProcessoModal } from "../src/modules/patios/processes/components/NovoProcessoModal";
import { EditarProcessoModal } from "../src/modules/patios/processes/components/EditarProcessoModal";
import type { ProcessDetail } from "../src/modules/patios/processes/processes.types";

const context = {};
const process = { id: "p", status: "RECEPTION", vehicleTypeId: "type" } as ProcessDetail;
const edit = (p: ProcessDetail) => renderToString(<EditarProcessoModal process={p} context={context} onClose={() => {}} onSaved={() => {}} />);

test("editar: tipo existente não oferece opção vazia; legado oferece escolha", () => {
  assert.doesNotMatch(edit(process), /Sem tipo definido|Escolha o tipo/);
  assert.match(edit({ ...process, vehicleTypeId: null }), /Escolha o tipo/);
});

test("formulários alinham campos ao topo", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\.work-order-form-grid\s*\{[^}]*align-items:\s*start\s*;/);
  // A grade dos processos vem depois no arquivo e não pode desfazer o alinhamento.
  assert.match(css, /\.process-form-grid,\s*\.process-address\s*\{[^}]*align-items:\s*start\s*;/);
  const novo = renderToString(<NovoProcessoModal context={context} onClose={() => {}} onCreated={() => {}} />);
  assert.equal(/class="work-order-form-grid process-form-grid"/.test(novo), true);
  assert.equal(/class="work-order-form-grid process-form-grid"/.test(edit(process)), true);
});
