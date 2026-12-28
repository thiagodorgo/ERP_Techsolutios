import assert from "node:assert/strict";
import test, { after } from "node:test";

import { propsOf, text } from "./helpers/mini-dom";
import { all, assertSemErroNoConsole, montar, recusa, servidor, settle, type Call } from "./helpers/pagina-viva";

// B-LEG-M10-05 (05e) — "Veículos a apresentar" e "Autorizados a transportar" (Reboques), com as páginas REAIS e a rede
// dublada. O portal da autoridade tem suíte própria: tests/b-leg-m10-05e-authority-portal-ui-contract.test.ts.
const { ApresentacoesPage } = await import("../src/modules/patios/presentations/pages/ApresentacoesPage");
const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");
after(assertSemErroNoConsole);

type Tela = Awaited<ReturnType<typeof montar>>;
const celula = (tela: Tela, key: string, pattern: RegExp) => assert.match(text(tela.row(key)!), pattern, key);

// Os prazos contradizem de propósito o relógio daqui: se a tela calculasse a situação, trocaria uma pela outra.
const obrigacao = (id: string, state: string, dueAt: string) => ({
  id, processId: `proc-${id}`, releaseId: null, dueAt, presentedAt: null, voidedAt: null, voidReason: null, state, overdue: state === "OVERDUE",
  vehicle: { plate: id.toUpperCase(), brand: "Marca", model: "Modelo", color: "Cinza" }, notification: null,
});
const APRESENTACOES = [obrigacao("ap1", "OPEN", "2020-01-01T12:00:00.000Z"), obrigacao("ap2", "OVERDUE", "2099-01-01T12:00:00.000Z")];
const apresentacoes = (call: Call) => {
  const items = APRESENTACOES.filter((item) => !call.query.get("state") || item.state === call.query.get("state"));
  return { body: { items: call.query.get("page_size") === "1" ? [] : items, total: items.length } };
};

test("T-05E-03 a situação e o texto do prazo seguem o servidor, não o relógio do computador", async () => {
  servidor((call) => (call.path.includes("presentations") ? apresentacoes(call) : null));
  const tela = await montar({ page: ApresentacoesPage, route: "/patios/apresentacoes", permissions: ["presentation:read"] });
  celula(tela, "ap1", /No prazo/);
  assert.doesNotMatch(text(tela.row("ap1")!), /vencida/i);
  celula(tela, "ap2", /Vencida/);
  assert.doesNotMatch(text(tela.row("ap2")!), /vence em/);
  await tela.press(tela.kpi("No prazo"), "No prazo");
  assert.deepEqual(tela.rowKeys(), ["ap1"], "o bloco abre a lista do servidor");
  await tela.unmount();
});

test("T-05E-03 os dias do prazo contam da hora do servidor; sem ela, a tela não conta dias", async () => {
  // Longe do relógio daqui de propósito: contado por ele, o texto seria "vence em" milhares de dias.
  const itens = [obrigacao("ap1", "OPEN", "2091-05-13T12:00:00.000Z"), obrigacao("ap2", "OVERDUE", "2091-05-08T12:00:00.000Z")];
  let headers: Record<string, string> = { date: "Thu, 10 May 2091 15:00:00 GMT" };
  servidor((call) => (call.path.includes("presentations") ? { body: { items: call.query.get("page_size") === "1" ? [] : itens, total: 2 }, headers } : null));
  const alvo = { page: ApresentacoesPage, route: "/patios/apresentacoes", permissions: ["presentation:read"] };
  const tela = await montar(alvo);
  celula(tela, "ap1", /13\/05\/2091 · vence em 3 dias/);
  celula(tela, "ap2", /08\/05\/2091 · vencida há 2 dias/);
  await tela.press(tela.row("ap1"), "linha");
  assert.match(text(tela.details()[0]!), /13\/05\/2091 · vence em 3 dias/);
  await tela.unmount();
  headers = {};
  const semHora = await montar(alvo);
  celula(semHora, "ap1", /13\/05\/2091 · no prazo/);
  celula(semHora, "ap2", /08\/05\/2091 · vencida(?! há)/);
  await semHora.unmount();
});

test("T-05E-03 prazo que virou o dia depois do cálculo do servidor aparece vencido, no texto e na situação", async () => {
  // O servidor calculou "no prazo" às 23:59 e respondeu à 00:00 do dia seguinte, em São Paulo.
  const virou = obrigacao("ap1", "OPEN", "2091-05-10T23:59:59.999-03:00");
  let date = "Fri, 11 May 2091 03:00:01 GMT";
  servidor((call) => (call.path.includes("presentations") ? { body: { items: call.query.get("page_size") === "1" ? [] : [virou], total: 1 }, headers: { date } } : null));
  const alvo = { page: ApresentacoesPage, route: "/patios/apresentacoes", permissions: ["presentation:read"] };
  const tela = await montar(alvo);
  celula(tela, "ap1", /10\/05\/2091 · vencida há 1 dia/);
  celula(tela, "ap1", /Vencida/);
  assert.doesNotMatch(text(tela.row("ap1")!), /no prazo|-1/i);
  await tela.press(tela.row("ap1"), "linha");
  assert.match(text(tela.details()[0]!), /Vencida/);
  assert.doesNotMatch(text(tela.details()[0]!), /no prazo/i);
  await tela.unmount();
  date = "Fri, 11 May 2091 02:59:59 GMT";
  const antes = await montar(alvo);
  celula(antes, "ap1", /vence hoje/);
  celula(antes, "ap1", /No prazo/);
  await antes.unmount();
});

const reboque = (id: string, plate: string, authorizationStatus: string, authorizedUntil: string | null) => ({ id, plate, kind: "RAMPA", supplierId: "forn-1", yardId: "yard-1", isActive: true, branchId: null, createdAt: "2026-09-03T12:00:00.000Z", authorizedUntil, authorizationStatus });
const REBOQUES = [
  reboque("r1", "VIG1A11", "VALID", "2031-05-20T23:59:59.999-03:00"), reboque("r2", "VEN2B22", "EXPIRED", "2026-02-10T23:59:59.999-03:00"), reboque("r3", "SEM3C33", "NONE", null),
];
const pageOf = (items: readonly unknown[], call: Call) => ({ body: { items: items.slice(0, Number(call.query.get("limit") ?? 20)), pagination: { limit: Number(call.query.get("limit") ?? 20), offset: 0, total: items.length } } });
const frota = (call: Call) => {
  const id = /^\/provider-vehicles\/([^/]+)$/.exec(call.path)?.[1];
  if (id) return { body: REBOQUES.find((item) => item.id === id) };
  if (call.path === "/provider-vehicles") return pageOf(REBOQUES.filter((item) => !call.query.get("authorization") || item.authorizationStatus.toLowerCase() === call.query.get("authorization")), call);
  if (call.path === "/suppliers") return pageOf([{ id: "forn-1", name: "Guincho Teste", isActive: true }], call);
  if (call.path === "/yards") return pageOf([{ id: "yard-1", name: "Pátio Central", active: true }], call);
  return null;
};
const TRANSPORTE = { page: ReboquesPage, route: "/cadastros/reboques", permissions: ["provider_vehicles:read"] };

test("T-05E-04 cada transportador mostra a validade e a situação na linha, e o detalhe traz fornecedor e pátio", async () => {
  servidor(frota);
  const tela = await montar(TRANSPORTE);
  celula(tela, "r1", /20\/05\/2031.*Vigente/);
  celula(tela, "r2", /10\/02\/2026.*Vencida/);
  celula(tela, "r3", /Sem autorização/);
  await tela.press(tela.row("r1"), "linha");
  assert.equal(tela.details().length, 1);
  assert.match(text(tela.details()[0]!), /Autorizado até\s*20\/05\/2031/);
  assert.match(text(tela.details()[0]!), /Fornecedor.*Pátio/);
  assert.equal(tela.button(/Renovar|Editar/), undefined, "quem só consulta não renova nem edita");
  await tela.unmount();
});

test("T-05E-04 sem permissão e com falha do servidor nenhum transportador aparece", async () => {
  servidor(() => recusa(403));
  let tela = await montar({ ...TRANSPORTE, permissions: [] });
  assert.match(tela.text(), /Acesso não permitido/i);
  assert.equal(tela.rows().length, 0);
  await tela.unmount();
  servidor((call) => (call.path.startsWith("/provider-vehicles") ? recusa(500) : frota(call)));
  tela = await montar(TRANSPORTE);
  assert.equal(tela.rows().length, 0);
  assert.doesNotMatch(tela.text(), /VIG1A11|Nenhum reboque cadastrado/);
  await tela.unmount();
});

test("T-05E-06 as duas listas abrem pelo teclado: linha com foco, Enter e Espaço, um detalhe por vez e nenhum botão na linha", async () => {
  for (const [options, reply, keys] of [
    [{ page: ApresentacoesPage, route: "/patios/apresentacoes", permissions: ["presentation:read"] }, (call: Call) => (call.path.includes("presentations") ? apresentacoes(call) : null), ["ap1", "ap2"]],
    [TRANSPORTE, frota, ["r1", "r2"]],
  ] as const) {
    servidor(reply);
    const tela = await montar(options);
    assert.equal(propsOf(tela.row(keys[0])!).tabIndex, 0);
    assert.equal(all(tela.row(keys[0])!, (el) => el.localName === "button" && !/detalhe/i.test(el.getAttribute("aria-label") ?? "")).length, 0);
    await tela.key(tela.row(keys[0]), "Enter");
    assert.equal(tela.details().length, 1);
    await tela.key(tela.row(keys[1]), " ");
    await settle();
    assert.equal(tela.details().length, 1);
    assert.equal(propsOf(tela.row(keys[1])!)["aria-expanded"], true);
    await tela.unmount();
  }
});
