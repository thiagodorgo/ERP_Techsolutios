import assert from "node:assert/strict";
import test from "node:test";

import { act, button, callsTo, current, day, find, idle, line, mountPage, movement, NOW, ok, plain, press, refusal, rows, type, YARD_ID } from "./helpers/caixa-page";
import { propsOf } from "./helpers/mini-dom";

const SOUTH = "66666666-6666-4666-8666-666666666666";
const PERSON = "77777777-7777-4777-8777-777777777777";
const CLOSED = "88888888-8888-4888-8888-888888888888";
const close = {
  id: CLOSED, yardId: SOUTH, yardName: "Pátio Sul", accountName: "Conta antiga",
  openedAt: NOW, closedAt: NOW, openedBy: "Atendente Sul", closedBy: "Operadora Sul",
  opening: "152.00", received: "311.13", otherInflow: "12.50", otherOutflow: "5.30",
  expected: "470.33", counted: "461.00", difference: "-9.33",
  differenceJustification: "Troco informado na conferência", previousCounted: "151.00",
  review: null, // F4: o servidor devolve a marca da conferência em toda linha do histórico
};
const northClose = { ...close, id: "99999999-9999-4999-8999-999999999999", yardId: YARD_ID, yardName: "Pátio Norte", closedBy: "Operadora Norte" };
const historyPath = "GET /yard-cash-sessions/history";
const movementsPath = "GET /yard-cash-sessions/movements";
const detailPath = `GET /yard-cash-sessions/${CLOSED}`;
const people = [{ id: PERSON, name: "Operadora Sul" }];
const toReview = { count: 1, short: "9.33", over: "0.00" };
const TODAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(NOW));
const todayReport = () => ({ ...day(), day: TODAY });

test("F2 parte 2: o pátio escolhido recorta o histórico e o movimento, com totais e detalhe do servidor", async () => {
  const { container, unmount } = await mountPage({ routes: {
    "GET /yard-cash-sessions": () => ok([line(), line({ yardId: SOUTH, yardName: "Pátio Sul", current: current({ expected: "710.21" }) })]),
    [historyPath]: ({ query }) => {
      const yard = query.get("yard_id");
      return ok({ total: yard === SOUTH ? 21 : 2, people, toReview, items: yard === SOUTH ? [close] : [northClose, close] });
    },
    [movementsPath]: ({ query }) => query.get("yard_id") === SOUTH
      ? ok({ ...day([movement({ yardId: SOUTH, amount: "10.00" })]), totals: { received: "901.22", byMethod: { ...day().totals.byMethod, cash: "132.33" } } })
      : ok(day()),
    [detailPath]: () => ok({ ...close, receiptTotal: 1, receipts: [{ amount: "-5.30", occurredAt: NOW, receivedBy: null, origin: "other_out", postClosure: false }] }),
  } });
  try {
    await press(button(container, /^Pátio por pátio$/), "Pátio por pátio");
    const south = rows(container).find((row) => plain(row).includes("Pátio Sul"));
    assert.match(plain(south!), /901,22.*132,33.*710,21/);
    await act(async () => (propsOf(south!).onKeyDown as (event: unknown) => void)({
      key: "Enter", target: south, currentTarget: south, preventDefault() {}, stopPropagation() {},
    }));
    await press(button(container, /^Ver só este pátio$/), "Ver só este pátio");
    await press(button(container, /^Caixas anteriores$/), "Caixas anteriores");
    assert.equal(callsTo(historyPath).at(-1)?.query.get("yard_id"), SOUTH);
    assert.equal(callsTo(movementsPath).at(-1)?.query.get("yard_id"), SOUTH);
    assert.doesNotMatch(plain(container), /Operadora Norte/);
    assert.match(plain(container), /Faltou R\$ 9,33/);

    await type(container, "periodo-caixa", "7");
    await idle();
    const week = callsTo(historyPath).at(-1)?.query;
    assert.equal(week?.get("to"), TODAY);
    assert.equal(Date.parse(week!.get("to")!) - Date.parse(week!.get("from")!), 6 * 86_400_000);
    await type(container, "periodo-caixa", "custom");
    await type(container, "historico-de", "2025-01-01");
    await type(container, "historico-ate", "2026-01-02");
    const apply = () => {
      const form = find(container, "form", () => true)!;
      (propsOf(form).onSubmit as (event: { preventDefault: () => void }) => void)({ preventDefault() {} });
    };
    await act(async () => apply());
    assert.match(plain(container), /período de até 366 dias/);
    assert.equal(callsTo(historyPath).at(-1)?.query.get("to"), TODAY);
    await type(container, "historico-de", "2025-12-01");
    await act(async () => apply());
    await idle();
    assert.equal(callsTo(historyPath).at(-1)?.query.get("from"), "2025-12-01");
    assert.equal(callsTo(historyPath).at(-1)?.query.get("to"), "2026-01-02");
    await type(container, "pessoa-caixa", PERSON);
    await idle();
    assert.equal(callsTo(historyPath).at(-1)?.query.get("person_id"), PERSON);
    await press(button(container, /Só com diferença a conferir/), "Só com diferença a conferir");
    assert.equal(callsTo(historyPath).at(-1)?.query.get("only"), "to_review");
    await press(button(container, /^Próxima$/), "Próxima página do histórico");
    assert.equal(callsTo(historyPath).at(-1)?.query.get("offset"), "20");

    await press(rows(container)[0], "fechamento do Pátio Sul");
    for (const value of ["152,00", "311,13", "12,50", "5,30", "470,33", "461,00", "151,00", "Troco informado na conferência"]) {
      assert.ok(plain(container).includes(value), value);
    }
    await press(button(container, /Ver as entradas e saídas deste caixa/), "Entradas e saídas");
    assert.equal(callsTo(detailPath).length, 1);
    assert.match(plain(container), /Outra saída.*5,30/);
  } finally {
    await unmount();
  }
});

test("Conserto J2-1 · CA-06: atualização do histórico que falha mantém o resumo com aviso de desatualizado e tenta de novo só a leitura", async () => {
  const toReviewAntigo = { count: 2, short: "999.00", over: "0.00" };
  let failed = false;
  const original = window.setInterval;
  let tick: (() => void) | undefined;
  (window as unknown as { setInterval: unknown }).setInterval = (callback: () => void, delay?: number) => {
    if (delay === 30_000) tick = callback;
    return original.call(window, callback, delay);
  };
  let unmount: (() => Promise<void>) | undefined;
  try {
    const view = await mountPage({ routes: {
      [historyPath]: () => (failed ? refusal(500, "history_failure") : ok({ total: 0, items: [], people: [], toReview: toReviewAntigo })),
      [movementsPath]: () => ok(todayReport()),
    } });
    unmount = view.unmount;
    assert.match(plain(view.container), /Diferenças a conferir.*Faltou R\$ 999,00/);
    assert.equal(typeof tick, "function", "a auto-atualização de 30 s ficou registrada");
    const before = callsTo(historyPath).length;
    failed = true;
    await act(async () => tick!());
    await idle();
    assert.equal(callsTo(historyPath).length, before + 1, "a atualização em segundo plano repetiu a leitura do histórico");
    const said = plain(view.container);
    assert.match(said, /EXE1A11/, "o movimento do dia continua visível durante a falha do histórico");
    assert.match(said, /Dados desatualizados — última atualização às \d{2}:\d{2}/, "o resumo em cache avisa que está desatualizado, com a hora da última leitura boa");
    assert.match(said, /Diferenças a conferir.{0,45}Faltou R\$ 999,00/, "o cartão mantém o valor da última leitura boa");
    // A faixa repete SÓ a leitura do histórico: o movimento do dia não é relido pelo retry (o tick de 30 s é outra coisa).
    const reads = callsTo(movementsPath).length;
    await press(button(view.container, /^Tentar novamente$/), "tentar de novo só o histórico");
    assert.equal(callsTo(historyPath).length, before + 2, "a faixa repete apenas a leitura do histórico");
    assert.equal(callsTo(movementsPath).length, reads, "a faixa não relê o movimento do dia");
  } finally {
    (window as unknown as { setInterval: unknown }).setInterval = original;
    await unmount?.();
  }
});

test("J2-1/J2-2 · CA-06/07: após recusa, o resumo só volta com uma leitura bem-sucedida", async () => {
  for (const status of [401, 403] as const) {
    const toReviewAntigo = { count: 2, short: "999.00", over: "0.00" };
    let response = 200;
    const original = window.setInterval;
    let tick: (() => void) | undefined;
    (window as unknown as { setInterval: unknown }).setInterval = (callback: () => void, delay?: number) => {
      if (delay === 30_000) tick = callback;
      return original.call(window, callback, delay);
    };
    let unmount: (() => Promise<void>) | undefined;
    try {
      const view = await mountPage({ routes: {
        [historyPath]: () => {
          if (response === 0) return "offline";
          if (response !== 200) return refusal(response, response === 401 ? "unauthorized" : "forbidden");
          return ok({ total: 0, items: [], people: [], toReview: toReviewAntigo });
        },
        [movementsPath]: () => ok(todayReport()),
        // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
        "POST /auth/refresh": () => refusal(401, "unauthorized"),
      } });
      unmount = view.unmount;
      assert.match(plain(view.container), /Faltou R\$ 999,00/);
      response = status;
      await act(async () => tick!());
      await idle();
      const said = plain(view.container);
      assert.ok(!said.includes("999,00"), `${status}: o resumo recusado sai da tela`);
      assert.doesNotMatch(said, /Dados desatualizados/, `${status}: recusa não é resumo desatualizado`);
      if (status === 403) {
        assert.match(said, /EXE1A11/, "403: o movimento do dia continua visível");
        await press(button(view.container, /^Caixas anteriores$/), "Caixas anteriores");
        response = 0;
        await act(async () => tick!());
        await idle();
        assert.doesNotMatch(plain(view.container), /999,00|Dados desatualizados/, "a falha de rede após 403 mantém o resumo oculto");
        assert.match(plain(view.container), /Acesso ao histórico não permitido/);

        response = 200;
        await act(async () => tick!());
        await idle();
        assert.match(plain(view.container), /Faltou R\$ 999,00/, "uma nova resposta 200 traz de volta o resumo");
        assert.doesNotMatch(plain(view.container), /Acesso ao histórico não permitido/);
      }
      // No 401 o cliente limpa a sessão e a página inteira sai do ar (deslogue limpo); o resumo some junto, que é o exigido.
    } finally {
      (window as unknown as { setInterval: unknown }).setInterval = original;
      await unmount?.();
    }
  }
});

test("CA-06: falha ao trocar o período sinaliza o resumo em cache e repete só o histórico", async () => {
  const view = await mountPage({ url: "/patios/caixa?aba=anteriores", routes: {
    [historyPath]: ({ query }) => query.has("from")
      ? refusal(500, "history_failure")
      : ok({ total: 1, items: [close], people, toReview }),
    [movementsPath]: () => ok(todayReport()),
  } });
  try {
    assert.match(plain(view.container), /Atendente Sul/);
    await type(view.container, "periodo-caixa", "7");
    await idle();
    assert.match(plain(view.container), /Diferenças a conferir.*Faltou R\$ 9,33/);
    assert.match(plain(view.container), /Dados desatualizados — última atualização às \d{2}:\d{2}/);
    assert.match(plain(view.container), /Não foi possível carregar os caixas anteriores.*EXE1A11/);
    assert.doesNotMatch(plain(view.container), /Atendente Sul/);
    const historyReads = callsTo(historyPath).length;
    const dayReads = callsTo(movementsPath).length;
    const from = callsTo(historyPath).at(-1)?.query.get("from");
    assert.ok(from);
    await press(button(view.container, /^Tentar novamente$/), "repetir histórico pela faixa do resumo");
    assert.equal(callsTo(historyPath).length, historyReads + 1);
    assert.equal(callsTo(historyPath).at(-1)?.query.get("from"), from);
    assert.equal(callsTo(movementsPath).length, dayReads);
  } finally {
    await view.unmount();
  }
});

test("F2 parte 2: falha no histórico tem tentativa própria e mantém o movimento do dia", async () => {
  const { container, unmount } = await mountPage({ routes: {
    [historyPath]: () => refusal(500, "history_failure"),
    [movementsPath]: () => ok(todayReport()),
  } });
  try {
    assert.equal(button(container, /^Pátio por pátio$/), undefined);
    assert.match(plain(container), /EXE1A11/);
    await press(button(container, /^Caixas anteriores$/), "Caixas anteriores");
    assert.match(plain(container), /Não foi possível carregar os caixas anteriores.*EXE1A11/s);
    const reads = callsTo(movementsPath).length;
    await press(button(container, /^Tentar de novo$/), "Recarregar caixas anteriores");
    assert.equal(callsTo(historyPath).length, 2);
    assert.equal(callsTo(movementsPath).length, reads);
    await press(button(container, /^Movimento de hoje$/), "Movimento de hoje");
    assert.match(plain(container), /EXE1A11/);
  } finally {
    await unmount();
  }
});
