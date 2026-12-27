import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { AuctionClassification } from "../src/modules/auction/auction.types.js";

const permissions = "screen:patios.auctions,auction:manage,impound:read";

type Reply = { status: number; body: Record<string, unknown> };

async function withApp(run: (base: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function request(base: string, method: string, path: string, tenantId: string, actorId: string,
  body?: unknown, permissionList: string | null = permissions): Promise<Reply> {
  const response = await fetch(`${base}/api/v1/auction-events${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": "tenant_admin",
      ...(permissionList === null ? {} : { "x-permissions": permissionList }),
      "x-screen-path": "/patios/leiloes",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

function reason(reply: Reply): unknown {
  return (reply.body.error as { reason?: unknown } | undefined)?.reason;
}

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function endOfMonth(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}

function dateObj(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

async function seedProcess(tenantId: string, overrides: Record<string, unknown> = {}) {
  const id = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id,
    tenantId,
    vehicleUnidentified: true,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade",
    custodySeqHead: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as never);
  return id;
}

async function seedSummaryWorld(tenantId: string) {
  const repo = getMemoryAuctionEventRepositoryForTests();
  const branches = getMemoryBranchRepositoryForTests();
  const branchA = (await branches.create({ tenantId, name: "Filial A", code: `A-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branches.create({ tenantId, name: "Filial B", code: `B-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const actorId = randomUUID();
  const today = deriveBusinessDate(new Date());
  const events: Array<{ id: string; branchId: string | null }> = [];
  const classifications: Array<AuctionClassification | null> = ["CONSERVED", "SCRAP", "UNRECOVERABLE", null];

  for (let i = 0; i < 40; i += 1) {
    const createdAt = await repo.create(tenantId, actorId, randomUUID(), {
      branchId: i % 5 === 0 ? null : i % 2 === 0 ? branchA : branchB,
      name: `Rascunho ${i}`,
      auctionOn: dateObj(addDays(today, (i % 181) - 90)),
      edictOn: i % 9 === 0 ? dateObj(addDays(today, (i % 181) - 80)) : null,
      classification: classifications[i % 4],
      legacyClassificationLabel: null,
    });
    events.push({ id: createdAt.event.id, branchId: createdAt.event.branchId });
  }

  const upcoming: Array<{ id: string; branchId: string | null }> = [];
  for (let i = 0; i < 30; i += 1) {
    const created = await repo.create(tenantId, actorId, randomUUID(), {
      branchId: i % 2 === 0 ? branchA : branchB,
      name: `Publicado ${i}`,
      auctionOn: dateObj(addDays(today, i)),
      edictOn: dateObj(addDays(today, i - 10)),
      classification: classifications[i % 3],
      legacyClassificationLabel: null,
    });
    await repo.publish(tenantId, created.event.id, actorId, new Date());
    upcoming.push({ id: created.event.id, branchId: created.event.branchId });
  }

  for (let i = 0; i < 30; i += 1) {
    const created = await repo.create(tenantId, actorId, randomUUID(), {
      branchId: i % 2 === 0 ? branchA : branchB,
      name: `Passado ${i}`,
      auctionOn: dateObj(addDays(today, -1 - i)),
      edictOn: dateObj(addDays(today, -20 - i)),
      classification: classifications[i % 4],
      legacyClassificationLabel: null,
    });
    await repo.publish(tenantId, created.event.id, actorId, new Date());
    events.push({ id: created.event.id, branchId: created.event.branchId });
  }

  for (let i = 0; i < 20; i += 1) {
    const created = await repo.create(tenantId, actorId, randomUUID(), {
      branchId: i % 2 === 0 ? branchA : null,
      name: `Cancelado ${i}`,
      auctionOn: dateObj(addDays(today, (i % 90) - 45)),
      edictOn: null,
      classification: classifications[i % 4],
      legacyClassificationLabel: null,
    });
    await repo.cancel(tenantId, created.event.id, actorId, 1, "Certame suspenso");
    events.push({ id: created.event.id, branchId: created.event.branchId });
  }

  if (upcoming.length < 3) throw new Error("upcoming fixture too small");
  await seedProcess(tenantId);
  await seedProcess(tenantId);
  const firstLotProcess = await seedProcess(tenantId);
  await repo.addLot(tenantId, upcoming[0].id, firstLotProcess, actorId, "CONSERVED", null);
  await repo.addLot(tenantId, upcoming[0].id, await seedProcess(tenantId), actorId, "SCRAP", null);
  await repo.addLot(tenantId, upcoming[1].id, await seedProcess(tenantId), actorId, "CONSERVED", null);
  await repo.addLot(tenantId, upcoming[2].id, await seedProcess(tenantId), actorId, "UNRECOVERABLE", null);

  return { today, todayMonth: today.slice(0, 7), branchA, branchB, events };
}

async function listBody(base: string, tenantId: string, actorId: string, query: string): Promise<{ body: Record<string, unknown> }> {
  const reply = await request(base, "GET", query, tenantId, actorId);
  assert.equal(reply.status, 200, JSON.stringify(reply));
  return { body: reply.body };
}

async function listTotal(base: string, tenantId: string, actorId: string, query: string): Promise<number> {
  const numbered = await listBody(base, tenantId, actorId, query);
  const value = numbered.body.total;
  assert.equal(typeof value, "number");
  return value as number;
}

function itemsOf(body: Record<string, unknown>): Array<Record<string, unknown>> {
  return body.items as Array<Record<string, unknown>>;
}

test("T-01c0-01 resumo de leilões: cada contador é o total da lista com o mesmo filtro, com 120 leilões", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const world = await seedSummaryWorld(tenantId);

  await withApp(async (base) => {
    const summary = await request(base, "GET", `/summary?month=${world.todayMonth}`, tenantId, actorId);
    assert.equal(summary.status, 200, JSON.stringify(summary));
    const s = summary.body;
    assert.equal(s.active, await listTotal(base, tenantId, actorId, "?page=1&limit=100"));
    assert.equal(s.draft, await listTotal(base, tenantId, actorId, "?situation=draft&page=1&limit=100"));
    assert.equal(s.published, await listTotal(base, tenantId, actorId, "?situation=published&page=1&limit=100"));
    assert.equal(s.passed, await listTotal(base, tenantId, actorId, "?situation=passed&page=1&limit=100"));
    assert.equal(s.next_30, await listTotal(base, tenantId, actorId, "?window=next_30&page=1&limit=100"));
    assert.equal(s.next_7, await listTotal(base, tenantId, actorId, `?auction_on_from=${world.today}&auction_on_to=${addDays(world.today, 7)}&page=1&limit=100`));
    assert.equal(s.no_classification, await listTotal(base, tenantId, actorId, "?classification=none&page=1&limit=100"));
    assert.equal(s.cancelled, await listTotal(base, tenantId, actorId, "?situation=cancelled&page=1&limit=100"));

    const byMonth = s.by_month as Array<{ month: string; events: number; lots: number }>;
    assert.equal(byMonth.length, 6);
    for (const bucket of byMonth) {
      const monthTotal = await listTotal(
        base, tenantId, actorId,
        `?auction_on_from=${bucket.month}-01&auction_on_to=${endOfMonth(bucket.month)}&page=1&limit=100`,
      );
      assert.equal(bucket.events, monthTotal, bucket.month);
    }

    const byClassification = s.by_classification as Array<{ classification: string | null; events: number }>;
    assert.equal(byClassification.length, 4);
    for (const bucket of byClassification) {
      const classifier = bucket.classification === null ? "none" : bucket.classification;
      const classTotal = await listTotal(base, tenantId, actorId, `?classification=${classifier}&page=1&limit=100`);
      assert.equal(bucket.events, classTotal, String(bucket.classification));
    }

    const branches = s.branches as Array<{ id: string; name: string; events: number }>;
    for (const branch of branches) {
      const branchTotal = await listTotal(base, tenantId, actorId, `?branch_id=${branch.id}&page=1&limit=100`);
      assert.equal(branch.events, branchTotal, branch.id);
    }

    const calendar = s.calendar as { month: string; days: Array<{ date: string; auctions: number; edicts: number }> };
    assert.equal(calendar.month, world.todayMonth);
    for (const day of calendar.days) {
      const dayTotal = await listTotal(base, tenantId, actorId,
        `?auction_on_from=${day.date}&auction_on_to=${day.date}&page=1&limit=100`);
      assert.equal(day.auctions, dayTotal, day.date);
    }

    const upcomingList = await listBody(base, tenantId, actorId,
      `?auction_on_from=${world.today}&sort=auction_on&order=asc&page=1&limit=100`);
    const upcomingItems = itemsOf(upcomingList.body);
    const lotsUpcoming = upcomingItems.reduce((sum, row) => sum + Number(row.lot_count ?? 0), 0);
    assert.equal(s.lots_upcoming, lotsUpcoming);

    const nextEventList = await listBody(base, tenantId, actorId,
      `?auction_on_from=${world.today}&sort=auction_on&order=asc&page=1&limit=1`);
    const nextRow = itemsOf(nextEventList.body)[0];
    const nextEvent = s.next_event as Record<string, unknown>;
    assert.ok(nextEvent);
    assert.equal(nextEvent.id, nextRow.id);
    assert.equal(nextEvent.lot_count, Number(nextRow.lot_count));
  });
});

test("T-01c0-02 lista de leilões: filtros de situação, janela, classe, filial e datas no servidor; inválido recusa", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const branches = getMemoryBranchRepositoryForTests();
  const branchA = (await branches.create({ tenantId, name: "Filial Norte", code: `AN-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branches.create({ tenantId, name: "Filial Sul", code: `BS-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const today = deriveBusinessDate(new Date());
  const seedActor = randomUUID();

  async function createEvent(overrides: Record<string, unknown>): Promise<string> {
    const created = await repo.create(tenantId, seedActor, randomUUID(), {
      branchId: null,
      name: "Leilão filtrado",
      auctionOn: dateObj(addDays(today, 10)),
      edictOn: null,
      classification: null,
      legacyClassificationLabel: null,
      ...overrides,
    });
    return created.event.id;
  }

  async function publishEvent(eventId: string): Promise<void> {
    await repo.publish(tenantId, eventId, seedActor, new Date());
  }

  const publishedToday = await createEvent({ name: "Publicado hoje", auctionOn: dateObj(today), classification: "SCRAP", branchId: branchA });
  await publishEvent(publishedToday);
  const passed = await createEvent({ name: "Publicado ontem", auctionOn: dateObj(addDays(today, -1)), classification: "UNRECOVERABLE", branchId: branchB });
  await publishEvent(passed);
  const publishedFuture = await createEvent({ name: "Publicado futuro", auctionOn: dateObj(addDays(today, 40)), classification: null, branchId: branchA });
  await publishEvent(publishedFuture);
  const draftConserved = await createEvent({ name: "Rascunho conservado", auctionOn: dateObj(addDays(today, 5)), classification: "CONSERVED", branchId: branchA });
  const draftNull = await createEvent({ name: "Rascunho sem classe", auctionOn: dateObj(addDays(today, 20)), classification: null, branchId: branchB });
  const cancelled = await createEvent({ name: "Cancelado", auctionOn: dateObj(addDays(today, 10)), classification: null, branchId: branchA });
  await repo.cancel(tenantId, cancelled, seedActor, 1, "Suspenso");
  const onDateAuction = await createEvent({ name: "No dia do leilão", auctionOn: dateObj(addDays(today, 15)), edictOn: null });
  const onDateEdict = await createEvent({ name: "No dia do edital", auctionOn: dateObj(addDays(today, 60)), edictOn: dateObj(addDays(today, 15)) });

  await withApp(async (base) => {
    const published = await listBody(base, tenantId, actorId, "?situation=published&page=1&limit=100");
    assert.deepEqual(itemsOf(published.body).map((row) => row.id).sort(), [publishedFuture, publishedToday].sort());
    const passedList = await listBody(base, tenantId, actorId, "?situation=passed&page=1&limit=100");
    assert.deepEqual(itemsOf(passedList.body).map((row) => row.id), [passed]);

    const next30 = await listBody(base, tenantId, actorId, "?window=next_30&page=1&limit=100");
    assert.deepEqual(itemsOf(next30.body).map((row) => row.id).sort(), [publishedToday, draftConserved, draftNull, onDateAuction].sort());

    const noClass = await listBody(base, tenantId, actorId, "?classification=none&page=1&limit=100");
    assert.deepEqual(itemsOf(noClass.body).map((row) => row.id).sort(), [publishedFuture, draftNull, onDateAuction, onDateEdict].sort());

    const branchOnly = await listBody(base, tenantId, actorId, `?branch_id=${branchB}&page=1&limit=100`);
    assert.deepEqual(itemsOf(branchOnly.body).map((row) => row.id).sort(), [passed, draftNull].sort());
    const rows = itemsOf(branchOnly.body);
    for (const row of rows) assert.equal(row.branch_name, "Filial Sul");

    const dates = await listBody(base, tenantId, actorId,
      `?auction_on_from=${addDays(today, 14)}&auction_on_to=${addDays(today, 16)}&page=1&limit=100`);
    assert.deepEqual(itemsOf(dates.body).map((row) => row.id), [onDateAuction]);

    const day = addDays(today, 15);
    const onDate = await listBody(base, tenantId, actorId, `?on_date=${day}&page=1&limit=100`);
    assert.deepEqual(itemsOf(onDate.body).map((row) => row.id).sort(), [onDateAuction, onDateEdict].sort());

    assert.equal(await listTotal(base, tenantId, actorId, "?situation=cancelled&page=1&limit=100"), 1);

    const invalid = [
      ["situation", "fora", "situation_invalid"],
      ["window", "fora", "window_invalid"],
      ["classification", "FORA", "classification_invalid"],
      ["auction_on_from", "xx", "auction_on_from_invalid"],
      ["auction_on_to", "xx", "auction_on_to_invalid"],
      ["on_date", "xx", "on_date_invalid"],
    ] as const;
    for (const [field, value, expectedReason] of invalid) {
      const rejected = await request(base, "GET", `?${field}=${value}`, tenantId, actorId);
      assert.equal(rejected.status, 422, JSON.stringify(rejected));
      assert.equal(reason(rejected), expectedReason, field);
    }
    const invalidUuid = await request(base, "GET", "?branch_id=abc", tenantId, actorId);
    assert.equal(invalidUuid.status, 400, JSON.stringify(invalidUuid));
    assert.equal(reason(invalidUuid), "invalid_uuid");
  });
});
