import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { contatoEmail } from "./helpers/pessoa-completa.js";

// Pendência B1 da conferência do #716: o cadastro de pessoa com espécie, endereço, telefone, e-mail ou RG/IE
// falhava no caminho Prisma de produção (`Unknown argument tenant_id` nos creates aninhados). Esta suíte
// exercita o mesmo caminho que `createDefaultPartyService` usa com CORE_SAAS_PERSISTENCE=prisma:
// PartyService + RlsPrismaPartyRepository, contra o Postgres real.

const rawConnection = process.env.DATABASE_URL;

if (!rawConnection) {
  test("cadastro de pessoa com dados aninhados no caminho Prisma", {
    skip: "Defina DATABASE_URL para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const { prisma } = await import("../src/database/prisma.js");
  const { RlsPrismaPartyRepository } = await import("../src/modules/parties/party-prisma.repository.js");
  const { PartyService } = await import("../src/modules/parties/party.service.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const service = new PartyService(new RlsPrismaPartyRepository(prisma));

  const fixture = { tenantA: "", tenantB: "" };
  const permissions = ["parties:read", "parties:read_personal", "parties:create", "parties:update"];
  const actorOf = (tenantId: string) => ({
    tenantId,
    userId: "00000000-0000-4000-8000-0000000001a9",
    roles: ["tenant_admin"],
    permissions,
  });

  before(async () => {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `Pessoas aninhadas A ${suffix}`, slug: `pessoas-aninhadas-a-${suffix}` } });
    const tenantB = await prisma.tenant.create({ data: { name: `Pessoas aninhadas B ${suffix}`, slug: `pessoas-aninhadas-b-${suffix}` } });
    fixture.tenantA = tenantA.id;
    fixture.tenantB = tenantB.id;
  });

  after(async () => {
    try {
      for (const tenantId of [fixture.tenantA, fixture.tenantB]) {
        if (!tenantId) continue;
        // Limpeza sob o contexto da própria organização: vale com superusuário e com papel sem bypass de RLS.
        await withTenantRls(prisma, tenantId, async (tx) => {
          await tx.partyContact.deleteMany({ where: { tenant_id: tenantId } });
          await tx.partyDocument.deleteMany({ where: { tenant_id: tenantId } });
          await tx.partyKind.deleteMany({ where: { tenant_id: tenantId } });
          await tx.party.deleteMany({ where: { tenant_id: tenantId } });
        });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  const granular: Record<string, Record<string, unknown>> = {
    "só a espécie": { kinds: ["CLIENT"] },
    "só o endereço": { contacts: [{ kind: "ADDRESS", source: "OPERATOR", street: "Rua Sintetica", city: "Cidade Sintetica", state: "SP" }] },
    "só o telefone": { contacts: [{ kind: "PHONE", source: "OPERATOR", phone: "11999990000" }] },
    "só o e-mail": { contacts: [{ kind: "EMAIL", source: "OPERATOR", email: "pessoa@example.invalid" }] },
    "só o RG": { documents: [{ type: "RG", value: "123456789", source: "OPERATOR" }] },
  };

  for (const [label, extra] of Object.entries(granular)) {
    test(`cadastra pessoa com ${label}`, async () => {
      const party = await service.create(actorOf(fixture.tenantA), {
        kind: "PERSON",
        display_name: `Sonda ${label}`,
        document_type: "NONE",
        document_absence_reason: "Documento não apresentado",
        ...extra,
        contacts: [...((extra.contacts as unknown[] | undefined) ?? []), contatoEmail()],
      });
      const expectedKinds = (extra.kinds as string[] | undefined) ?? [];
      const expectedContacts = ((extra.contacts as unknown[] | undefined)?.length ?? 0) + 1;
      const expectedDocuments = (extra.documents as unknown[] | undefined)?.length ?? 0;
      assert.deepEqual(party.kinds, expectedKinds);
      assert.equal(party.contacts.length, expectedContacts);
      assert.equal(party.documents.length, expectedDocuments);
    });
  }

  test("cadastro completo grava tudo na organização do ator, nunca na do corpo", async () => {
    const party = await service.create(actorOf(fixture.tenantA), {
      tenant_id: fixture.tenantB,
      tenantId: fixture.tenantB,
      kind: "PERSON",
      display_name: "Pessoa Sintetica Completa",
      trade_name: "Fantasia Sintetica",
      document_type: "CPF",
      document: "52998224725",
      kinds: ["CLIENT", "SUPPLIER"],
      notes: "Observação sintética",
      documents: [{ type: "IE", value: "110042490114", source: "OPERATOR", tenant_id: fixture.tenantB }],
      contacts: [
        { kind: "ADDRESS", source: "OPERATOR", street: "Rua Sintetica Completa", number: "10", city: "Cidade Sintetica", state: "SP", postal_code: "01001000", tenant_id: fixture.tenantB },
        { kind: "PHONE", source: "OPERATOR", phone: "11988887777" },
        { kind: "EMAIL", source: "OPERATOR", email: "completa@example.invalid" },
      ],
    });

    assert.equal(party.tenantId, fixture.tenantA);
    assert.deepEqual([...party.kinds].sort(), ["CLIENT", "SUPPLIER"]);
    assert.deepEqual(party.contacts.map((contact) => contact.kind).sort(), ["ADDRESS", "EMAIL", "PHONE"]);
    assert.deepEqual(party.documents.map((document) => document.type), ["IE"]);

    const [kinds, contacts, documents] = await withTenantRls(prisma, fixture.tenantA, (tx) => Promise.all([
      tx.partyKind.findMany({ where: { party_id: party.id }, select: { tenant_id: true } }),
      tx.partyContact.findMany({ where: { party_id: party.id }, select: { tenant_id: true } }),
      tx.partyDocument.findMany({ where: { party_id: party.id }, select: { tenant_id: true } }),
    ]));
    assert.equal(kinds.length, 2);
    assert.equal(contacts.length, 3);
    assert.equal(documents.length, 1);
    for (const row of [...kinds, ...contacts, ...documents]) assert.equal(row.tenant_id, fixture.tenantA);

    await assert.rejects(service.get(actorOf(fixture.tenantB), party.id), (error: unknown) => (error as { code?: string }).code === "PARTY_NOT_FOUND");
    const registryB = await service.registry(actorOf(fixture.tenantB), { search: "Completa" });
    assert.equal(registryB.total, 0);
    const childrenInB = await withTenantRls(prisma, fixture.tenantB, (tx) => Promise.all([
      tx.partyKind.count({ where: { tenant_id: fixture.tenantB } }),
      tx.partyContact.count({ where: { tenant_id: fixture.tenantB } }),
      tx.partyDocument.count({ where: { tenant_id: fixture.tenantB } }),
      tx.party.count({ where: { tenant_id: fixture.tenantB } }),
    ]));
    assert.deepEqual(childrenInB, [0, 0, 0, 0]);
  });
}
