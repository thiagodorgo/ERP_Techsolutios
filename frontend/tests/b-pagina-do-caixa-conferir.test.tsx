import assert from "node:assert/strict";
import test from "node:test";

import { button, callsTo, COUNTER, dialog, find, line, MANAGER, mountPage, NOW, ok, plain, press, refusal, rows, send, TECHNICAL, type, type Reply, type Server } from "./helpers/caixa-page";
import { propsOf } from "./helpers/mini-dom";

// B-PAGINA-DO-CAIXA F4 — conferir a diferença no histórico do Caixa: o gesto, a marca devolvida pelo servidor
// (autor, data e nota), a releitura do histórico e a ocultação sob as permissões e condições da rota.
// Página montada de verdade com o `fetch` como único dublê (helpers/caixa-page). Dados fictícios (repositório público).

const SOUTH = "66666666-6666-4666-8666-666666666666";
const CLOSED = "88888888-8888-4888-8888-888888888888";
const REVIEWER = [...MANAGER, "charging:reverse_settlement"];
const REVIEW_AT = new Date(Date.parse(NOW) + 3_600_000).toISOString();
const HISTORY = "GET /yard-cash-sessions/history";
const REVIEW = `POST /yard-cash-sessions/${CLOSED}/review`;
const NOTE = "Conversei com a atendente; o troco ficou na gaveta.";

const close = {
  id: CLOSED, yardId: SOUTH, yardName: "Pátio Sul", accountName: null,
  openedAt: NOW, closedAt: NOW, openedBy: "Atendente Sul", closedBy: "Operadora Sul",
  opening: "152.00", received: "311.13", otherInflow: "12.50", otherOutflow: "5.30",
  expected: "470.33", counted: "461.00", difference: "-9.33",
  differenceJustification: "Troco informado na conferência", previousCounted: "151.00",
  review: null,
};
const historyOf = (items: readonly unknown[], toReview = { count: 1, short: "9.33", over: "0.00" }) => ok({ total: items.length, people: [], toReview, items });
const reviewed = { label: "Conferida", by: "Ana", at: REVIEW_AT, note: NOTE };

test("F4 · CA-10: marcar como conferida envia só a nota, revalida pelo histórico, mostra a marca e some do filtro a conferir", async () => {
  let marked: typeof reviewed | null = null;
  const page = await mountPage({ permissions: REVIEWER, url: "/patios/caixa?aba=anteriores", routes: {
    [HISTORY]: ({ query }) => query.get("only") === "to_review"
      ? historyOf(marked ? [] : [close], marked ? { count: 0, short: "0.00", over: "0.00" } : undefined)
      : historyOf([{ ...close, review: marked }], marked ? { count: 0, short: "0.00", over: "0.00" } : undefined),
    [REVIEW]: (call) => {
      marked = { label: "Conferida", by: "Ana", at: REVIEW_AT, note: (call.body as { note: string }).note };
      return ok(marked);
    },
  } });
  try {
    await press(rows(page.container)[0], "fechamento do Pátio Sul");
    assert.match(plain(page.container), /Troco informado na conferência/);
    await press(button(page.container, /^Marcar como conferida$/), "abrir a janela da conferência");
    const janela = plain(dialog(page.container)!);
    assert.match(janela, /Conferir a diferença/);
    assert.match(janela, /470,33/, "a janela traz o que devia ter");
    assert.match(janela, /461,00/, "a janela traz o contado");
    assert.match(janela, /Faltou R\$ 9,33/, "a janela traz a diferença em frase");
    assert.match(janela, /Troco informado na conferência/, "a janela traz o motivo do fechamento");
    assert.match(janela, /não muda valor nem cria lançamento/i, "a janela diz o efeito da marca");
    // Sem a nota, a janela pede o texto e nada é enviado.
    await send(dialog(page.container)!);
    assert.equal(callsTo(REVIEW).length, 0, "sem a nota nada é enviado");
    assert.match(plain(dialog(page.container)!), /Escreva o que você apurou/);
    const reads = callsTo(HISTORY).length;
    await type(dialog(page.container)!, "motivo", `  ${NOTE}  `);
    await send(dialog(page.container)!, 2);
    const posts = callsTo(REVIEW);
    assert.equal(posts.length, 1, "dois envios no mesmo instante, um pedido só");
    assert.deepEqual(posts[0]!.body, { note: NOTE }, "o corpo é só a nota, aparada");
    assert.equal(callsTo(HISTORY).length, reads + 1, "a conferência revalida pela releitura do histórico");
    assert.equal(dialog(page.container), undefined, "a janela fecha depois da marca");
    // A marca devolvida pelo servidor aparece na linha: etiqueta, autor, data e nota; os valores se preservam.
    const said = plain(page.container);
    assert.match(said, /Conferida por Ana, em \d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}/, "autor e data da conferência");
    assert.match(said, /Conversei com a atendente; o troco ficou na gaveta\./, "a nota devolvida");
    assert.match(said, /Faltou R\$ 9,33/, "a diferença continua na linha, com o mesmo valor");
    assert.match(said, /461,00/, "o contado continua na linha");
    assert.equal(button(page.container, /^Marcar como conferida$/), undefined, "linha conferida não oferece a ação de novo");
    assert.doesNotMatch(said, TECHNICAL, "nada técnico na linha conferida");
    // Depois da releitura, o caixa conferido desaparece do filtro "só com diferença a conferir".
    await press(button(page.container, /Só com diferença a conferir/), "ligar o filtro a conferir");
    assert.equal(callsTo(HISTORY).at(-1)?.query.get("only"), "to_review");
    assert.match(plain(page.container), /Nenhum caixa encontrado/);
    assert.doesNotMatch(plain(page.container), /Pátio Sul/, "o caixa conferido saiu da lista a conferir");
  } finally {
    await page.unmount();
  }
});

test("F4 · recusa do servidor: a janela fica aberta, a nota se preserva e o motivo é humano", async () => {
  const cases: readonly { readonly name: string; readonly reply: Reply; readonly text: RegExp }[] = [
    { name: "já conferida", reply: refusal(409, "cash_session_already_reviewed"), text: /já foi conferida/ },
    { name: "fechamento próprio", reply: refusal(403, "cash_session_review_own_close"), text: /Outra pessoa deve conferir este fechamento/ },
    { name: "sem diferença", reply: refusal(409, "cash_session_without_difference"), text: /fechou sem diferença/ },
    { name: "caixa aberto", reply: refusal(409, "cash_session_open"), text: /ainda está aberto/ },
    { name: "nota inválida", reply: refusal(422, "cash_session_review_note_invalid"), text: /3 a 500 letras/ },
    { name: "fora do alcance", reply: refusal(404, "cash_session_not_found"), text: /não está mais no seu alcance/ },
    { name: "sem resposta", reply: "offline", text: /Ainda sem confirmação/ },
  ];
  for (const item of cases) {
    const page = await mountPage({ permissions: REVIEWER, url: "/patios/caixa?aba=anteriores", routes: {
      [HISTORY]: () => historyOf([close]),
      [REVIEW]: () => item.reply,
    } });
    try {
      await press(rows(page.container)[0], "fechamento do Pátio Sul");
      await press(button(page.container, /^Marcar como conferida$/), "abrir a janela");
      await type(dialog(page.container)!, "motivo", "apurado com a atendente");
      await send(dialog(page.container)!);
      const said = plain(dialog(page.container)!);
      assert.match(said, item.text, `recusa ${item.name} em frase humana`);
      assert.doesNotMatch(said, TECHNICAL, `recusa ${item.name} sem texto técnico`);
      const field = find(dialog(page.container)!, "textarea", () => true)!;
      assert.equal(propsOf(field).value, "apurado com a atendente", `recusa ${item.name}: a nota escrita se preserva`);
      assert.ok(callsTo(HISTORY).length >= 2, `recusa ${item.name}: o histórico é relido`);
    } finally {
      await page.unmount();
    }
  }
});

test("F4 · CA-11: a ação só existe com as permissões da rota e na linha elegível", async () => {
  const ownClose = { ...close, id: "99999999-9999-4999-8999-999999999999", closedBy: "Ana" };
  const bateu = { ...close, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", counted: "470.33", difference: "0.00" };
  const routes: Server = { [HISTORY]: () => historyOf([close, ownClose, bateu], { count: 2, short: "9.33", over: "0.00" }) };
  // Controle: quem não tem charging:reverse_settlement nunca vê a ação (o botão não existe, não fica desligado).
  for (const permissions of [MANAGER, COUNTER]) {
    const page = await mountPage({ permissions, url: "/patios/caixa?aba=anteriores", routes });
    try {
      await press(rows(page.container)[0], "fechamento elegível");
      assert.equal(button(page.container, /Marcar como conferida/), undefined, "sem charging:reverse_settlement o botão não existe");
      assert.match(plain(page.container), /O gestor ainda não conferiu/);
      assert.equal(callsTo(REVIEW).length, 0);
    } finally {
      await page.unmount();
    }
  }
  // Com a permissão: só a linha com diferença, ainda não conferida e fechada por outra pessoa oferece a ação.
  const page = await mountPage({ permissions: REVIEWER, url: "/patios/caixa?aba=anteriores", routes });
  try {
    await press(rows(page.container)[0], "linha com diferença fechada por outra pessoa");
    assert.ok(button(page.container, /^Marcar como conferida$/), "a linha elegível oferece a ação");
    await press(rows(page.container)[1], "linha fechada pela própria pessoa");
    assert.equal(button(page.container, /Marcar como conferida/), undefined, "quem fechou não confere o próprio fechamento");
    await press(rows(page.container)[2], "linha sem diferença");
    assert.equal(button(page.container, /Marcar como conferida/), undefined, "caixa que bateu não tem o que conferir");
    assert.doesNotMatch(plain(page.container), /O gestor ainda não conferiu/, "sem diferença não há recado de conferência");
  } finally {
    await page.unmount();
  }
});

test("F4 · a janela impede notas inválidas e aceita os dois limites", async () => {
  const page = await mountPage({ permissions: REVIEWER, url: "/patios/caixa?aba=anteriores", routes: {
    [HISTORY]: () => historyOf([close]),
    [REVIEW]: () => refusal(422, "cash_session_review_note_invalid"),
  } });
  try {
    await press(rows(page.container)[0], "abrir fechamento");
    await press(button(page.container, /^Marcar como conferida$/), "abrir a janela");
    for (const note of [" ab ", "x".repeat(501)]) {
      await type(dialog(page.container)!, "motivo", note);
      await send(dialog(page.container)!);
      assert.equal(callsTo(REVIEW).length, 0);
      assert.match(plain(dialog(page.container)!), /3 a 500/);
    }
    for (const size of [3, 500]) {
      await type(dialog(page.container)!, "motivo", "x".repeat(size));
      await send(dialog(page.container)!);
    }
    assert.equal(callsTo(REVIEW).length, 2);
  } finally {
    await page.unmount();
  }
});
