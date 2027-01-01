import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { assertTransportDiscountWithinNet, InMemoryChargeRepository } from "../src/modules/charging/charge.repository.js";
import { parseMoney } from "../src/modules/charging/charge.validators.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { readSettledCteLedgerInTx } from "../src/modules/fiscal/cte-reservation.repository.js";
import { reserveCteNumberInTx } from "../src/modules/fiscal/fiscal-sequence.repository.js";
import { classifyConfirmedCteTransportRoute } from "../src/modules/fiscal/fiscal-document.types.js";
import { buildRecipientFromRole, parseCteIssueBody } from "../src/modules/fiscal/fiscal-document.validators.js";

test("P-03-9 recusa desconto acima do líquido do transporte sem gravar cobrança ou evento", async () => {
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const impound = new InMemoryImpoundRepository();
  const charges = new InMemoryChargeRepository(impound);
  const service = new ChargeService(charges, async () => undefined, undefined, undefined, undefined,
    undefined, undefined, async () => ({}));
  const { id: processId } = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria", completedAt: new Date(),
  });
  const transport = await charges.createManualCharge({
    tenantId, processId, kind: "REMOVAL", unitAmount: "120.00", totalAmount: "120.00",
    quantity: "1.00", currency: "BRL", occurredAt: new Date(),
  });
  const adjust = (amount: string) => service.createManual(actor, processId, {
    kind: "ADJUSTMENT", unit_amount: amount, total_amount: `-${amount}`, adjustment_of_charge_id: transport.id,
  });
  const state = async () => ({
    charges: await charges.listCharges({ tenantId, processId }),
    events: await impound.listEvents(tenantId, processId),
  });
  const before = await state();
  await assert.rejects(adjust("150.00"), {
    statusCode: 422, reason: "transport_discount_exceeds_net",
    message: "O desconto excede o valor líquido do transporte.",
  });
  assert.deepEqual(await state(), before);

  await adjust("20.00");
  const afterPartial = await state();
  await assert.rejects(adjust("100.01"), { statusCode: 422, reason: "transport_discount_exceeds_net" });
  assert.deepEqual(await state(), afterPartial);
  assert.equal((await adjust("100.00")).totalAmount, "-100.00");
});

test("T-G2 P-03-9: soma do razão preserva um centavo em valores aceitos pelo parser", () => {
  const transport = { id: "transporte", kind: "REMOVAL", currency: "BRL", totalAmount: "1.00" } as const;
  const count = 9010;
  const magnitude = "9999999999.98";
  const adjustment = (totalAmount: string) => ({
    id: randomUUID(), kind: "ADJUSTMENT" as const, adjustmentOfChargeId: transport.id, currency: "BRL",
    totalAmount: parseMoney(totalAmount, "totalAmount", true),
  });
  const lines = [
    transport, ...Array.from({ length: count }, () => adjustment(magnitude)), adjustment("-0.01"),
    ...Array.from({ length: count }, () => adjustment(`-${magnitude}`)),
  ];
  const exactCents = lines.reduce((sum, line) => sum + BigInt(line.totalAmount.replace(".", "")), 0n);
  assert.equal(exactCents, 99n);
  const discount = {
    ...adjustment("-1.00"), tenantId: randomUUID(), processId: randomUUID(),
    quantity: "1.00", unitAmount: "1.00", occurredAt: new Date(),
  };
  assert.throws(() => assertTransportDiscountWithinNet(discount, lines),
    { statusCode: 422, reason: "transport_discount_exceeds_net" });
  assert.doesNotThrow(() => assertTransportDiscountWithinNet({ ...discount, totalAmount: "-0.99" }, lines));
});

const valid = {
  recipientRole: "OWNER",
  client_action_id: "action-123",
  origin: { city: "Campinas", uf: "SP", ibge: "3509502" },
  destination: { city: "Curitiba", uf: "PR", ibge: "4106902" },
};

test("T-03 classifica pelo IBGE confirmado, não pela grafia da cidade", () => {
  const sameMunicipality = parseCteIssueBody({
    ...valid,
    destination: { city: "CAMPINAS", uf: "SP", ibge: valid.origin.ibge },
  });
  assert.equal(classifyConfirmedCteTransportRoute(sameMunicipality.origin, sameMunicipality.destination), "NFSE");

  const namesakes = parseCteIssueBody({
    ...valid,
    origin: { city: "Bom Jesus", uf: "PI", ibge: "2201908" },
    destination: { city: "Bom Jesus", uf: "RS", ibge: "4302502" },
  });
  assert.equal(classifyConfirmedCteTransportRoute(namesakes.origin, namesakes.destination), "CTE");
});

test("T-03 preserva trajeto e ignora valores e identidade externos", () => {
  assert.deepEqual(parseCteIssueBody({ ...valid, amount: 10, totalAmount: 10, tenantId: "externo", issuer: "externo" }), {
    recipientRole: "OWNER", clientActionId: "action-123", origin: valid.origin, destination: valid.destination,
  });
});

test("T-03 rejeita campos de trajeto incompletos ou inválidos sem eco", () => {
  for (const endpoint of ["origin", "destination"] as const) {
    for (const [field, value] of [["city", ""], ["uf", "XX"], ["ibge", "123456"]] as const) {
      const body = { ...valid, [endpoint]: { ...valid[endpoint], [field]: value } };
      assert.throws(() => parseCteIssueBody(body), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(`${endpoint}\\.${field}`));
        if (value) assert.ok(!error.message.includes(value));
        assert.equal((error as Error & { statusCode: number }).statusCode, 422);
        return true;
      });
    }
  }
});

test("T-03 valida papel e chave da ação", () => {
  assert.throws(() => parseCteIssueBody({ ...valid, recipientRole: "OTHER" }), /recipientRole/);
  assert.throws(() => parseCteIssueBody({ ...valid, client_action_id: "short" }), /client_action_id/);
});

const key = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  issuerDocument: "00000000000000",
  series: "007",
  environment: "HOMOLOGATION",
};

test("T-06 o número atribuído é a posição anterior ao incremento da série", async () => {
  const values: unknown[] = [];
  const tx = {
    async $queryRaw<T>(_statement: TemplateStringsArray, ...parameters: unknown[]): Promise<T> {
      values.push(...parameters);
      return [{ next_number: 42 }] as T;
    },
  };
  assert.equal(await reserveCteNumberInTx(tx, key), 41);
  assert.deepEqual(values, [key.tenantId, key.issuerDocument, key.series, key.environment]);
});

test("T-08 série ainda não confirmada recusa a reserva sem criar contador", async () => {
  const tx = { async $queryRaw<T>(): Promise<T> { return [] as T; } };
  await assert.rejects(reserveCteNumberInTx(tx, key), { statusCode: 422, reason: "sequence_not_initialized" });
});

const chargeIds = ["00000000-0000-4000-8000-000000000011", "00000000-0000-4000-8000-000000000012"];
const ledgerScope = { tenantId: key.tenantId, processId: "00000000-0000-4000-8000-000000000002" };

function ledger(first: string, second: string, settled = true, adjustments: readonly Record<string, unknown>[] = []) {
  const now = new Date("2027-01-01T12:00:00Z");
  const rows = [
    { id: chargeIds[0], total_amount: new Prisma.Decimal(first), currency: "BRL", settled_at: now },
    { id: chargeIds[1], total_amount: new Prisma.Decimal(second), currency: "BRL", settled_at: settled ? now : null },
    ...adjustments,
  ].map((row) => ({
    kind: "REMOVAL", client_action_id: null, adjustment_of_charge_id: null, created_at: now, updated_at: now,
    ...row,
  }));
  return {
    async $queryRaw<T>(statement: TemplateStringsArray): Promise<T> {
      // Reproduz a seleção SQL antiga: ajustes não pedidos não eram lidos.
      return (statement.join("").includes("AND id IN")
        ? rows.filter((row) => chargeIds.includes(String(row.id))) : rows) as T;
    },
  };
}

function ledgerAdjustment(amount: string, overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(), kind: "ADJUSTMENT", total_amount: new Prisma.Decimal(amount), currency: "BRL",
    settled_at: null, adjustment_of_charge_id: chargeIds[0], ...overrides,
  };
}

test("P-CTE-VALOR-LIQUIDO desconta o ajuste quitado do item e do total, sem duplicar acréscimos", async () => {
  const result = await readSettledCteLedgerInTx(ledger("80.01", "39.99", true, [
    ledgerAdjustment("-30.00"), ledgerAdjustment("10.00"),
  ]), ledgerScope, chargeIds);
  assert.equal(result.amounts.get(chargeIds[0]!)?.toFixed(2), "60.01");
  assert.equal(result.amounts.get(chargeIds[1]!)?.toFixed(2), "39.99");
  assert.equal(result.total.toFixed(2), "100.00");
});

test("P-CTE-VALOR-LIQUIDO ignora desconto posterior à quitação, outra moeda e outro encargo", async () => {
  const result = await readSettledCteLedgerInTx(ledger("80.01", "39.99", true, [
    ledgerAdjustment("-10.00", { created_at: new Date("2027-01-01T12:00:01Z") }),
    ledgerAdjustment("-10.00", { currency: "USD" }),
    ledgerAdjustment("-10.00", { adjustment_of_charge_id: randomUUID() }),
  ]), ledgerScope, chargeIds);
  assert.equal(result.total.toFixed(2), "120.00");
});

test("P-CTE-VALOR-LIQUIDO não soma acréscimo independente no encargo original", async () => {
  const result = await readSettledCteLedgerInTx(ledger("80.01", "39.99", true, [ledgerAdjustment("10.00")]), ledgerScope, chargeIds);
  assert.equal(result.total.toFixed(2), "120.00");
});

test("P-CTE-VALOR-LIQUIDO acréscimo selecionado usa a quitação do encargo que o cobre", async () => {
  const now = new Date("2027-01-01T12:00:00Z");
  const common = { currency: "BRL", client_action_id: null, created_at: now, updated_at: now };
  const rows = [
    { ...common, id: chargeIds[0], kind: "REMOVAL", total_amount: new Prisma.Decimal("80.01"), settled_at: now, adjustment_of_charge_id: null },
    { ...common, id: chargeIds[1], kind: "ADJUSTMENT", total_amount: new Prisma.Decimal("20.00"), settled_at: null, adjustment_of_charge_id: chargeIds[0] },
  ];
  const tx = { async $queryRaw<T>(): Promise<T> { return rows as T; } };
  const result = await readSettledCteLedgerInTx(tx, ledgerScope, chargeIds);
  assert.equal(result.total.toFixed(2), "100.01");
  assert.equal(result.amounts.get(chargeIds[1]!)?.toFixed(2), "20.00");
});

test("P-CTE-VALOR-LIQUIDO estorno do transporte impede emissão do encargo e do acréscimo", async () => {
  const now = new Date("2027-01-01T12:00:00Z");
  const common = { currency: "BRL", client_action_id: null, created_at: now, updated_at: now };
  const rows = [
    { ...common, id: chargeIds[0], kind: "REMOVAL", total_amount: new Prisma.Decimal("80.01"), settled_at: now as Date | null, adjustment_of_charge_id: null },
    { ...common, id: chargeIds[1], kind: "ADJUSTMENT", total_amount: new Prisma.Decimal("20.00"), settled_at: null, adjustment_of_charge_id: chargeIds[0] },
  ];
  const tx = { async $queryRaw<T>(): Promise<T> { return rows as T; } };
  assert.equal((await readSettledCteLedgerInTx(tx, ledgerScope, chargeIds)).total.toFixed(2), "100.01");
  rows[0]!.settled_at = null;
  const state = () => rows.map((row) => ({ ...row, total_amount: row.total_amount.toFixed(2) }));
  const before = state();
  for (const ids of [[chargeIds[0]!], [chargeIds[1]!], chargeIds]) {
    await assert.rejects(readSettledCteLedgerInTx(tx, ledgerScope, ids),
      { statusCode: 422, reason: "charge_not_settled" });
  }
  assert.deepEqual(state(), before);
});

test("P-CTE-VALOR-LIQUIDO recusa item zerado pelo desconto antes de reservar", async () => {
  await assert.rejects(readSettledCteLedgerInTx(ledger("80.01", "39.99", true, [ledgerAdjustment("-80.01")]), ledgerScope, chargeIds),
    { statusCode: 422, reason: "cte_without_billable_transport" });
});

test("P-CTE-VALOR-LIQUIDO recusa seleção ausente, repetida ou incompleta", async () => {
  for (const ids of [[], [chargeIds[0]!, chargeIds[0]!], [...chargeIds, randomUUID()]]) {
    await assert.rejects(readSettledCteLedgerInTx(ledger("80.01", "39.99"), ledgerScope, ids),
      { statusCode: 422, reason: "cte_without_billable_transport" });
  }
});

test("P-CTE-VALOR-LIQUIDO mantém centavos exatos no limite monetário", async () => {
  const result = await readSettledCteLedgerInTx(ledger("9999999999.99", "0.01", true, [ledgerAdjustment("-0.01")]), ledgerScope, chargeIds);
  assert.equal(result.total.toFixed(2), "9999999999.99");
});

test("P-CTE-VALOR-LIQUIDO preserva a recusa de moedas distintas", async () => {
  const rows = [
    { id: chargeIds[0], kind: "REMOVAL", total_amount: new Prisma.Decimal("80.01"), currency: "BRL", settled_at: new Date() },
    { id: chargeIds[1], kind: "REMOVAL", total_amount: new Prisma.Decimal("39.99"), currency: "USD", settled_at: new Date() },
  ];
  const tx = { async $queryRaw<T>(): Promise<T> { return rows as T; } };
  await assert.rejects(readSettledCteLedgerInTx(tx, ledgerScope, chargeIds), { statusCode: 422, reason: "cte_mixed_currency" });
});

test("T-02 soma os valores persistidos do CT-e sem ajustes com Decimal", async () => {
  const result = await readSettledCteLedgerInTx(ledger("80.01", "39.99"), ledgerScope, chargeIds);
  assert.equal(result.total.toFixed(2), "120.00");
  assert.equal(result.currency, "BRL");
  assert.equal(result.amounts.get(chargeIds[0]!)?.toFixed(2), "80.01");
});

test("T-02b um encargo pendente impede a reserva de todo o conjunto", async () => {
  await assert.rejects(readSettledCteLedgerInTx(ledger("80.00", "40.00", false), ledgerScope, chargeIds),
    { statusCode: 422, reason: "charge_not_settled" });
});

function ownerRole() {
  const now = new Date("2026-12-29T10:00:00Z");
  return {
    id: "role", tenantId: key.tenantId, processId: ledgerScope.processId, partyId: "party",
    role: "OWNER", source: "test", effectiveAt: now, createdAt: now,
    snapshot: {
      displayName: "Tomador sintético", documentType: "CNPJ" as const, documentKey: "11222333000181",
      recordedAt: now.toISOString(), documents: [],
      contacts: [
        { kind: "ADDRESS" as const, source: "test", street: "Rua Exemplo", city: "Campinas",
          state: "SP", neighborhood: "Centro", postalCode: "13010000", ibgeCode: "3509502" },
        { kind: "PHONE" as const, source: "test", phone: "1930000000" },
      ],
    },
  };
}

test("T-04 CT-e congela telefone e IE do proprietário CNPJ sem afetar NFS-e", () => {
  const role = ownerRole();
  assert.equal(buildRecipientFromRole(role).number, "S/N");
  assert.throws(() => buildRecipientFromRole(role, {}), { reason: "recipient_fields_missing", statusCode: 422 });
  const input = parseCteIssueBody({ ...valid, stateRegistration: " 123456789 " });
  const recipient = buildRecipientFromRole(role, input);
  assert.equal(recipient.number, "S/N");
  assert.equal(recipient.phone, "1930000000");
  assert.equal(recipient.stateRegistration, "123456789");
  const forDifferentRole = buildRecipientFromRole({ ...role, role: "ATTORNEY" }, {});
  assert.equal(forDifferentRole.stateRegistration, undefined);
  const withoutPhone = { ...role, snapshot: { ...role.snapshot, contacts: role.snapshot.contacts.slice(0, 1) } };
  assert.throws(() => buildRecipientFromRole(withoutPhone, { stateRegistration: "123456789" }), /phone/);
  const foreign = { ...role, snapshot: { ...role.snapshot, documentType: "FOREIGN" as const } };
  assert.throws(() => buildRecipientFromRole(foreign, {}), { reason: "foreign_recipient_fiscal_review", statusCode: 422 });
});

test("T-08 confirma última autorização, audita uma vez e conserva contador no replay", async () => {
  const { initializeCteSequenceInTx } = await import("../src/modules/fiscal/fiscal-sequence.repository.js");
  const confirmedAt = new Date("2026-12-30T10:00:00Z");
  const row = { confirmed_last_number: 41, next_number: 42, initialized_at: confirmedAt };
  let stored = false;
  const audits: Array<unknown> = [];
  const tx = {
    fiscalSequence: {
      async createMany({ data }: { data: unknown }) {
        if (stored) return { count: 0 };
        assert.deepEqual(data, {
          tenant_id: key.tenantId, issuer_document: key.issuerDocument,
          document_type: "CTE", model: 57, series: key.series, environment: key.environment,
          confirmed_last_number: 41, next_number: 42, confirmed_by: "actor", initialized_at: confirmedAt,
        });
        stored = true;
        return { count: 1 };
      },
      async findUniqueOrThrow() { return row; },
    },
    auditLog: { async create(input: unknown) { audits.push(input); } },
  } as unknown as Parameters<typeof initializeCteSequenceInTx>[0];
  const input = { key, profileId: "profile", actorId: "actor", confirmedLastNumber: 41, now: confirmedAt };
  assert.deepEqual(await initializeCteSequenceInTx(tx, input), {
    confirmedLastNumber: 41, nextNumber: 42, initializedAt: confirmedAt, replayed: false,
  });
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0], { data: {
    tenant_id: key.tenantId, actor_user_id: "actor", action: "fiscal.cte_sequence.initialized",
    entity: "fiscal_cte_profile", entity_id: "profile", created_at: confirmedAt,
    metadata: { confirmedLastNumber: 41 },
  } });
  row.next_number = 44;
  assert.equal((await initializeCteSequenceInTx(tx, input)).nextNumber, 44);
  await assert.rejects(initializeCteSequenceInTx(tx, { ...input, confirmedLastNumber: 700 }), {
    statusCode: 409, reason: "cte_sequence_confirmation_conflict",
  });
  assert.equal(audits.length, 1);
});

test("T-08 ignora contador histórico e identidade enviada no corpo", async () => {
  const { parseCteSequenceBody } = await import("../src/modules/fiscal/fiscal-document.validators.js");
  const profileId = "00000000-0000-4000-8000-000000000010";
  assert.deepEqual(parseCteSequenceBody({ profile_id: profileId, confirmed_last_number: 41,
    issuer_document: "externo", tenant_id: "externo", legacy_counter: 700 }), { profileId, confirmedLastNumber: 41 });
  assert.throws(() => parseCteSequenceBody({ profile_id: profileId, legacy_counter: 700 }), {
    statusCode: 422, reason: "cte_last_authorization_invalid",
  });
});

test("T-08 exige gestão fiscal e alcance da organização antes de gravar", async () => {
  const { FiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
  const { InMemoryFiscalRepository } = await import("../src/modules/fiscal/fiscal.repository.js");
  const { FiscalError } = await import("../src/modules/fiscal/fiscal.types.js");
  const { parseCteSequenceBody } = await import("../src/modules/fiscal/fiscal-document.validators.js");
  const body = { profile_id: "00000000-0000-4000-8000-000000000010", confirmed_last_number: 41 };
  const actor = { tenantId: key.tenantId, userId: "actor", roles: [], permissions: ["fiscal_config:manage"] };
  let wholeOrganization = false;
  const trace: string[] = [];
  const tx = {} as Prisma.TransactionClient;
  const service = new FiscalService(new InMemoryFiscalRepository(), undefined, undefined, {
    async assertOrganizationWide(_actor, activeTx) {
      assert.equal(activeTx, tx);
      trace.push("scope");
      if (!wholeOrganization) throw new FiscalError(403, "FORBIDDEN", "fiscal_scope_forbidden", "Escopo insuficiente.");
    },
  }, undefined, undefined, undefined, {
    async initialize(_actor, raw, authorize) {
      await authorize(tx);
      const input = parseCteSequenceBody(raw);
      trace.push("write");
      return { confirmedLastNumber: input.confirmedLastNumber, nextNumber: input.confirmedLastNumber + 1,
        initializedAt: new Date(0), replayed: false };
    },
  });

  await assert.rejects(service.initializeCteSequence({ ...actor, permissions: [] }, body), { statusCode: 403 });
  assert.deepEqual(trace, []);
  await assert.rejects(service.initializeCteSequence(actor, body), { statusCode: 403 });
  assert.deepEqual(trace, ["scope"]);
  wholeOrganization = true;
  assert.equal((await service.initializeCteSequence(actor, body)).nextNumber, 42);
  assert.deepEqual(trace, ["scope", "scope", "write"]);
});

test("T-16 CT-e valida a IE antes de recusar a emissão fechada, sem gravar", async () => {
  const { FiscalDocumentService } = await import("../src/modules/fiscal/fiscal-document.service.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const actor = { tenantId, userId, roles: ["finance"], permissions: ["fiscal_documents:issue", "screen:patios:processo:cte"] };
  const role = { ...ownerRole(), tenantId, processId };
  const repository = {
    async findLatest() {
      return { tenantId, processId, confirmedByUserId: userId, confirmedAt: new Date(),
        version: 1, origin: valid.origin, destination: valid.destination };
    },
    async lockProcess() { assert.fail("O canal fechado não inicia escrita."); },
    async insert() { assert.fail("O canal fechado não grava confirmação."); },
  };
  const service = new FiscalDocumentService(
    {} as never, {} as never, { findActiveByRole: async () => [role] } as never, {} as never,
    undefined, undefined, undefined, undefined, undefined, undefined,
    (_scope, _user, write, action) => { assert.equal(write, false); return action(repository); },
  );
  const issue = (body: unknown) => Promise.resolve().then(() => service.issueCte(actor, processId, body));
  const request = { ...valid, confirmationVersion: 1 };
  await assert.rejects(issue(request), { statusCode: 422, reason: "recipient_fields_missing" });
  await assert.rejects(issue({ ...request, stateRegistration: "123456789" }), { statusCode: 503, reason: "cte_dispatch_closed" });
  await assert.rejects(issue({ ...request, confirmationVersion: 2 }), { statusCode: 422, reason: "cte_route_confirmation_mismatch" });
});
