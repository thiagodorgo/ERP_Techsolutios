import assert from "node:assert/strict";
import test from "node:test";

import { adaptYardCashBoard, adaptYardCashDetail } from "../frontend/src/modules/patios/release/cash/yard-cash-session.adapter.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";

// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — o que o serviço REAL do caixa do balcão monta é aceito pelo leitor da tela, com os
// mesmos nomes e valores. Mora na raiz porque o serviço puxa os pacotes do servidor, que o frontend não instala.

const CASH_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-12-23T11:02:00.000Z";

test("caixa do balcão: o que o servidor real monta é aceito pela tela, aberto e fechado", async () => {
  const session = { id: CASH_ID, tenantId: "org-1", yardId: "yard-1", accountId: "acc-1", status: "open", openingAmountCents: 5000n, openedBy: "u-ana", openedAt: new Date(NOW) };
  const closed = { ...session, status: "closed", expectedAmountCents: 35000n, countedAmountCents: 34000n, differenceAmountCents: -1000n, differenceJustification: "Troco errado", closedBy: "u-bia", closedAt: new Date(NOW) };
  const flows = { inflowCents: 37000n, outflowCents: 7000n, otherInflowCents: 2000n, otherOutflowCents: 2000n, receiptTotal: 2 };
  const rows = [
    { id: "e-1", amountCents: 35000n, occurredAt: new Date(NOW), createdBy: "u-ana", origin: "settlement" },
    { id: "e-2", amountCents: -5000n, occurredAt: new Date(NOW), createdBy: "u-saiu", origin: "settlement" },
  ];
  const serverFor = (current: typeof session) => {
    const ctx = {
      resolveScopeYards: async () => ({ organizationWide: false, yardIds: ["yard-1", "yard-2"] }),
      canAccessYard: async () => true,
      findSessionWithYard: async () => ({ session: current, yardFinancialAccountId: "acc-1" }),
      sumSessionFlows: async () => new Map([[CASH_ID, flows]]),
      findReceiptRows: async () => rows,
      findUserNames: async () => new Map([["u-ana", "Ana"], ["u-bia", "Bia"]]),
      findBoardRows: async () => [
        { yardId: "yard-1", yardName: "Pátio Norte", yardActive: true, accountName: "Conta", accountIsActive: true, openSessionId: CASH_ID, openSessionOpenedAt: new Date(NOW), openSessionOpenedBy: "u-ana", openSessionOpeningCents: 5000n, previousCountedCents: 2500n, previousClosedAt: new Date(NOW), previousClosedBy: "u-bia", otherOpenSessions: [{ id: "s-outra", openedAt: new Date(NOW), openedBy: "u-ana", accountName: "Conta antiga" }] },
        { yardId: "yard-2", yardName: "Pátio Sul", yardActive: false, accountName: null, accountIsActive: null, openSessionId: null, openSessionOpenedAt: null, openSessionOpenedBy: null, openSessionOpeningCents: null, previousCountedCents: null, previousClosedAt: null, previousClosedBy: null, otherOpenSessions: [] },
      ],
    };
    return new YardCashSessionService({ run: async (_tenant: string, work: (value: unknown) => unknown) => work(ctx) } as never, {} as never);
  };
  const actor = { tenantId: "org-1", userId: "u-ana" } as never;
  const overTheWire = (data: unknown) => JSON.parse(JSON.stringify({ data }));

  const [north, south] = adaptYardCashBoard(overTheWire(await serverFor(session).board(actor)));
  assert.deepEqual(north!.current, { id: CASH_ID, openedAt: NOW, openedBy: "Ana", received: "300.00", expected: "350.00" });
  assert.deepEqual(north!.previous, { counted: "25.00", closedAt: NOW, closedBy: "Bia" });
  assert.deepEqual(north!.others, [{ id: "s-outra", openedAt: NOW, openedBy: "Ana", accountName: "Conta antiga" }]);
  assert.deepEqual([south!.problem, south!.current], ["yard_disabled", null]);
  const open = adaptYardCashDetail(overTheWire(await serverFor(session).detail(actor, CASH_ID, {})));
  assert.deepEqual([open.opening, open.received, open.otherInflow, open.otherOutflow, open.expected, open.closedAt], ["50.00", "300.00", "20.00", "20.00", "350.00", null]);
  assert.deepEqual(open.receipts.map((item) => [item.amount, item.receivedBy]), [["350.00", "Ana"], ["-50.00", "Usuário removido"]]);
  const done = adaptYardCashDetail(overTheWire(await serverFor(closed as never).detail(actor, CASH_ID, {})));
  assert.deepEqual([done.counted, done.difference, done.differenceJustification, done.closedBy], ["340.00", "-10.00", "Troco errado", "Bia"]);
});
