// B-PAGINA-DO-CAIXA f2 — total de gaveta do recorte consolidado (P-CAIXA-GAVETAS-TOTAL).
// A leitura consolidada do caixa (GET /api/v1/yard-cash-sessions/movements) devolve `totals.drawer`:
// o total que deve haver nas gavetas do recorte do ator, SOMADO NO SERVIDOR em decimal (bigint de
// centavos → texto 2 casas), só dos caixas ABERTOS, com a mesma regra da leitura de um pátio
// (abertura + entradas − saídas em dinheiro, `openDrawerCents` = regra do board/detalhe) e NULO para
// quem não pode ver valores (`canReadNonDebtMoney`, o predicado único do servidor — money-visibility.ts).
//
// Em memória + fronteira de produto real (mountMovements, o mesmo ponto onde vivem as âncoras M-02..M-05).
// Molde: tests/b-caixa-saidas-movement.test.ts. A prova da regra sobre o banco real é o -db irmão.
import assert from "node:assert/strict";
import test from "node:test";

import type { CashSessionTransaction } from "../src/modules/financial-cash-sessions/financial-cash-session.repository.js";
import type { FinancialCashSessionActor } from "../src/modules/financial-cash-sessions/financial-cash-session.types.js";
import { mountMovements, type MovementsQuery } from "../src/modules/financial-cash-sessions/yard-cash-movements.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const YARD_1 = "aaaaaaaa-0000-4000-8000-000000000001";
const YARD_2 = "aaaaaaaa-0000-4000-8000-000000000002";
const YARD_3 = "aaaaaaaa-0000-4000-8000-000000000003";
const SESSION_1 = "bbbbbbbb-0000-4000-8000-000000000001";
const SESSION_2 = "bbbbbbbb-0000-4000-8000-000000000002";

/** Quem atende o balcão e vê dinheiro: charging:read + uma chave de cuidar de dinheiro (money-visibility). */
const atorQueVeValores: FinancialCashSessionActor = {
  tenantId: TENANT,
  userId: "22222222-2222-4222-8222-222222222222",
  roles: [],
  permissions: ["charging:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash"],
};

const query: MovementsQuery = {
  day: "2026-12-28",
  start: new Date("2026-12-28T03:00:00Z"),
  end: new Date("2026-12-29T03:00:00Z"),
  limit: 20,
  offset: 0,
};

type BoardProbe = { calls: Array<readonly string[] | null> };

function txMundo(boardProbe: BoardProbe): CashSessionTransaction {
  const boardRows = [
    // Pátio 1 — caixa aberto: abertura 100,00 + entradas 50,00 − saídas 20,00 = 130,00 na gaveta.
    {
      yardId: YARD_1, yardName: "Pátio Um", accountName: "Conta Um", accountIsActive: true, yardActive: true,
      openSessionId: SESSION_1, openSessionOpenedAt: new Date("2026-12-28T11:00:00Z"), openSessionOpenedBy: "u1",
      openSessionOpeningCents: 10_000n, previousCountedCents: null, previousClosedAt: null, previousClosedBy: null,
      otherOpenSessions: [],
    },
    // Pátio 2 — caixa aberto sem movimento: gaveta = abertura 10,50.
    {
      yardId: YARD_2, yardName: "Pátio Dois", accountName: "Conta Dois", accountIsActive: true, yardActive: true,
      openSessionId: SESSION_2, openSessionOpenedAt: new Date("2026-12-28T12:00:00Z"), openSessionOpenedBy: "u2",
      openSessionOpeningCents: 1_050n, previousCountedCents: null, previousClosedAt: null, previousClosedBy: null,
      otherOpenSessions: [],
    },
    // Pátio 3 — sem caixa aberto: não contribui (só dos caixas abertos).
    {
      yardId: YARD_3, yardName: "Pátio Três", accountName: "Conta Três", accountIsActive: true, yardActive: true,
      openSessionId: null, openSessionOpenedAt: null, openSessionOpenedBy: null, openSessionOpeningCents: null,
      previousCountedCents: 900n, previousClosedAt: new Date("2026-12-27T20:00:00Z"), previousClosedBy: "u3",
      otherOpenSessions: [],
    },
  ];
  const flows = new Map([
    [SESSION_1, { inflowCents: 5_000n, outflowCents: 2_000n, otherInflowCents: 0n, otherOutflowCents: 0n, receiptTotal: 4 }],
  ]);
  return {
    sumDayByMethod: async () => new Map([["cash", 7_000n]]),
    sumDayByPerson: async () => [{ userId: "recebedor", method: "cash", receivedCents: 7_000n }],
    findDayRows: async () => ({ total: 0, rows: [] }),
    findUserNames: async () => new Map<string, string>(),
    findBoardRows: async (_tenantId: string, yardFilter: readonly string[] | null) => {
      boardProbe.calls.push(yardFilter === null ? null : [...yardFilter]);
      return yardFilter === null ? boardRows : boardRows.filter((row) => yardFilter.includes(row.yardId));
    },
    sumSessionFlows: async (_tenantId: string, sessionIds: readonly string[]) =>
      new Map([...flows].filter(([id]) => sessionIds.includes(id))),
  } as unknown as CashSessionTransaction;
}

test("gaveta consolidada: o servidor soma o esperado dos caixas abertos do recorte, na regra de um pátio", async () => {
  const probe: BoardProbe = { calls: [] };
  const result = await mountMovements(
    txMundo(probe),
    atorQueVeValores,
    { organizationWide: false, yardIds: [YARD_1, YARD_2, YARD_3] },
    query,
  );
  // 130,00 (pátio 1) + 10,50 (pátio 2) + nada (pátio 3, fechado) = 140,50 — em decimal, somado no servidor.
  assert.equal(result.totals.drawer, "140.50", `drawer veio ${String(result.totals.drawer)}`);
  // O recorte do ator é o filtro da consulta do quadro: nem mais largo, nem mais estreito.
  assert.deepEqual(probe.calls, [[YARD_1, YARD_2, YARD_3]], "findBoardRows recebe o recorte do ator");
});

test("gaveta consolidada: organização inteira consulta sem filtro de pátio; recorte vazio dá 0,00", async () => {
  const probe: BoardProbe = { calls: [] };
  const inteira = await mountMovements(txMundo(probe), atorQueVeValores, { organizationWide: true, yardIds: [] }, query);
  assert.equal(inteira.totals.drawer, "140.50");
  assert.deepEqual(probe.calls, [null], "organização inteira = sem filtro de pátio (null), como no board");

  const vazio = await mountMovements(
    txMundo(probe),
    atorQueVeValores,
    { organizationWide: false, yardIds: [] },
    query,
  );
  assert.equal(vazio.totals.drawer, "0.00", "recorte sem pátio nenhum: gaveta zero, não nula");
});

test("gaveta consolidada: com yard_id a soma é a MESMA regra da leitura daquele pátio", async () => {
  const probe: BoardProbe = { calls: [] };
  const result = await mountMovements(
    txMundo(probe),
    atorQueVeValores,
    { organizationWide: false, yardIds: [YARD_1, YARD_2, YARD_3] },
    { ...query, yardId: YARD_1 },
  );
  // Abertura 100,00 + entradas 50,00 − saídas 20,00 = o mesmo 130,00 que o cartão do pátio 1 mostra.
  assert.equal(result.totals.drawer, "130.00");
  assert.deepEqual(probe.calls, [[YARD_1]], "o filtro de pátio da leitura estreita a gaveta");
});

test("gaveta consolidada: nulo para quem não pode ver valores, e a consulta do quadro nem roda", async () => {
  // Sem charging:read: só vê débito, não vê dinheiro de gaveta (money-visibility.ts:3).
  const probeSemRead: BoardProbe = { calls: [] };
  const semRead = await mountMovements(
    txMundo(probeSemRead),
    { ...atorQueVeValores, permissions: ["charging:settle", "screen:impound_settlement", "screen:patios.cash"] },
    { organizationWide: true, yardIds: [] },
    query,
  );
  assert.equal(semRead.totals.drawer, null, "quem não tem charging:read recebe nulo");
  assert.deepEqual(probeSemRead.calls, [], "quem não vê valores não dispara a consulta do quadro");

  // Só charging:read, sem nenhuma chave de cuidar de dinheiro: também não vê.
  const probeSoRead: BoardProbe = { calls: [] };
  const soRead = await mountMovements(
    txMundo(probeSoRead),
    { ...atorQueVeValores, permissions: ["charging:read", "screen:patios.cash"] },
    { organizationWide: true, yardIds: [] },
    query,
  );
  assert.equal(soRead.totals.drawer, null, "charging:read sozinho não basta (MONEY_KEYS)");
  assert.deepEqual(probeSoRead.calls, []);

  // Os outros totais seguem para todos (o campo novo não muda o que já existia).
  assert.equal(semRead.totals.received, "70.00");
  assert.equal(soRead.totals.received, "70.00");
});
