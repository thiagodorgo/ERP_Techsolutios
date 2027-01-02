import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { resolveMapTechnicianName } from "../src/modules/operations/map/map-calls.logic";
import { OperationsDispatchBox, type OperationsDispatchBoxProps } from "../src/modules/operations/map/components/OperationsDispatchBox";
import { OperationsIncomingCallsList } from "../src/modules/operations/map/components/OperationsIncomingCallsList";
import { OperationsInServiceList } from "../src/modules/operations/map/components/OperationsInServiceList";
import { OperationsOperatorList } from "../src/modules/operations/map/components/OperationsOperatorList";
import { OperationsVehiclesList } from "../src/modules/operations/map/components/OperationsVehiclesList";

const PAGE = readFileSync(fileURLToPath(new URL("../src/modules/operations/map/pages/OperationsMapPage.tsx", import.meta.url)), "utf8");
const noop = () => {};
const box = (patch: Partial<OperationsDispatchBoxProps>) => renderToString(createElement(OperationsDispatchBox, {
  technicians: [], vehicles: [], canDispatch: false, permissions: { changeStatus: false, cancel: false, reassign: false, create: false },
  onRequestDispatch: noop, onAction: noop, ...patch,
}));
const call = { id: "w1", code: "OS-1", workOrderId: "w1" } as OperationsDispatchBoxProps["call"];

test("T-24 estados das cinco caixas e nome do técnico: vazio", () => {
  assert.match(renderToString(createElement(OperationsIncomingCallsList, { calls: [], onSelect: noop })), /Nenhum chamado/);
  assert.match(renderToString(createElement(OperationsInServiceList, { calls: [], onSelect: noop })), /Nenhum atendimento/);
  assert.match(renderToString(createElement(OperationsOperatorList, { locations: [], onOpenDetail: noop })), /Nenhum técnico/);
  assert.match(renderToString(createElement(OperationsVehiclesList, { state: { items: [], status: "ready", reload: noop }, onOpen: noop })), /Nenhum veículo/);
  assert.match(box({}), /Nenhum chamado selecionado/);
});

test("T-24 estados das cinco caixas: carregando, erro com tentar de novo, sem permissão e desatualizado", () => {
  const vehicles = (status: "loading" | "error" | "forbidden", items: never[] = []) =>
    renderToString(createElement(OperationsVehiclesList, { state: { items, status, reload: noop }, onOpen: noop }));
  assert.match(vehicles("loading"), /Carregando veículos/);
  assert.match(vehicles("error"), /Não foi possível carregar os veículos[\s\S]*Tentar novamente/);
  assert.match(vehicles("forbidden"), /Acesso aos veículos não permitido/);
  assert.match(box({ call, refused: true }), /não permite ver este despacho/);
  assert.match(box({ call, dispatchesKnown: false, onRetry: noop }), /Não foi possível conferir o despacho[\s\S]*Tentar novamente/);

  // Recebidas e Atendimento: o carregamento, o erro e o aviso de atraso são decididos pela página.
  assert.equal(PAGE.match(/loading && !calls\.length \? <Skeleton/g)?.length, 2);
  assert.equal(PAGE.match(/callsWarning\(callGroups\.(received|inService)\.length\)/g)?.length, 2);
  assert.match(PAGE, /Não foi possível consultar os chamados\.<\/p>\s*<Button[^>]*onClick=\{\(\) => void refresh\(\)\}>Tentar novamente/);
  assert.match(PAGE, /ordersUnknown \? <div className="opmap-box__stale"><StaleDataBanner /);
  // Técnicos: esqueleto, erro com repetição e, sem a permissão, a tela diz que não permite.
  assert.match(PAGE, /panelSkeleton \? \(\s*<Skeleton/);
  assert.match(PAGE, /Não foi possível carregar os técnicos\.<\/p>\s*<Button[^\n]*>Tentar novamente/);
  assert.match(PAGE, /tone="forbidden" title="Acesso não permitido"/);
  assert.match(PAGE, /<StaleDataBanner /);
  assert.match(PAGE, /canReadWorkOrders \? \(/);
});

test("T-24 nome do técnico: o cadastro de quem despacha completa a posição; só na falta real sai o aviso", () => {
  const options = new Map([["u1", "Técnico Exemplo"]]);
  assert.equal(resolveMapTechnicianName("u1", [], options), "Técnico Exemplo");
  assert.equal(resolveMapTechnicianName("u2", [], options), "Nome indisponível");
});
