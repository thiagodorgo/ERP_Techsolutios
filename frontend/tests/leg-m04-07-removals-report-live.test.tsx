import assert from "node:assert/strict";
import test from "node:test";

import { all, button, calls, field, json, mount, plain, press, refuse, rows, settle, type, uuid, type Call, type Respond } from "./helpers/finance-live";

// B-LEG-M04-07 (07f) — Remoções e guarda: filtro de órgão e pátio no servidor, por organização.
const { RemovalsPage } = await import("../src/modules/process-reports/pages/RemovalsPage");

const URL_PAGE = "/relatorios/remocoes";
const PERMISSIONS = ["reports:read", "reports:export"];
const ORGAO = uuid(71);
const YARD = uuid(72);
const scopes = { data: { organizationWide: true, branches: [], yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }], authorities: [{ id: ORGAO, label: "Polícia Rodoviária", kind: "AUTORIDADE" }] } };
const line = (id: string, plate: string) => ({ id, plate, brand: "Fiat", model: "Uno", drv: "1", ownerName: "Dono", status: "Em pátio", yardName: "Pátio Norte", enteredAt: "2026-12-01", exitedAt: null, driverName: "Condutor", uopName: "UOP" });
const report = (plate: string, totalVehicles: number) => json(200, { items: [line(uuid(81), plate)], pagination: { limit: 50, offset: 0, total: 1 }, totalVehicles });
const removals = () => calls.filter((call) => call.path === "/reports/removals");
const server = (over: Respond = () => null): Respond => (call) => over(call) ?? (call.path === "/reports/scopes" ? json(200, scopes) : call.path === "/reports/removals" ? (call.query.get("profile_id") ? report("ORG1A11", 37) : report("ABC1D23", 412)) : null);
const total = (container: Parameters<typeof plain>[0]) => all(container, "button").find((el) => /Total de veículos/.test(el.getAttribute("aria-label") ?? ""));

test("07f remoções preservam filtro organização órgão e totais", async () => {
  const { container, unmount } = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: server() });
  assert.equal(removals()[0].query.get("profile_id"), null);
  assert.match(plain(total(container)!), /412/);
  await press(button(container, "Filtrar"));
  await type(field(container, "profileId"), ORGAO);
  assert.equal(removals().at(-1)?.query.get("profile_id"), ORGAO);
  assert.equal(removals().at(-1)?.query.get("offset"), "0");
  assert.match(plain(total(container)!), /37/, "o total é o do servidor, não o das linhas");
  assert.match(plain(container), /ORG1A11/);
  assert.match(plain(container), /Órgão: Polícia Rodoviária/);
  await type(field(container, "yardId"), YARD);
  const both = removals().at(-1)!.query;
  assert.deepEqual([both.get("profile_id"), both.get("yard_id")], [ORGAO, YARD]);
  assert.ok(both.get("from") && both.get("to"));

  await press(all(container, "button").find((el) => /^\s*Exportar · 37 linhas/.test(plain(el))));
  await press(all(container, "button").find((el) => /CSV/.test(plain(el))));
  const file = calls.find((call) => call.path === "/reports/removals/export");
  assert.deepEqual([file?.query.get("profile_id"), file?.query.get("yard_id")], [ORGAO, YARD], "o arquivo leva o mesmo recorte");

  await press(button(container, "Limpar filtros"));
  assert.deepEqual([removals().at(-1)?.query.get("profile_id"), removals().at(-1)?.query.get("yard_id")], [null, null]);
  assert.match(plain(total(container)!), /412/);
  await unmount();

  const other = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, tenantId: "org-outra", respond: server() });
  assert.equal(removals()[0].query.get("profile_id"), null, "o filtro de uma organização não passa para a outra");
  await other.unmount();
});

test("07f trocar de órgão tira a lista anterior; atraso e falha nunca aparecem como do órgão novo", async () => {
  let release: (response: Response) => void = () => undefined;
  const slow = (call: Call) => (call.path === "/reports/removals" && call.query.get("profile_id") ? new Promise<Response>((resolve) => { release = resolve; }) : null);
  const late = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: server(slow) });
  await press(button(late.container, "Filtrar"));
  await type(field(late.container, "profileId"), ORGAO);
  assert.equal(rows(late.container).length, 0);
  assert.doesNotMatch(plain(total(late.container)!), /412|\b0\b/);
  await type(field(late.container, "profileId"), "");
  release(report("ORG1A11", 37));
  await settle();
  assert.match(plain(late.container), /ABC1D23/);
  assert.doesNotMatch(plain(late.container), /ORG1A11/);
  await late.unmount();

  const failed = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: server((call) => (call.path === "/reports/removals" && call.query.get("profile_id") ? refuse(500, "internal") : null)) });
  await press(button(failed.container, "Filtrar"));
  await type(field(failed.container, "profileId"), ORGAO);
  assert.match(plain(failed.container), /Não foi possível carregar o relatório/);
  assert.doesNotMatch(plain(failed.container), /ABC1D23/);
  await failed.unmount();
});

test("07f a lista de órgãos: falha visível com nova tentativa, e quem não a lê não a consulta", async () => {
  let broken = true;
  const { container, unmount } = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: server((call) => (call.path === "/reports/scopes" && broken ? refuse(500, "internal") : null)) });
  await press(button(container, "Filtrar"));
  assert.match(plain(container), /Não foi possível carregar os órgãos e os pátios/);
  broken = false;
  await press(button(container, "Tentar novamente"));
  assert.ok(field(container, "profileId"));
  await unmount();

  const legacy = await mount(RemovalsPage, { url: URL_PAGE, permissions: ["reports:yard_removals"], respond: server() });
  await press(button(legacy.container, "Filtrar"));
  assert.equal(calls.some((call) => call.path === "/reports/scopes"), false);
  assert.equal(field(legacy.container, "profileId"), undefined);
  assert.match(plain(legacy.container), /ABC1D23/);
  await legacy.unmount();
});
