import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests } from "../src/modules/auction/auction.service.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryImpoundDocumentRepositoryForTests } from "../src/modules/impound/impound.document.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

const read = "impound:read,screen:patios.auctions";
const from = new Date("2026-07-01T15:00:00Z");
const pickedAt = new Date("2026-07-15T15:00:00Z");
const ownerName = "Proprietário Sintético";

async function withRoute(run: (get: (options: {
  tenant: string; user?: string; query?: string; permissions?: string; roles?: string;
}) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const app = express();
  app.use("/api/v1", createAuctionRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-pickups?source=current`;
    await run(async ({ tenant, user = randomUUID(), query = "", permissions = read, roles = "legacy_yard_supervisor" }) => {
      const response = await fetch(base + query, {
        headers: {
          "x-tenant-id": tenant,
          "x-user-id": user,
          "x-role": roles,
          "x-permissions": permissions,
        },
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function fixture(includeYearBoundary = false) {
  const tenant = randomUUID();
  const profile = randomUUID();
  const otherProfile = randomUUID();
  const yards = getMemoryYardRepositoryForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const user = randomUUID();
  const service = createMemoryAuctionService();
  const yardA = await yards.createYard({ tenantId: tenant, name: "Pátio A", address: "Rua A", timezone: "America/Sao_Paulo" });
  const yardB = await yards.createYard({ tenantId: tenant, name: "Pátio B", address: "Rua B", timezone: "America/Sao_Paulo" });
  const winner = await getMemoryPartyRepositoryForTests().create({
    tenantId: tenant, kind: "PERSON", displayName: "Pessoa Sintética", documentType: "CPF",
    documentKey: "00000000191", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [],
  });
  const writer: AuctionActorContext = { tenantId: tenant, userId: user, roles: ["manager"], permissions: ["auction:pickup", "impound:transition"] };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: tenant, userId: user, actorUserId: user, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const yardUser = randomUUID();
  const authorityUser = randomUUID();
  const teamUser = randomUUID();
  for (const [id, scopeType, resourceId] of [
    [yardUser, "YARD", yardA.id],
    [authorityUser, "AUTHORITY", profile],
    [teamUser, "TEAM", randomUUID()],
  ] as const) {
    await getMemoryUserAccessScopeStoreForTests().replace({
      tenantId: tenant, userId: id, actorUserId: user, scopes: [{ scopeType, resourceId }],
    });
  }
  const a1 = await seed(yardA.id, profile, "ABC1D23", pickedAt);
  const a2 = await seed(yardA.id, profile, "DEF4G56", new Date("2026-07-16T15:00:00Z"));
  const b = await seed(yardB.id, otherProfile, "GHI7J89", new Date("2026-07-17T15:00:00Z"));
  await seed(yardA.id, profile, "JKL1M23", null);
  const december = includeYearBoundary ? await seed(yardA.id, profile, "MNO1P23", new Date("2027-01-01T01:30:00Z")) : null;
  const january = includeYearBoundary ? await seed(yardA.id, profile, "PQR4S56", new Date("2027-01-01T03:10:00Z")) : null;
  return { tenant, user, yardUser, authorityUser, teamUser, yardA, yardB, a1, a2, b, december, january };

  async function seed(yardId: string, profileId: string, plate: string, date: Date | null) {
    const id = randomUUID();
    impound.seedProcessForTests({
      id, tenantId: tenant, yardId, profileId, vehiclePlate: plate, vehicleUnidentified: false, originAuthority: "Órgão",
      ownerName, status: "AUCTION_CLOSED", enteredAt: from, frozenAt: from, custodySeqHead: 0, createdAt: from, updatedAt: from,
    });
    if (!date) return null;
    const repo = getMemoryAuctionRepositoryForTests();
    for (const attempt of [
      { roundNumber: 1, outcome: "SOLD", soldAmount: "8000.00", lotNumber: "01" },
      { roundNumber: 2, outcome: "NO_PAYMENT", defaultedSaleRound: 1 },
      { roundNumber: 3, outcome: "SOLD", soldAmount: "3210.40", lotNumber: "02" },
    ] as const) {
      repo.seedAttemptForTests({
        ...attempt, id: randomUUID(), tenantId: tenant, processId: id, recordedBy: randomUUID(), createdAt: from, updatedAt: from,
      });
    }
    service.setPickupClockForTests(() => date);
    await seedMemoryConfirmedWinner(tenant, id, winner.id);
    await service.authorizePickup(writer, id, {
      winner_party_id: winner.id, collector_party_id: winner.id,
      transport: { modality: "TOWED", plate: "XYZ1A23", carrier_name: "Transportador Sintético" },
    });
    return (await service.recordPickup(writer, id)).pickup;
  }
}

test("T-ADB01/02/03 (memória) — lista e total do ato físico seguem escopo, filtros e paginação", async () => {
  const ctx = await fixture();
  await withRoute(async (get) => {
    const full = await get(ctx);
    assert.equal(full.status, 200);
    assert.deepEqual(full.body.data.items.map((item: { id: string }) => item.id), [ctx.b!.id, ctx.a2!.id, ctx.a1!.id]);
    assert.equal(full.body.data.total, 3);
    for (const id of [ctx.yardUser, ctx.authorityUser]) {
      const first = await get({ ...ctx, user: id, query: "&limit=1" });
      const second = await get({ ...ctx, user: id, query: "&limit=1&offset=1" });
      const empty = await get({ ...ctx, user: id, query: "&limit=1&offset=2" });
      assert.equal(first.status, 200);
      assert.deepEqual([first.body.data.total, second.body.data.total, empty.body.data.total], [2, 2, 2]);
      assert.deepEqual([first.body.data.items[0].id, second.body.data.items[0].id, empty.body.data.items], [ctx.a2!.id, ctx.a1!.id, []]);
    }
    for (const user of [ctx.teamUser, randomUUID()]) {
      const empty = await get({ ...ctx, user });
      assert.deepEqual([empty.body.data.total, empty.body.data.items], [0, []]);
    }
    const outside = await get({ ...ctx, user: ctx.yardUser, query: `&yard_id=${ctx.yardB.id}` });
    const unknown = await get({ ...ctx, user: ctx.yardUser, query: `&yard_id=${randomUUID()}` });
    assert.deepEqual(outside, unknown);
    assert.equal(outside.status, 404);
    const filtered = await get({ ...ctx, query: "&released_from=2026-07-15&released_to_exclusive=2026-07-16&plate=abc-1d23" });
    assert.equal(filtered.body.data.total, 1);
    assert.equal(filtered.body.data.items[0].id, ctx.a1!.id);
  });
});

test("sold_amount é exclusivo da projeção de retiradas no roteador do leilão", () => {
  const moduleDir = new URL("../src/modules/auction/", import.meta.url);
  // Usos internos da chave: rótulo de divergência, escrita Prisma e entradas de lote/CSV.
  const internal: Record<string, string[]> = {
    "auction-return-prisma.repository.ts": ["sold_amount: string | null;"],
    "auction-return.service.ts": ["sold_amount: entry.saleAmount,"],
    "auction-result-compare.ts": ['sold_amount: "valor",'],
    "auction-prisma.repository.ts": ["sold_amount: soldAmount,"],
    "auction.service.ts": [
      "sold_amount: item.sold_amount,", 'sold_amount: getCol(cols, "sold_amount"),', 'sold_amount: getCol(cols, "sold_amount"),',
      'sold_amount: read("sold_amount"),', // a linha guardada do arquivo, relida para achar a diferença
    ],
    // Diferença de resultado (CA-E07): a lista só mostra valor a quem passa em canReadNonDebtMoney; aos outros, null.
    "auction-result-difference.service.ts": ["sold_amount: amount(row.savedSoldAmount)", "sold_amount: amount(row.proposedSoldAmount)"],
    // Os dois valores guardados na cadeia de custódia; toCustodyEventDto os esconde de quem não vê a venda.
    "auction-result-difference-prisma.repository.ts": [
      "sold_amount: decimalText(row.saved_sold_amount) ?? null", "sold_amount: decimalText(row.proposed_sold_amount) ?? null",
    ],
    "auction.repository.ts": ["sold_amount: difference.savedSoldAmount ?? null", "sold_amount: difference.proposedSoldAmount ?? null"],
    // Retorno do leiloeiro: tipo da linha lida do banco e valor conferido que segue para o registro da venda.
    "auction-return-prisma.repository.ts": ["sold_amount: string | null;"],
    "auction-return.service.ts": ["sold_amount: entry.saleAmount,"],
  };
  const projections: string[] = [];
  for (const file of readdirSync(moduleDir).filter((name) => name.endsWith(".ts"))) {
    let source = readFileSync(new URL(file, moduleDir), "utf8");
    for (const usage of internal[file] ?? []) {
      source = source.replace(usage, "");
    }
    const properties = source.match(/(?:^|[{,])\s*\[?["'`]?sold_amount["'`]?\]?\s*:/gm);
    if (properties) projections.push(`${file}: ${properties.length}`);
  }
  assert.deepEqual(projections, ["auction-pickup-report.service.ts: 1"]);
});

test("T-A06 — valor decimal exige reports:money:read e o transporte é minimizado", async () => {
  const ctx = await fixture();
  await withRoute(async (get) => {
    const restricted = await get(ctx);
    assert.equal(restricted.status, 200);
    assert.equal(restricted.body.data.money_restricted, true);
    assert.equal(restricted.body.data.items[0].sold_amount, null);
    const debtOnly = await get({ ...ctx, permissions: `${read},charging:read` });
    assert.equal(debtOnly.status, 200);
    assert.equal(debtOnly.body.data.money_restricted, true);
    assert.deepEqual(debtOnly.body.data.items.map((item: { sold_amount: unknown }) => item.sold_amount), [null, null, null]);
    const visible = await get({
      ...ctx,
      roles: "legacy_yard_supervisor,finance",
      permissions: `${read},reports:money:read`,
    });
    assert.equal(visible.status, 200);
    assert.equal(visible.body.data.money_restricted, false);
    const row = visible.body.data.items[2];
    assert.equal(row.sold_amount, "3210.40");
    assert.equal(row.released_at, pickedAt.toISOString());
    assert.equal(row.plate, "ABC1D23");
    assert.equal(row.lot_number, "02");
    assert.deepEqual(row.transport, { modality: "TOWED" });
    assert.doesNotMatch(JSON.stringify(visible.body), /Pessoa Sintética|00000000191|XYZ1A23|Transportador Sintético|tenant_id/);
  });
});

test("T-A10 — as duas permissões são exigidas e filtros inválidos retornam reason estável", async () => {
  await withRoute(async (get) => {
    for (const permissions of ["impound:read", "screen:patios.auctions"]) {
      assert.equal((await get({ tenant: randomUUID(), permissions })).status, 403);
    }
    const query = await get({ tenant: randomUUID(), query: "&limit=101" });
    assert.equal(query.status, 400);
    assert.equal(query.body.error.reason, "invalid_limit");
    // documents_pending depende das cabeças de documento (§3.2 do plano; §9.1 do produtor): nesta parte, 400 fail-closed.
    const pending = await get({ tenant: randomUUID(), query: "&status=documents_pending" });
    assert.equal(pending.status, 400);
    assert.equal(pending.body.error.reason, "invalid_status");
  });
});

test("T-A09 — relação audita o proprietário vinculado antes de exibir o nome", async () => {
  const ctx = await fixture();
  const parties = getMemoryPartyRepositoryForTests();
  const owner = await parties.create({
    tenantId: ctx.tenant, kind: "PERSON", displayName: ownerName, documentType: "NONE",
    identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [],
  });
  await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId: ctx.tenant, processId: ctx.a1!.processId, partyId: owner.id, role: "OWNER", source: "MANUAL", actorId: ctx.user,
    snapshot: { displayName: ownerName, documentType: "NONE", documents: [], contacts: [], recordedAt: from.toISOString() },
  });
  const ownerReads = () => parties.accesses.filter((entry) => entry.partyId === owner.id && entry.purpose === "auction_pickup_report");

  await withRoute(async (get) => {
    const hidden = await get({ ...ctx, query: "&plate=ABC1D23" });
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.data.items[0].owner_name, null);
    assert.equal(ownerReads().length, 0);

    const visible = await get({ ...ctx, user: ctx.yardUser, permissions: `${read},parties:read_personal` });
    assert.equal(visible.status, 200);
    assert.deepEqual(visible.body.data.items.map((row: { owner_name: string | null }) => row.owner_name), [null, ownerName]);
    assert.deepEqual(ownerReads().map((entry) => [entry.tenantId, entry.actorId, entry.fieldClass]), [
      [ctx.tenant, ctx.yardUser, "PERSONAL_DATA"],
    ]);
    assert.ok(!JSON.stringify(visible.body).includes(owner.id));
  });
});

test("T-06C-RETIRANTE — usa o retrato do ato e mascara o nome sem a alçada pessoal", async () => {
  const ctx = await fixture();
  await withRoute(async (get) => {
    const restricted = await get(ctx);
    assert.equal(restricted.status, 200);
    assert.equal(restricted.body.data.items[0].collector_name, "P. S.");
    assert.doesNotMatch(JSON.stringify(restricted.body), /Pessoa Sintética|collectorPartyId|collector_party_id/);

    const visible = await get({ ...ctx, permissions: `${read},parties:read_personal` });
    assert.equal(visible.status, 200);
    assert.equal(visible.body.data.items[0].collector_name, "Pessoa Sintética");
    assert.doesNotMatch(JSON.stringify(visible.body), /collectorPartyId|collector_party_id|00000000191/);
  });
});


test("T-06C-LIBERACAO — entrega a versão do ato mesmo após reemissão", async () => {
  const ctx = await fixture();
  const pickup = ctx.a1!;
  const repository = getMemoryImpoundDocumentRepositoryForTests();
  const [original] = await repository.listDocumentsForProcess(ctx.tenant, pickup.processId);
  assert.ok(original);
  await repository.createDocumentVersion({ ...original, reason: "Correção posterior" }, 2);

  await withRoute(async (get) => {
    const query = "&plate=ABC1D23";
    const permissions = `${read},parties:read_personal,reports:money:read`;
    const roles = "legacy_yard_supervisor,finance";
    const result = await get({ ...ctx, user: ctx.yardUser, query, permissions, roles });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.data.items[0].release_term, {
      document_id: original.documentId, version: 1, issued_at: pickedAt.toISOString(), available: true,
    });
    for (const [user, access] of [
      [ctx.yardUser, `${read},parties:read_personal`],
      [ctx.yardUser, `${read},reports:money:read`],
      [ctx.authorityUser, permissions],
    ]) {
      const restricted = await get({ ...ctx, user, query, permissions: access, roles });
      assert.equal(restricted.status, 200);
      assert.equal(restricted.body.data.items[0].release_term, null);
    }
  });
});

test("retiradas seguem o dia de São Paulo na virada do ano e recusam datas inválidas", async () => {
  const ctx = await fixture(true);
  await withRoute(async (get) => {
    const december = await get({ ...ctx, query: "&released_from=2026-12-01&released_to_exclusive=2027-01-01" });
    const january = await get({ ...ctx, query: "&released_from=2027-01-01&released_to_exclusive=2027-02-01" });
    assert.equal(december.status, 200);
    assert.deepEqual(december.body.data.items.map((item: { id: string }) => item.id), [ctx.december!.id]);
    assert.equal(january.status, 200);
    assert.deepEqual(january.body.data.items.map((item: { id: string }) => item.id), [ctx.january!.id]);
    for (const day of ["2026-06-31", "0000-01-01", "2026-6-01"]) {
      const invalid = await get({ ...ctx, query: `&released_from=${day}&released_to_exclusive=2027-01-01` });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.body.error.reason, "invalid_released_from");
    }
  });
});
