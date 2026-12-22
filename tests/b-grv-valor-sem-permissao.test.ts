import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";
process.env.LOG_LEVEL = "silent";

test("B-GRV-VALOR-SEM-PERMISSAO · JWT + RBAC canonico", async (t) => {
    const [
      { default: express },
      { attachAuthenticatedActor },
      { signAccessToken },
      { ROLE_PERMISSIONS },
      { createReleaseRouter },
      { createImpoundRouter },
    ] = await Promise.all([
      import("express"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/release/release.routes.js"),
      import("../src/modules/impound/impound.routes.js"),
    ]);

    const suffix = randomUUID().slice(0, 8);
    const tenant = { id: randomUUID() };
    let server: Server | undefined;

    try {
      const grants = ROLE_PERMISSIONS as Record<string, readonly string[]>;
      const roleKeys = ["legacy_yard_operator", "legacy_release_operator"] as const;

      assert.equal(grants.legacy_yard_operator.includes("impound:read"), true);
      assert.equal(grants.legacy_yard_operator.includes("release:process"), true);
      assert.equal(grants.legacy_yard_operator.includes("charging:read"), false);
      assert.equal(grants.legacy_release_operator.includes("charging:read"), true);

      const createActor = async (label: string, keys: readonly (typeof roleKeys)[number][]) => {
        const userId = randomUUID();
        const email = `valor-${label}-${suffix}@example.invalid`;
        const token = await signAccessToken({
          user_id: userId,
          tenant_id: tenant.id,
          email,
          roles: [...keys] as never,
        });
        return { token, userId };
      };

      const yardOnly = await createActor("patio", ["legacy_yard_operator"]);
      const summed = await createActor("somado", ["legacy_yard_operator", "legacy_release_operator"]);
      const processId = randomUUID();
      const release = {
        id: randomUUID(),
        tenantId: tenant.id,
        processId,
        kind: "STANDARD",
        status: "COMPLETED",
        recipientName: "Retirante",
        settledTotal: "120.50",
        releasedAt: new Date("2026-12-20T12:00:00.000Z"),
        createdAt: new Date("2026-12-20T10:00:00.000Z"),
        updatedAt: new Date("2026-12-20T12:00:00.000Z"),
      };
      const view = { release, checks: [] };
      const term = {
        kind: "STANDARD",
        issuer: { legalName: "Orgao", document: "", configured: true },
        letterhead: { source: "YARD", branchId: null, hasLogo: false, address: "Rua 1", phone: "", email: "" },
        vehicle: {
          enteredDate: "20/12/2026",
          enteredTime: "10:00",
          origin: "Orgao",
          removalDocumentNumber: "REM-1",
          typeName: "Automovel",
          plate: "AAA0A00",
          brand: "Marca",
          model: "Modelo",
          color: "Branca",
          chassis: "CHASSIS",
          renavam: "RENAVAM",
          ownerName: "Proprietario",
          ownerDocument: "00000000000",
        },
        recipient: { name: "Retirante", document: "11111111111", documentKind: "CPF_CNPJ", phone: "11999999999" },
        yard: { addressLine: "Rua 1", neighborhood: "Centro", cityState: "Cidade - SP", city: "Cidade" },
        amount: { receivedTotal: "120.50", paidAt: "2026-12-20T11:00:00.000Z", releasedAt: "2026-12-20T12:00:00.000Z" },
        charges: {
          items: [{ name: "Diaria", billingModeLabel: "Diaria", quantity: "2.00", maxQuantity: null, unitAmount: "50.00", total: "100.00", periodText: "18/12/2026 a 19/12/2026" }],
          showMaxQuantity: false,
          showPeriod: false,
          total: "120.50",
          currency: "BRL",
          observation: "Quitado no balcao",
        },
        personalDataRead: false,
      };
      const settlementEvent = {
        id: randomUUID(),
        tenantId: tenant.id,
        processId,
        seq: 3,
        type: "SETTLEMENT",
        payload: { event: "SETTLEMENT", settledTotal: "120.50", chargeIds: [randomUUID()] },
        occurredAt: new Date("2026-12-20T11:00:00.000Z"),
        prevHash: "a".repeat(64),
        hash: "b".repeat(64),
        createdAt: new Date("2026-12-20T11:00:00.000Z"),
      };
      const chargeEvent = {
        ...settlementEvent,
        id: randomUUID(),
        seq: 1,
        type: "CHARGE_ACCRUAL",
        payload: { chargeId: randomUUID(), kind: "DAILY", periodSeq: 2, refDate: "2026-12-20", quantity: "2.00", unitAmount: "50.00", totalAmount: "100.00", currency: "BRL", adjustmentOf: null },
      };
      const auctionSoldEvent = {
        ...settlementEvent,
        id: randomUUID(),
        seq: 2,
        type: "AUCTION_SOLD",
        payload: { event: "auction_sold", round: 1, soldAmount: "5000.00", noteRef: null, attemptId: randomUUID() },
      };
      const auctionSettlementEvent = {
        ...settlementEvent,
        id: randomUUID(),
        seq: 4,
        type: "AUCTION_SETTLEMENT",
        payload: { event: "auction_settlement", soldRound: 1, hammer: "5000.00", breakdown: [{ kind: "DEBT", amount: "4900.00" }], ownerBalance: "100.00" },
      };
      const releaseEvent = {
        ...settlementEvent,
        id: randomUUID(),
        seq: 5,
        type: "RELEASE",
        payload: { event: "RELEASE", releaseId: release.id, settledTotal: "120.50" },
      };
      const documents = [
        documentFixture(tenant.id, processId, "RELEASE_RECEIPT", { recipientName: "Retirante", settledTotal: "120.50" }),
        documentFixture(tenant.id, processId, "AUCTION_COMMITMENT_TERM", { winnerRef: "ARREMATANTE", soldAmount: "5000.00" }),
        documentFixture(tenant.id, processId, "JUDICIAL_RELEASE_TERM", { courtCaseNumber: "0001", debtOpenAmount: "99.90" }),
      ];

      const releaseService = {
        get: async () => view,
        getTerm: async () => term,
        start: async () => view,
        setRecipient: async () => release,
        setTransport: async () => ({ release, carrierCheck: { authorized: true } }),
        consume: async () => view,
        startForRepair: async () => ({ transitioned: true, view }),
        returnFromRepair: async () => view,
      };
      const impoundService = { listEvents: async () => [chargeEvent, auctionSoldEvent, settlementEvent, auctionSettlementEvent, releaseEvent] };
      const documentService = {
        listDocuments: async () => documents,
        getDocument: async () => documents[0],
        listDocumentVersions: async () => [documents[0]],
        createDocument: async () => documents[0],
        createDocumentVersion: async () => documents[0],
      };

      const app = express();
      app.use(express.json());
      app.use(
        "/api/v1",
        attachAuthenticatedActor(),
        createImpoundRouter(
          async () => impoundService as never,
          undefined as never,
          undefined as never,
          undefined as never,
          async () => documentService as never,
        ),
      );
      app.use("/api/v1", attachAuthenticatedActor(), createReleaseRouter(async () => releaseService as never));
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const request = async (token: string, path: string, method = "GET", body?: unknown) => {
        const screenPath = path.includes("/release") ? "/patios/liberacoes" : `/patios/processos/${processId}`;
        const response = await fetch(`${baseUrl}/api/v1${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": screenPath },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) as any : undefined, text };
      };

      await t.test("T-VAL-01 · familia liberacao e termo", async () => {
        for (const [path, method, body] of [
          [`/impound-processes/${processId}/release`, "GET"],
          [`/impound-processes/${processId}/release/transport`, "POST", {}],
        ] as const) {
          const hidden = await request(yardOnly.token, path, method, body);
          const visible = await request(summed.token, path, method, body);
          assert.equal(hidden.status, 200, hidden.text);
          assert.equal(visible.status, hidden.status, visible.text);
          assert.equal(hidden.body.data.settledTotal, null, path);
          assert.equal(visible.body.data.settledTotal, "120.50", path);
        }

        const hiddenTerm = await request(yardOnly.token, `/impound-processes/${processId}/release/term`);
        const visibleTerm = await request(summed.token, `/impound-processes/${processId}/release/term`);
        assert.equal(hiddenTerm.status, 200, hiddenTerm.text);
        assert.equal(hiddenTerm.body.data.amount.receivedTotal, null);
        assert.equal(hiddenTerm.body.data.charges.items[0].unitAmount, null);
        assert.equal(hiddenTerm.body.data.charges.items[0].total, null);
        assert.equal(hiddenTerm.body.data.charges.total, null);
        assert.equal(hiddenTerm.body.data.charges.currency, null);
        assert.equal(hiddenTerm.body.data.charges.items[0].name, "Diaria", "o termo continua com os itens");
        assert.equal(hiddenTerm.body.data.charges.observation, "Quitado no balcao", "o termo continua com a observacao");
        assert.equal(visibleTerm.body.data.amount.receivedTotal, "120.50");
        assert.equal(visibleTerm.body.data.charges.items[0].unitAmount, "50.00");
        assert.equal(visibleTerm.body.data.charges.items[0].total, "100.00");
        assert.equal(visibleTerm.body.data.charges.total, "120.50");
        assert.equal(visibleTerm.body.data.charges.currency, "BRL");
      });

      await t.test("T-VAL-02 · familia linha do tempo", async () => {
        const hidden = await request(yardOnly.token, `/impound-processes/${processId}/events`);
        const visible = await request(summed.token, `/impound-processes/${processId}/events`);
        assert.equal(hidden.status, 200, hidden.text);
        const hiddenByType = new Map(hidden.body.items.map((item: any) => [item.type, item.payload]));
        const visibleByType = new Map(visible.body.items.map((item: any) => [item.type, item.payload]));
        assert.equal((hiddenByType.get("CHARGE_ACCRUAL") as any).quantity, null);
        assert.equal((hiddenByType.get("CHARGE_ACCRUAL") as any).unitAmount, null);
        assert.equal((hiddenByType.get("CHARGE_ACCRUAL") as any).totalAmount, null);
        assert.equal((hiddenByType.get("CHARGE_ACCRUAL") as any).currency, null);
        assert.equal((hiddenByType.get("SETTLEMENT") as any).settledTotal, null);
        assert.equal((hiddenByType.get("RELEASE") as any).settledTotal, null);
        assert.equal((hiddenByType.get("AUCTION_SOLD") as any).soldAmount, null);
        assert.equal((hiddenByType.get("AUCTION_SETTLEMENT") as any).hammer, null);
        assert.equal((hiddenByType.get("AUCTION_SETTLEMENT") as any).breakdown[0].amount, null);
        assert.equal((hiddenByType.get("AUCTION_SETTLEMENT") as any).ownerBalance, null);
        assert.equal((hiddenByType.get("SETTLEMENT") as any).event, "SETTLEMENT");
        assert.equal((visibleByType.get("CHARGE_ACCRUAL") as any).quantity, "2.00");
        assert.equal((visibleByType.get("CHARGE_ACCRUAL") as any).currency, "BRL");
        assert.equal((visibleByType.get("SETTLEMENT") as any).settledTotal, "120.50");
        assert.equal((visibleByType.get("RELEASE") as any).settledTotal, "120.50");
        assert.equal((visibleByType.get("AUCTION_SOLD") as any).soldAmount, "5000.00");
        assert.equal((visibleByType.get("AUCTION_SETTLEMENT") as any).hammer, "5000.00");
      });

      await t.test("T-VAL-03 · familia documentos", async () => {
        const routes = [
          [`/impound-processes/${processId}/documents`, "GET", undefined],
          [`/impound-processes/${processId}/documents/${documents[0]!.documentId}`, "GET", undefined],
          [`/impound-processes/${processId}/documents/${documents[0]!.documentId}/versions`, "GET", undefined],
          [`/impound-processes/${processId}/documents`, "POST", { documentType: "RELEASE_RECEIPT" }],
          [`/impound-processes/${processId}/documents/${documents[0]!.documentId}/versions`, "POST", { reason: "Correcao" }],
        ] as const;
        for (const [path, method, body] of routes) {
          const hidden = await request(yardOnly.token, path, method, body);
          const visible = await request(summed.token, path, method, body);
          assert.ok([200, 201].includes(hidden.status), hidden.text);
          assert.equal(visible.status, hidden.status, visible.text);
          for (const key of ["settledTotal", "soldAmount", "debtOpenAmount"] as const) {
            assert.deepEqual(valuesForKey(hidden.body, key), valuesForKey(visible.body, key).map(() => null), `${path} ${key}`);
          }
          assert.deepEqual(valuesForKey(visible.body, "settledTotal"), ["120.50"]);
        }
      });
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    }
});

function documentFixture(tenantId: string, processId: string, documentType: string, payload: Record<string, unknown>) {
  return {
    id: randomUUID(),
    tenantId,
    processId,
    documentId: randomUUID(),
    documentType,
    title: "Documento",
    version: 1,
    reason: undefined,
    payload,
    issuedBy: randomUUID(),
    issuedAt: new Date("2026-12-20T12:00:00.000Z"),
  };
}

function valuesForKey(value: unknown, key: string): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => valuesForKey(item, key));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([entryKey, entryValue]) => [
    ...(entryKey === key ? [entryValue] : []),
    ...valuesForKey(entryValue, key),
  ]);
}
