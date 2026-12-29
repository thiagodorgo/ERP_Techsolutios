import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { readSettledCteLedgerInTx } from "../src/modules/fiscal/cte-reservation.repository.js";
import { reserveCteNumberInTx } from "../src/modules/fiscal/fiscal-sequence.repository.js";
import { classifyConfirmedCteTransportRoute } from "../src/modules/fiscal/fiscal-document.types.js";
import { buildRecipientFromRole, parseCteIssueBody } from "../src/modules/fiscal/fiscal-document.validators.js";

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

function ledger(first: string, second: string, settled = true) {
  const rows = [
    { id: chargeIds[0], total_amount: new Prisma.Decimal(first), currency: "BRL", settled_at: new Date() },
    { id: chargeIds[1], total_amount: new Prisma.Decimal(second), currency: "BRL", settled_at: settled ? new Date() : null },
  ];
  return { async $queryRaw<T>(): Promise<T> { return rows as T; } };
}

test("T-02 soma os valores brutos persistidos do CT-e com Decimal", async () => {
  const result = await readSettledCteLedgerInTx(ledger("80.01", "39.99"), ledgerScope, chargeIds);
  assert.equal(result.total.toFixed(2), "120.00");
  assert.equal(result.currency, "BRL");
  assert.equal(result.amounts.get(chargeIds[0]!)?.toFixed(2), "80.01");
});

test("T-02b um encargo pendente impede a reserva de todo o conjunto", async () => {
  await assert.rejects(readSettledCteLedgerInTx(ledger("80.00", "40.00", false), ledgerScope, chargeIds),
    { statusCode: 422, reason: "charge_not_settled" });
});

test("T-04 CT-e congela telefone e IE do proprietário CNPJ sem afetar NFS-e", () => {
  const now = new Date("2026-12-29T10:00:00Z");
  const role = {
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
