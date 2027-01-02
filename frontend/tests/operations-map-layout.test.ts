import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";


// Layout do Mapa Operacional: palco do tamanho da tela, caixas móveis sobre o mapa, legenda no rodapé
// (fora do palco), savenote e dica da legenda. O modelo J-MAPAS-6 (page-heading + SummaryCards + Filters + rails
// esquerda/direita + faixa de detalhe) MORREU por decisão do dono (D-MAPA-PIXEL).

const SRC = new URL("../src/modules/operations/map/", import.meta.url);
const CSS = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");
const PAGE = readFileSync(fileURLToPath(new URL("pages/OperationsMapPage.tsx", SRC)), "utf8");

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = CSS.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `regra CSS não encontrada: ${selector}`);
  return match![1];
}

// 1 — stage full-viewport: position relative + isolation + altura por viewport; o mapa é absolute inset 0.
test("stage é full-viewport (relative/isolate/altura por vh) e o slot do mapa cobre inset:0", () => {
  const stage = ruleBody(".opmap-stage");
  assert.match(stage, /position:\s*relative/);
  assert.match(stage, /isolation:\s*isolate/);
  assert.match(stage, /flex:\s*1 1 auto/);
  const mapSlot = ruleBody(".opmap-stage__map");
  assert.match(mapSlot, /position:\s*absolute/);
  assert.match(mapSlot, /inset:\s*0/);
});

// 2 — as caixas são irmãs do contêiner do mapa (arrastar a caixa nunca arrasta o mapa); a legenda fica fora do palco.
test("caixas fora do contêiner do mapa, barra no cabeçalho e legenda depois do palco", () => {
  const stageStart = PAGE.indexOf('className="opmap-stage"');
  const mapStart = PAGE.indexOf('className="opmap-stage__map"', stageStart);
  const mapEnd = PAGE.indexOf("</div>", mapStart);
  const stageEnd = PAGE.indexOf("</main>");
  assert.ok(mapStart > 0 && mapEnd > mapStart);
  assert.doesNotMatch(PAGE.slice(mapStart, mapEnd), /FloatingBox/);
  for (const id of ["recebidas", "atendimento", "tecnicos", "veiculos"]) {
    const at = PAGE.indexOf(`id="${id}"`, mapEnd);
    assert.ok(at > mapEnd && at < stageEnd, `caixa ${id} fora do palco`);
  }
  assert.ok(PAGE.indexOf("<FloatingBoxBar") < stageStart);
  assert.ok(PAGE.indexOf("<OperationsMapLegendFooter") > stageEnd);
});

// 3 — a caixa usa superfície, borda e sombra da biblioteca; o corpo rola e o cabeçalho é a única área de arrasto.
test("caixa .opmap-box: tokens da biblioteca, corpo rolável e touch-action só no cabeçalho", () => {
  const box = ruleBody(".opmap-box");
  assert.match(box, /background:\s*var\(--surface-panel\)/);
  assert.match(box, /border:\s*1px solid var\(--border-strong\)/);
  assert.match(box, /box-shadow:\s*var\(--shadow-overlay\)/);
  assert.match(ruleBody(".opmap-box__head"), /touch-action:\s*none/);
  assert.doesNotMatch(box, /touch-action/);
  assert.match(ruleBody(".opmap-box__body"), /overflow-y:\s*auto/);
});

// 4 — contador da caixa.
test("contador .opmap-cnt em pílula azul", () => {
  const cnt = ruleBody(".opmap-cnt");
  assert.match(cnt, /color:\s*var\(--color-status-info\)/);
  assert.match(cnt, /border-radius:\s*99px/);
});

// 5 — gating §2/RBAC: sem work_orders:read as caixas de chamado e seus botões não existem.
test("sem work_orders:read as caixas de chamado e os botões da barra não aparecem", () => {
  assert.match(PAGE, /\{canReadWorkOrders \? \(\s*<>\s*<FloatingBox\s*id="recebidas"/);
  assert.match(PAGE, /\.\.\.\(canReadWorkOrders \? \[/);
});

// 8 — card de OS verbatim: borda-esquerda 3px por prioridade, radius 9, bg, seleção com anel azul.
test("card .opmap-os: border-left 3px por prioridade, radius 9, seleção box-shadow azul, dragging .45", () => {
  const os = ruleBody(".opmap-os");
  assert.match(os, /border-left:\s*3px solid/);
  assert.match(os, /border-radius:\s*9px/);
  assert.match(os, /background:\s*var\(--surface-panel-muted\)/);
  assert.match(CSS, /\.opmap-os\.p-urgente\s*\{\s*border-left-color:\s*var\(--color-status-danger\)/);
  assert.match(CSS, /\.opmap-os\.p-media\s*\{\s*border-left-color:\s*var\(--color-status-info\)/);
  const sel = ruleBody(".opmap-os.sel");
  assert.match(sel, /box-shadow:\s*0 0 0 1px var\(--color-status-info\)/);
  assert.match(sel, /background:\s*color-mix\(in srgb, var\(--color-status-info\) 18%, transparent\)/);
  assert.match(ruleBody(".opmap-os.dragging"), /opacity:\s*0\.45/);
});

// 9 — savenote verbatim (verde, top 48/right 344, fade) + hint da legenda verbatim.
test("savenote '✓ Visão do mapa salva' (embaixo, longe dos avisos; cores verbatim) e hint 'Esc limpa a seleção · arraste…'", () => {
  const savenote = ruleBody(".opmap-savenote");
  assert.match(savenote, /bottom:\s*28px/);
  assert.match(savenote, /right:\s*160px/);
  assert.match(savenote, /background:\s*color-mix\(in srgb, var\(--color-status-success\) 16%, transparent\)/);
  assert.match(savenote, /color:\s*var\(--color-status-success\)/);
  assert.match(PAGE, /✓ Visão do mapa salva/);
  const legendFooterSrc = readFileSync(
    fileURLToPath(new URL("components/OperationsMapLegendFooter.tsx", SRC)),
    "utf8",
  );
  assert.match(legendFooterSrc, /Esc limpa a seleção · arraste uma OS até um técnico para alocar/);
});

// 10 — a PÁGINA supersede o modelo antigo: sem page-heading/SummaryCards/Filters/Stage/rails; monta
//      stage + chips + stack + legenda-filtro + popover + toast; deep-link ?workOrderId preservado.
test("página: modelo antigo removido (heading/SummaryCards/Filters/Stage) e composição nova completa", () => {
  for (const dead of [
    "OperationsMapSummaryCards",
    "OperationsMapFilters",
    "OperationsMapStage",
    "OperationsOperatorDetailPanel",
    "OperationsWorkOrderPinPanel",
    "OperationsWorkOrdersWithoutLocationPanel",
    "OperationsCallAllocationPopup",
    "OperationsTechnicianAllocationPopup",
    "page-heading",
  ]) {
    assert.ok(!PAGE.includes(dead), `resíduo do modelo antigo na página: ${dead}`);
  }
  for (const alive of [
    "FloatingBoxBar",
    "FloatingBox",
    "OperationsMapLegendFooter",
    "OperationsTechnicianDetailPopover",
    "OperationsAllocationToast",
    "OperationsDispatchBox",
    "OperationsVehiclesList",
    "OperationsTechnicianWindow",
    "useNewWorkOrderAlert",
    "useLegendFilter",
    "useMapViewMemory",
    "workOrderId",
    "opmap-stage",
  ]) {
    assert.ok(PAGE.includes(alive), `composição nova ausente na página: ${alive}`);
  }
});

// 11 — preservação Ω1/M-5: SSE/poll (useOperationsMap), alerta de OS nova e estados obrigatórios.
test("página preserva useOperationsMap + useNewWorkOrderAlert + estados (skeleton/empty/erro §7)", () => {
  for (const marker of [
    "useOperationsMap",
    "useNewWorkOrderAlert",
    "Skeleton",
    "EmptyState",
    "Nenhum técnico ou chamado no mapa",
    "Tentar novamente", // banner honesto de erro (só quando o carregamento falha)
  ]) {
    // PR-2: o guard do retry lia o arquivo de CHIPS — que o dono mandou desmontar. Lê a PÁGINA,
    // que é quem realmente renderiza o banner de erro; guard sobre arquivo não-renderizado mente.
    assert.ok(PAGE.includes(marker), `marcador de preservação ausente: ${marker}`);
  }
});

// 12 — CSS antigo do modelo J-MAPAS-6 saiu de cena (sem regras órfãs de rails/kpis/alloc).
test("CSS: classes do modelo antigo (rails/kpis/filters/alloc/detail) não existem mais", () => {
  for (const dead of [
    ".operations-map-rail {",
    ".operations-map-kpis {",
    ".operations-map-filters {",
    ".operations-alloc-dialog {",
    ".operations-map-stage {",
    ".operations-operator-detail {",
    ".operations-calls-list {",
  ]) {
    assert.ok(!CSS.includes(dead), `regra morta ainda no CSS: ${dead}`);
  }
});

// T-25 — o que o mapa já fazia não some com as caixas.
test("o que já existia no mapa continua", () => {
  assert.match(PAGE, /nextParams\.delete\("workOrderId"\);/);
  for (const alive of ["useNewWorkOrderAlert", "viewMemory.handleMoveEnd", "viewMemory.initialView", "useLegendFilter", "OperationsAllocationToast", "routes={routes}", "panTarget={panTarget}", "maintenanceVehicleIds", "insuredVehicleIds"]) {
    assert.ok(PAGE.includes(alive), `sumiu do mapa: ${alive}`);
  }
});
