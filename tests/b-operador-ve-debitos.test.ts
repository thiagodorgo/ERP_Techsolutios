// B-OPERADOR-VE-DEBITOS-LIBERACAO — sem banco.
//   T-01 o perfil Operador de pátio ganhou o débito do veículo e nenhum outro dinheiro (lista escrita à mão);
//   T-05 ver débito não abre o valor declarado nem o dinheiro da venda em leilão: dossiê, linha do tempo e documentos,
//        perfil a perfil, pelas rotas reais. A leitura com permissão gravada no banco está na suíte `-db`.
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

const OPERATOR = "legacy_yard_operator";
// Escritas à mão, nunca derivadas do catálogo: chave nova no perfil tem de passar por aqui.
// Vistoria de chegada no próprio pátio (criar, responder, concluir e dar ciência): D-DONO-0101.
// `charging:entry_items` (itens da entrada): decisão do dono de 20/12, D-DONO-2012-J5PERM-E-TREM, P1 = A e P2 = A.
const OPERATOR_ACTIONS = [
  "auction:manage", "auction:record_result", "authority_removals:read", "authority_removals:receive", "authority_units:read", "charging:entry_items", "charging:read",
  "checklist_runs:acknowledge", "checklist_runs:complete", "checklist_runs:read", "checklist_runs:update", "dashboard:read", "faq:read", "help_articles:read", "impound:allocate", "impound:create",
  "impound:inspect", "impound:photos_upload_repairs", "impound:read", "impound:read_dashboard", "impound:read_judicial_removals",
  "impound:read_other_destinations", "impound:receive", "impound:transition", "impound:update", "impound:yard_checklist_create", "impound:yard_exit_checklist_execute", "legacy_archive:read",
  "notifications:read", "notifications:update", "parties:create", "parties:external_lookup", "parties:read", "parties:read_personal",
  "presentation:read", "release:process", "reports:yard_in_out", "reports:yard_removals", "vehicles:read",
];
// Telas de dinheiro do pátio (nome com sublinhado); as telas do menu (`screen:grupo.tela`) têm censo próprio.
const YARD_MONEY_SCREENS = ["screen:billing_catalog", "screen:financial_receipt_detail", "screen:impound_charges", "screen:impound_online_payment", "screen:impound_settlement"];
const DEBT_READERS = [
  "auditor", "field_dispatcher", "field_technician", "finance", "legacy_finance", "legacy_release_operator", "legacy_unit_authority_manager", "legacy_unit_manager",
  OPERATOR, "legacy_yard_supervisor", "manager", "operator", "platform_admin", "super_admin", "technician", "tenant_admin", "viewer",
].sort();
// Quem cuida de dinheiro vê também o valor declarado e a venda em leilão.
const OTHER_MONEY_READERS = [
  "auditor", "legacy_release_operator", "legacy_unit_authority_manager", "legacy_unit_manager", "legacy_yard_supervisor", "manager",
  "platform_admin", "super_admin", "tenant_admin",
];

test("operador de patio: perfil tem debito e nada mais de dinheiro", async () => {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const matrix = ROLE_PERMISSIONS as Record<string, readonly string[]>;
  assert.deepEqual(matrix[OPERATOR]!.filter((key) => !key.startsWith("screen:")).sort(), OPERATOR_ACTIONS);
  assert.deepEqual(YARD_MONEY_SCREENS.filter((key) => matrix[OPERATOR]!.includes(key)), ["screen:impound_charges"]);
  assert.deepEqual(Object.keys(matrix).filter((role) => matrix[role]!.includes("charging:read")).sort(), DEBT_READERS, "só o Operador entrou na lista");
});

test("debito nao abre valor declarado nem dinheiro do leilao", async () => {
  const [{ default: express }, { attachAuthenticatedActor }, { signAccessToken }, { ROLE_PERMISSIONS }, { createImpoundRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/core-saas/permissions/catalog.js"),
    import("../src/modules/impound/impound.routes.js"),
  ]);
  const matrix = ROLE_PERMISSIONS as Record<string, readonly string[]>;
  const tenantId = randomUUID();
  const processId = randomUUID();
  const when = new Date("2026-12-20T12:00:00.000Z");
  const impoundProcess = {
    id: processId, tenantId, vehiclePlate: "AAA0A00", vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Órgão", custodySeqHead: 5, createdAt: when, updatedAt: when,
  };
  const profile = { id: randomUUID(), processId, removalKm: "12.0", removalPlatformType: "PLATFORM", declaredVehicleValue: "12345.67", updatedAt: when };
  const event = (seq: number, type: string, payload: unknown) => ({
    id: randomUUID(), tenantId, processId, seq, type, payload, occurredAt: when, prevHash: "a".repeat(64), hash: "b".repeat(64), createdAt: when,
  });
  const events = [
    event(1, "CHARGE_ACCRUAL", { chargeId: randomUUID(), kind: "DAILY", quantity: "2.00", unitAmount: "50.00", totalAmount: "100.00", currency: "BRL" }),
    event(2, "AUCTION_SOLD", { event: "auction_sold", round: 1, soldAmount: "5000.00" }),
    event(3, "SETTLEMENT", { event: "SETTLEMENT", settledTotal: "120.50" }),
    event(4, "AUCTION_SETTLEMENT", { event: "auction_settlement", hammer: "5000.00", breakdown: [{ kind: "DEBT", amount: "4900.00" }], ownerBalance: "100.00" }),
    event(5, "RELEASE", { event: "RELEASE", settledTotal: "120.50" }),
  ];
  const document = (documentType: string, payload: Record<string, unknown>) => ({
    id: randomUUID(), tenantId, processId, documentId: randomUUID(), documentType, title: "Documento", version: 1, payload, issuedBy: randomUUID(), issuedAt: when,
  });
  const sale = document("AUCTION_COMMITMENT_TERM", { winnerRef: "ARREMATANTE", soldAmount: "5000.00" });
  const documents = [
    document("RELEASE_RECEIPT", { recipientName: "Retirante", settledTotal: "120.50" }),
    sale,
    document("JUDICIAL_RELEASE_TERM", { courtCaseNumber: "0001", debtOpenAmount: "99.90" }),
  ];
  const impound = {
    getDetail: async () => ({ process: impoundProcess, legalRestrictions: [], operationalProfile: profile, place: { yardName: null, vehicleTypeName: null, currentSpot: null } }),
    listEvents: async () => events,
  };
  const documentService = { listDocuments: async () => documents, getDocument: async () => sale, listDocumentVersions: async () => [sale] };
  const app = express();
  app.use(
    "/api/v1",
    attachAuthenticatedActor(),
    createImpoundRouter(async () => impound as never, undefined as never, undefined as never, undefined as never, async () => documentService as never),
  );
  let server: Server | undefined;
  try {
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}`;
    const read = async (roles: readonly string[]) => {
      const token = await signAccessToken({ user_id: randomUUID(), tenant_id: tenantId, email: `p-${randomUUID()}@example.invalid`, roles: [...roles] as never });
      const get = async (route: string) => {
        const response = await fetch(base + route, { headers: { authorization: `Bearer ${token}`, "x-screen-path": `/patios/processos/${processId}` } });
        const text = await response.text();
        assert.equal(response.status, 200, `${roles.join("+")} ${route}: ${text}`);
        return JSON.parse(text) as any;
      };
      const dossier = await get("");
      const timeline = Object.fromEntries((await get("/events")).items.map((item: any) => [item.type, item.payload]));
      const list = Object.fromEntries((await get("/documents")).items.map((item: any) => [item.documentType, item.payload]));
      const one = await get(`/documents/${sale.documentId}`);
      const versions = await get(`/documents/${sale.documentId}/versions`);
      return {
        debt: [
          timeline.CHARGE_ACCRUAL.quantity, timeline.CHARGE_ACCRUAL.unitAmount, timeline.CHARGE_ACCRUAL.totalAmount, timeline.SETTLEMENT.settledTotal,
          timeline.RELEASE.settledTotal, list.RELEASE_RECEIPT.settledTotal, list.JUDICIAL_RELEASE_TERM.debtOpenAmount,
        ],
        // O valor declarado some do corpo (nem a chave sai); os da venda saem vazios, com a mesma forma.
        declared: dossier.data.operationalProfile.declaredVehicleValue,
        sale: [
          timeline.AUCTION_SOLD.soldAmount, timeline.AUCTION_SETTLEMENT.hammer, timeline.AUCTION_SETTLEMENT.ownerBalance,
          timeline.AUCTION_SETTLEMENT.breakdown[0].amount,
        ],
        // AJUSTE-PEQUENO B-LEG-M06-06 (E-03): o compromisso ganhou porta própria — sem parties:read_personal +
        // reports:money:read a coleção/versões devolvem payload null (metadados seguros, "SEGURO"); com as duas
        // chaves o valor segue a regra de dinheiro anterior. A porta única (one) mantém a regra de dinheiro
        // (o 403 do serviço não é exercitado aqui porque o serviço é stub — provado no -db do M06-06).
        compromisso: [
          list.AUCTION_COMMITMENT_TERM === null ? "SEGURO" : list.AUCTION_COMMITMENT_TERM.soldAmount,
          one.data.payload.soldAmount,
          versions.versions[0].payload === null ? "SEGURO" : versions.versions[0].payload.soldAmount,
        ],
        shape: JSON.stringify([timeline, { ...list, AUCTION_COMMITMENT_TERM: 0 }], (_key, value) => (value !== null && typeof value === "object" ? value : 0)),
      };
    };
    const DEBT = ["2.00", "50.00", "100.00", "120.50", "120.50", "120.50", "99.90"];
    const SALE = ["5000.00", "5000.00", "100.00", "4900.00"];
    const none = (values: readonly string[]) => values.map(() => null);
    const readers = Object.keys(matrix).filter((role) => matrix[role]!.includes("impound:read"));
    assert.ok(readers.includes("legacy_consultation") && readers.includes(OPERATOR));
    const reference = await read(["tenant_admin"]);
    const people: ReadonlyArray<readonly string[]> = [
      ...readers.map((role) => [role]),
      [OPERATOR, "legacy_unit_manager"],
      [OPERATOR, "legacy_release_operator"],
      [OPERATOR, "legacy_consultation"],
      ["legacy_finance", "legacy_unit_manager"],
      ["legacy_finance", "operator"],
    ];
    for (const roles of people) {
      const label = roles.join("+");
      const seesOther = roles.some((role) => OTHER_MONEY_READERS.includes(role));
      // B-LEG-M06-06: o compromisso exige as duas chaves (união dos papéis); sem elas, metadados seguros.
      const seesCommitment =
        roles.some((role) => matrix[role]!.includes("parties:read_personal")) &&
        // D-DONO-0101: a chave do Financeiro antigo vale só em Contas; outro perfil continua sendo fonte própria.
        roles.some((role) => role !== "legacy_finance" && matrix[role]!.includes("reports:money:read"));
      const compromissoValue = seesOther ? "5000.00" : null;
      const got = await read(roles);
      assert.deepEqual(got.debt, roles.some((role) => DEBT_READERS.includes(role)) ? DEBT : none(DEBT), `${label}: débito`);
      assert.equal(got.declared, seesOther ? "12345.67" : undefined, `${label}: valor declarado`);
      assert.deepEqual(got.sale, seesOther ? SALE : none(SALE), `${label}: dinheiro da venda`);
      assert.deepEqual(
        got.compromisso,
        [seesCommitment ? compromissoValue : "SEGURO", compromissoValue, seesCommitment ? compromissoValue : "SEGURO"],
        `${label}: termo de compromisso`,
      );
      assert.equal(got.shape, reference.shape, `${label}: a mesma forma, com ou sem valor`);
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
});
