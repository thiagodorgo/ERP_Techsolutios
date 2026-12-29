import assert from "node:assert/strict";
import test from "node:test";

import { all, button, calls, dom, field, json, mount, plain, press, refuse, release as letGo, rows, settle, type, uuid, type Call, type Respond } from "./helpers/finance-live";
import { propsOf } from "./helpers/mini-dom";

// B-LEG-M04-07 (07f) — Remoções e guarda: filtro de órgão e pátio no servidor, por organização.
const { RemovalsPage } = await import("../src/modules/process-reports/pages/RemovalsPage");
const { ProcessMovementsPage } = await import("../src/modules/process-reports/pages/ProcessMovementsPage");
const { useReportFileActions } = await import("../src/modules/process-reports/useProcessReport");
const { createElement, useState } = await import("react");

const URL_PAGE = "/relatorios/remocoes";
const PERMISSIONS = ["reports:read", "reports:export"];
const ORGAO = uuid(71);
const YARD = uuid(72);
const scopes = { data: { organizationWide: true, branches: [], yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }], authorities: [{ id: ORGAO, label: "Polícia Rodoviária", kind: "AUTORIDADE" }] } };
const line = (id: string, plate: string) => ({ id, plate, brand: "Fiat", model: "Uno", drv: "1", ownerName: "Dono", status: "Em pátio", yardName: "Pátio Norte", enteredAt: "2026-12-01", exitedAt: null, driverName: "Condutor", uopName: "UOP" });
const report = (plate: string, totalVehicles: number) => json(200, { items: [line(uuid(81), plate)], pagination: { limit: 50, offset: 0, total: 1 }, totalVehicles });
// Só os pedidos da lista: a comparação entre delegacias pede `limit=1` no mesmo caminho.
const removals = () => calls.filter((call) => call.path === "/reports/removals" && call.query.get("limit") === "50");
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
  assert.match(plain(container), /Delegacia: Polícia Rodoviária/);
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

test("07f a lista de órgãos: falha visível com nova tentativa, e quem não a lê não vê pátio nem delegacia", async () => {
  let broken = true;
  const { container, unmount } = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: server((call) => (call.path === "/reports/scopes" && broken ? refuse(500, "internal") : null)) });
  await press(button(container, "Filtrar"));
  assert.match(plain(container), /As listas de setor, pátio e delegacia não carregaram/);
  broken = false;
  await press(button(container, "Tentar novamente"));
  assert.ok(field(container, "profileId"));
  await unmount();

  // Com só a chave das remoções o servidor manda UOP, tipo de veículo e origem, sem pátios nem delegacias.
  const legacy = await mount(RemovalsPage, { url: URL_PAGE, permissions: ["reports:yard_removals"], respond: server((call) => (call.path === "/reports/scopes" ? json(200, { data: { uops: [{ id: YARD, label: "UOP Norte", kind: "UOP" }], vehicleTypes: [], origins: [] } }) : null)) });
  await press(button(legacy.container, "Filtrar"));
  assert.ok(field(legacy.container, "uopId"));
  assert.equal(field(legacy.container, "yardId"), undefined);
  assert.equal(field(legacy.container, "profileId"), undefined);
  assert.match(plain(legacy.container), /ABC1D23/);
  await legacy.unmount();
});

const exportButton = (container: Parameters<typeof plain>[0]) => all(container, "button").find((el) => /^\s*Exportar/.test(plain(el)));

test("07f o arquivo pedido numa organização não é entregue depois da troca para outra", async () => {
  const saved: string[] = [];
  const url = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
  const before = { create: url.createObjectURL, revoke: url.revokeObjectURL };
  url.createObjectURL = () => { saved.push("arquivo"); return "blob:teste"; };
  url.revokeObjectURL = () => undefined;
  try {
    const file = () => new Response("placa", { status: 200, headers: { "content-type": "text/csv" } });
    let deliver: (response: Response) => void = () => undefined;
    const ask = async (container: Parameters<typeof plain>[0]) => {
      await press(exportButton(container));
      await press(all(container, "button").find((el) => /CSV/.test(plain(el))));
    };
    const slow = server((call) => (call.path === "/reports/removals/export" ? new Promise<Response>((resolve) => { deliver = resolve; }) : null));
    const first = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: slow });
    await ask(first.container);
    await first.unmount();
    const second = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, tenantId: "org-outra", respond: slow });
    await letGo(() => deliver(file()));
    assert.deepEqual(saved, [], "nada baixa na organização nova");
    await second.unmount();

    const same = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: slow });
    await ask(same.container);
    await letGo(() => deliver(file()));
    assert.deepEqual(saved, ["arquivo"], "sem troca, o arquivo é entregue");
    await same.unmount();
  } finally {
    url.createObjectURL = before.create;
    url.revokeObjectURL = before.revoke;
  }
});

test("07f a folha impressa é toda de um recorte só: trocar o pátio no meio cancela a impressão", async () => {
  let printed = 0;
  Object.assign(dom.doc.body, { classList: { add: () => undefined, remove: () => undefined } });
  Object.assign(window, { print: () => (printed += 1), requestAnimationFrame: (run: () => void) => (run(), 1), cancelAnimationFrame: () => undefined });
  let deliver: (response: Response) => void = () => undefined;
  const respond = server((call) => {
    if (call.path !== "/reports/removals") return null;
    if (call.query.get("limit") === "200") return new Promise<Response>((resolve) => { deliver = resolve; });
    return call.query.get("yard_id") ? report("PAT1B22", 5) : null;
  });
  const { container, unmount } = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond });
  const sheet = () => all(dom.doc.body, "section").find((el) => /^Prévia de impressão/.test(el.getAttribute("aria-label") ?? ""));
  const print = () => all(container, "button").find((el) => /^\s*Imprimir/.test(plain(el)));
  await press(button(container, "Filtrar"));
  await press(print());
  await type(field(container, "yardId"), YARD);
  await letGo(() => deliver(report("ABC1D23", 412)));
  assert.equal(sheet(), undefined, "as linhas do recorte anterior não viram folha do novo");
  assert.equal(printed, 0);
  assert.match(plain(container), /Os filtros mudaram enquanto a impressão era preparada/);

  await press(print());
  await letGo(() => deliver(report("PAT1B22", 7)));
  assert.equal(printed, 1);
  assert.match(plain(sheet()!), /Pátio: Pátio Norte.*PAT1B22.*Total de Veículos: 7/, "a folha recebe o total da leitura que forneceu suas linhas");
  await unmount();
});

test("07f mudar o período tira a lista e o total anteriores antes de imprimir", async () => {
  let hold = false;
  const respond = server((call) => (call.path === "/reports/removals" && hold ? new Promise<Response>(() => undefined) : null));
  const { container, unmount } = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond });
  hold = true;
  await type(all(container, "select")[0], "7d");
  assert.equal(rows(container).length, 0);
  assert.doesNotMatch(plain(total(container)!), /412/);
  await unmount();
});

test("07f Exportar exige as duas permissões da rota, e órgão malformado é falha", async () => {
  const legacy = await mount(RemovalsPage, { url: URL_PAGE, permissions: ["reports:yard_removals", "reports:export"], respond: server() });
  assert.equal(exportButton(legacy.container), undefined);
  await legacy.unmount();
  const odd = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond: server((call) => (call.path === "/reports/scopes" ? json(200, { data: { yards: [], authorities: [{ id: ORGAO }] } }) : null)) });
  await press(button(odd.container, "Filtrar"));
  assert.match(plain(odd.container), /As listas de setor, pátio e delegacia não carregaram/);
  await odd.unmount();
});

test("07f trocar o recorte descarta o arquivo e a folha anteriores e trava os botões até a leitura nova terminar", async () => {
  const saved: string[] = [];
  const url = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
  const before = { create: url.createObjectURL, revoke: url.revokeObjectURL };
  url.createObjectURL = () => { saved.push("arquivo"); return "blob:teste"; };
  url.revokeObjectURL = () => undefined;
  // O quadro da impressão fica pendente, como no navegador: só roda se ninguém o cancelar antes.
  const frames = new Map<number, () => void>();
  let last = 0;
  let printed = 0;
  Object.assign(dom.doc.body, { classList: { add: () => undefined, remove: () => undefined } });
  Object.assign(window, { print: () => (printed += 1), requestAnimationFrame: (run: () => void) => (frames.set(++last, run), last), cancelAnimationFrame: (id: number) => frames.delete(id) });
  const runFrames = () => { for (const [id, run] of [...frames]) { frames.delete(id); run(); } };
  try {
    let deliverFile: (response: Response) => void = () => undefined;
    let deliverList: (response: Response) => void = () => undefined;
    let hold = false;
    const respond = server((call) => {
      if (call.path === "/reports/removals/export") return new Promise<Response>((resolve) => { deliverFile = resolve; });
      if (call.path === "/reports/removals" && call.query.get("limit") === "50" && hold) return new Promise<Response>((resolve) => { deliverList = resolve; });
      return null;
    });
    const { container, unmount } = await mount(RemovalsPage, { url: URL_PAGE, permissions: PERMISSIONS, respond });
    const print = () => all(container, "button").find((el) => /^\s*(Imprimir|Preparando impressão)/.test(plain(el)))!;
    const file = () => new Response("placa", { status: 200, headers: { "content-type": "text/csv" } });
    const ask = async () => {
      await press(exportButton(container));
      await press(all(container, "button").find((el) => /CSV/.test(plain(el))));
    };
    await press(button(container, "Filtrar"));

    const changes: (() => Promise<unknown>)[] = [
      () => type(field(container, "yardId"), YARD),
      () => type(field(container, "profileId"), ORGAO),
      () => type(all(container, "select")[0], "7d"),
    ];
    for (const change of changes) {
      saved.length = 0;
      printed = 0;
      hold = false;
      await ask();
      const oldFile = deliverFile;
      await press(print());
      assert.equal(frames.size, 1, "a folha do recorte anterior está pedida");
      hold = true;
      await change();
      runFrames();
      assert.equal(printed, 0, "a folha anterior não imprime depois da troca");
      assert.equal(exportButton(container)?.hasAttribute("disabled"), true, "Exportar trava até a leitura nova");
      assert.equal(print().hasAttribute("disabled"), true, "Imprimir trava até a leitura nova");
      const asked = calls.length;
      await assert.rejects(press(print()));
      await assert.rejects(press(exportButton(container)));
      assert.equal(calls.length, asked, "o clique logo depois da troca não pede nada");
      await letGo(() => oldFile(file()));
      assert.deepEqual(saved, [], "o arquivo do recorte anterior não baixa");
      assert.match(plain(container), /Os filtros mudaram enquanto o arquivo era preparado\. Exporte de novo\./);
      await letGo(() => deliverList(report("PAT1B22", 5)));
      assert.equal(exportButton(container)?.hasAttribute("disabled"), false);
      assert.equal(print().hasAttribute("disabled"), false);
      await ask();
      await letGo(() => deliverFile(file()));
      assert.deepEqual(saved, ["arquivo"], "o arquivo do recorte novo baixa");
    }
    const sent = calls.filter((call) => call.path === "/reports/removals/export").at(-1)!.query;
    assert.deepEqual([sent.get("yard_id"), sent.get("profile_id")], [YARD, ORGAO]);
    await unmount();
  } finally {
    url.createObjectURL = before.create;
    url.revokeObjectURL = before.revoke;
  }
});

test("07f Entradas e saídas: Exportar e Imprimir esperam a leitura do período novo, e a lista anterior fica sem zeros falsos", async () => {
  let answer: (response: Response) => void = () => undefined;
  let hold = false;
  const movements = (plate: string, totalVehicles: number) => json(200, { items: [line(uuid(82), plate)], pagination: { limit: 50, offset: 0, total: 1 }, groups: { entered: totalVehicles, exited: 0, still_in_yard: 0, auction_exit: 0 }, byVehicleType: [], totalVehicles });
  const respond: Respond = (call) => (call.path !== "/reports/process-movements" ? null : hold ? new Promise<Response>((resolve) => { answer = resolve; }) : movements("ABC1D23", 412));
  const { container, unmount } = await mount(ProcessMovementsPage, { url: "/relatorios/movimentos", permissions: PERMISSIONS, respond });
  const action = (name: RegExp) => all(container, "button").find((el) => name.test(plain(el)));
  const blocked = () => [/^\s*Exportar/, /^\s*Imprimir/].map((name) => Boolean((propsOf(action(name)!) as { disabled?: boolean }).disabled));
  assert.deepEqual(blocked(), [false, false]);
  hold = true;
  await type(field(container, "Período"), "7d");
  assert.deepEqual(blocked(), [true, true], "o período já é o novo e a lista ainda é a anterior");
  assert.match(plain(container), /ABC1D23/);
  assert.match(plain(container), /412/);
  answer(movements("NEW1A11", 9));
  await settle();
  assert.deepEqual(blocked(), [false, false]);
  assert.match(plain(action(/^\s*Exportar/)!), /9 linhas/);

  // A leitura do período novo falhou: a lista do anterior sai da tela, fica o erro, e nada dela sai em arquivo ou papel.
  await type(field(container, "Período"), "month");
  answer(refuse(500, "internal"));
  await settle();
  assert.doesNotMatch(plain(container), /NEW1A11/);
  assert.match(plain(container), /Não foi possível carregar o relatório/);
  assert.deepEqual(blocked(), [true, true]);
  await unmount();
});

test("07f Entradas e saídas: Imprimir pede a mesma permissão que Exportar, no botão e na própria ação", async () => {
  const answer = () => json(200, { items: [line(uuid(82), "ABC1D23")], pagination: { limit: 50, offset: 0, total: 1 }, groups: { entered: 1, exited: 0, still_in_yard: 0, auction_exit: 0 }, byVehicleType: [], totalVehicles: 1 });
  const respond: Respond = (call) => (call.path === "/reports/process-movements" ? answer() : null);
  for (const [permissions, shown] of [[["reports:read"], false], [["reports:yard_in_out"], false], [["reports:yard_in_out", "reports:export"], false], [PERMISSIONS, true]] as const) {
    const { container, unmount } = await mount(ProcessMovementsPage, { url: "/relatorios/entradas-saidas", permissions, respond });
    assert.match(plain(container), /ABC1D23/, "a consulta segue igual");
    const seen = [/^\s*Exportar/, /^\s*Imprimir/].map((name) => all(container, "button").some((el) => name.test(plain(el))));
    assert.deepEqual(seen, [shown, shown], permissions.join("+"));
    await unmount();
  }

  // A ação chamada direto, sem passar pelo botão: sem a permissão não consulta nada; perdida no meio, não entrega a folha.
  let hold: (() => void) | null = null;
  const FILTERS = { limit: 50, offset: 0 };
  function Probe() {
    const [allowed, setAllowed] = useState(false);
    const actions = useReportFileActions("movements", FILTERS, allowed);
    return createElement("div", null,
      createElement("button", { onClick: () => setAllowed(!allowed) }, "trocar"),
      createElement("button", { onClick: () => void actions.runPrint() }, "folha"),
      createElement("button", { onClick: () => void actions.runExport("csv") }, "arquivo"),
      createElement("p", null, `folha: ${actions.printReport?.rows.length ?? "nenhuma"} ${actions.printState.error ?? ""} ${actions.exportState.error ?? ""}`));
  }
  const probe = await mount(Probe, { url: "/", respond: (call) => (call.path !== "/reports/process-movements" ? null : new Promise<Response>((resolve) => { hold = () => resolve(answer()); })) });
  const asked = () => calls.filter((call) => call.path.startsWith("/reports/")).length;
  await press(button(probe.container, "folha"));
  await press(button(probe.container, "arquivo"));
  assert.equal(asked(), 0);
  assert.match(plain(probe.container), /folha: nenhuma Seu perfil não pode gerar este arquivo\. Seu perfil não pode gerar este arquivo\./);
  await press(button(probe.container, "trocar"));
  await press(button(probe.container, "folha"));
  assert.equal(asked(), 1);
  await press(button(probe.container, "trocar"));
  await letGo(() => hold!());
  await press(button(probe.container, "trocar"));
  assert.match(plain(probe.container), /folha: nenhuma/, "a folha pedida com a permissão que acabou não aparece depois");
  await press(button(probe.container, "folha"));
  await letGo(() => hold!());
  assert.match(plain(probe.container), /folha: 1/);
  await probe.unmount();
});
