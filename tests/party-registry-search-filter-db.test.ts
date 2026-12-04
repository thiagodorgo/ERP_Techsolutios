import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { PartyRegistryFilter } from "../src/modules/parties/party.types.js";

const rawConnection = process.env.DATABASE_URL;

if (!rawConnection) {
  test("B-LEG-M08-02 · A1: registry combina busca e filtro no caminho Prisma", {
    skip: "Defina DATABASE_URL para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const { prisma } = await import("../src/database/prisma.js");
  const { PrismaPartyRepository } = await import("../src/modules/parties/party-prisma.repository.js");
  const repository = new PrismaPartyRepository(prisma);

  const fixture = { tenantA: "", tenantB: "", a1: "", a2: "", a3: "", a4: "", a5: "", b1: "" };

  const address = (street: string) => ({
    kind: "ADDRESS",
    source: "test",
    street,
    city: "Sao Paulo",
    state: "SP",
  });

  before(async () => {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `A1 Pessoas ${suffix}`, slug: `a1-pessoas-${suffix}` } });
    const tenantB = await prisma.tenant.create({ data: { name: `A1 Pessoas B ${suffix}`, slug: `a1-pessoas-b-${suffix}` } });
    fixture.tenantA = tenantA.id;
    fixture.tenantB = tenantB.id;

    const a1 = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "Sonda Alfa", document_type: "NONE", document_key: null,
        identity_confidence: "PROVISIONAL", is_active: true,
        kinds: { create: [{ kind: "CLIENT" }] },
        contacts: { create: [address("Rua Sintetica Um")] },
      },
    });
    const a2 = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "Bravo Loja", trade_name: "Sonda Fantasia",
        document_type: "CPF", document_key: "11122233344", identity_confidence: "PROVISIONAL", is_active: true,
        kinds: { create: [{ kind: "SUPPLIER" }] },
        contacts: { create: [address("Rua Sintetica Dois")] },
        documents: { create: [{ type: "CPF", value: "11122233344", source: "test" }] },
      },
    });
    const a3 = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "Charlie Tres", document_type: "CPF", document_key: "99988877766",
        identity_confidence: "PROVISIONAL", is_active: true,
        kinds: { create: [{ kind: "CLIENT" }] },
        contacts: { create: [address("Rua Sintetica Tres")] },
        documents: { create: [{ type: "CPF", value: "99988877766", source: "test" }] },
      },
    });
    const a4 = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "Delta Quatro", document_type: "NONE", document_key: null,
        identity_confidence: "PROVISIONAL", is_active: false,
        kinds: { create: [{ kind: "CLIENT" }] },
      },
    });
    const a5 = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "Sonda Eco", document_type: "CPF", document_key: "55566677788",
        identity_confidence: "CONFIRMED", is_active: true,
        kinds: { create: [{ kind: "CLIENT" }] },
        contacts: { create: [address("Rua Sintetica Cinco")] },
        documents: { create: [{ type: "CPF", value: "55566677788", source: "test" }] },
      },
    });
    const b1 = await prisma.party.create({
      data: {
        tenant_id: tenantB.id, kind: "PERSON", display_name: "Sonda Intrusa", document_type: "NONE", document_key: null,
        identity_confidence: "PROVISIONAL", is_active: true,
        kinds: { create: [{ kind: "CLIENT" }] },
        contacts: { create: [address("Rua Sintetica Outra")] },
      },
    });
    fixture.a1 = a1.id;
    fixture.a2 = a2.id;
    fixture.a3 = a3.id;
    fixture.a4 = a4.id;
    fixture.a5 = a5.id;
    fixture.b1 = b1.id;

    const profile = await prisma.jurisdictionProfile.create({
      data: { tenant_id: tenantA.id, name: `Perfil Sintetico ${suffix}`, scope: "PUBLIC_AGREEMENT" },
    });
    const process = await prisma.impoundProcess.create({
      data: {
        tenant_id: tenantA.id, profile_id: profile.id, origin_authority: "Autoridade Sintetica",
        vehicle_unidentified: true, unidentified_reason: "Em identificacao",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      },
    });
    await prisma.processPartyRole.create({
      data: { tenant_id: tenantA.id, process_id: process.id, party_id: a1.id, role: "OWNER", snapshot: {}, source: "test" },
    });
    await prisma.processPartyRole.create({
      data: { tenant_id: tenantA.id, process_id: process.id, party_id: a5.id, role: "OWNER", snapshot: {}, source: "test", ended_at: new Date() },
    });
  });

  after(async () => {
    try {
      for (const tenantId of [fixture.tenantA, fixture.tenantB]) {
        if (!tenantId) continue;
        await prisma.processPartyRole.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyContact.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyDocument.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyKind.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.party.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  const run = (tenantId: string, filter: PartyRegistryFilter, options: { search?: string; kind?: string; page?: number; pageSize?: number } = {}) =>
    repository.registry({
      tenantId,
      filter,
      page: options.page ?? 1,
      pageSize: options.pageSize ?? 25,
      ...(options.search !== undefined ? { search: options.search } : {}),
      ...(options.kind !== undefined ? { kind: options.kind } : {}),
    });
  const ids = (result: Awaited<ReturnType<typeof repository.registry>>) => result.rows.map((row) => row.party.id);

  test("busca + no_document compõem AND na lista e no total", async () => {
    const result = await run(fixture.tenantA, "no_document", { search: "Sonda" });
    assert.deepEqual(ids(result), [fixture.a2, fixture.a1]);
    assert.equal(result.total, 2);
    assert.deepEqual(result.summary, { active: 4, noDocument: 4, noAddress: 1, withProcess: 1 });
  });

  test("busca insensitive + no_document mantém a conjunção", async () => {
    const result = await run(fixture.tenantA, "no_document", { search: "sonda" });
    assert.deepEqual(ids(result), [fixture.a2, fixture.a1]);
    assert.equal(result.total, 2);
  });

  test("busca numérica casa só o ramo document_key", async () => {
    const result = await run(fixture.tenantA, "no_document", { search: "888777" });
    assert.deepEqual(ids(result), [fixture.a3]);
    assert.equal(result.total, 1);
  });

  test("busca inexistente + no_document devolve vazio e total 0", async () => {
    const result = await run(fixture.tenantA, "no_document", { search: "NaoExiste" });
    assert.deepEqual(ids(result), []);
    assert.equal(result.total, 0);
  });

  test("no_document sem busca segue devolvendo o indicador inteiro", async () => {
    const result = await run(fixture.tenantA, "no_document");
    assert.deepEqual(ids(result), [fixture.a2, fixture.a3, fixture.a4, fixture.a1]);
    assert.equal(result.total, 4);
  });

  test("busca + all e busca + active preservam os três ramos da busca", async () => {
    const all = await run(fixture.tenantA, "all", { search: "Sonda" });
    assert.deepEqual(ids(all), [fixture.a2, fixture.a1, fixture.a5]);
    assert.equal(all.total, 3);
    const active = await run(fixture.tenantA, "active", { search: "Sonda" });
    assert.deepEqual(ids(active), [fixture.a2, fixture.a1, fixture.a5]);
    assert.equal(active.total, 3);
  });

  test("busca + inactive compõe", async () => {
    const delta = await run(fixture.tenantA, "inactive", { search: "Delta" });
    assert.deepEqual(ids(delta), [fixture.a4]);
    assert.equal(delta.total, 1);
    const sonda = await run(fixture.tenantA, "inactive", { search: "Sonda" });
    assert.deepEqual(ids(sonda), []);
    assert.equal(sonda.total, 0);
  });

  test("busca + no_address compõe", async () => {
    const sonda = await run(fixture.tenantA, "no_address", { search: "Sonda" });
    assert.deepEqual(ids(sonda), []);
    assert.equal(sonda.total, 0);
    const semBusca = await run(fixture.tenantA, "no_address");
    assert.deepEqual(ids(semBusca), [fixture.a4]);
    assert.equal(semBusca.total, 1);
  });

  test("busca + with_process considera só vínculos vigentes", async () => {
    const result = await run(fixture.tenantA, "with_process", { search: "Sonda" });
    assert.deepEqual(ids(result), [fixture.a1]);
    assert.equal(result.total, 1);
    assert.equal(result.rows[0]?.activeProcessCount, 1);
    const semBusca = await run(fixture.tenantA, "with_process");
    assert.deepEqual(ids(semBusca), [fixture.a1]);
    assert.equal(semBusca.total, 1);
  });

  test("espécie vigente + busca + filtro compõem", async () => {
    const client = await run(fixture.tenantA, "no_document", { search: "Sonda", kind: "CLIENT" });
    assert.deepEqual(ids(client), [fixture.a1]);
    assert.equal(client.total, 1);
    const supplier = await run(fixture.tenantA, "all", { search: "Fantasia", kind: "SUPPLIER" });
    assert.deepEqual(ids(supplier), [fixture.a2]);
    assert.equal(supplier.total, 1);
  });

  test("paginação mantém o total não paginado e não duplica", async () => {
    const page1 = await run(fixture.tenantA, "no_document", { search: "Sonda", page: 1, pageSize: 1 });
    const page2 = await run(fixture.tenantA, "no_document", { search: "Sonda", page: 2, pageSize: 1 });
    assert.deepEqual(ids(page1), [fixture.a2]);
    assert.deepEqual(ids(page2), [fixture.a1]);
    assert.equal(page1.total, 2);
    assert.equal(page2.total, 2);
  });

  test("isolamento por organização na consulta combinada", async () => {
    const result = await run(fixture.tenantB, "no_document", { search: "Sonda" });
    assert.deepEqual(ids(result), [fixture.b1]);
    assert.equal(result.total, 1);
  });
}
