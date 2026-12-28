import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";
import type { Request } from "express";

import { AuthorityRemovalQueueController } from "../src/modules/authority/authority-removal-queue.controller.js";
import { AuthorityRemovalQueueService } from "../src/modules/authority/authority-removal-queue.service.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const time = (seconds: number) => `2027-01-01T00:00:${String(seconds).padStart(2, "0")}.000001Z`;

test("F2: linha de base cobre 201 OPEN, salto na exibição não toca e empate de criação preserva os IDs novos", async () => {
  const calls = Array.from({ length: 201 }, (_, i) => ({ id: id(i + 1), createdAt: time(1), first: false }));
  let boundary = time(2);
  const tx = {
    $executeRaw: async () => 0,
    userAccessScope: { findMany: async () => [{ id: id(803), scope_type: "ORGANIZATION", branch_id: null }] },
    $queryRaw: async (query: Prisma.Sql) => {
      if (query.sql.includes("clock_timestamp()")) return [{ boundary }];
      if (query.sql.includes("ORDER BY r.created_at")) {
        const [, status, since, through, ...page] = query.values;
        assert.equal(status, "OPEN");
        const [afterDate, afterId] = page.length === 3 ? page : [];
        return calls.filter((call) => call.createdAt >= String(since) && call.createdAt < String(through))
          .filter((call) => afterDate === undefined || call.createdAt > String(afterDate) ||
            (call.createdAt === afterDate && call.id > String(afterId)))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
          .slice(0, Number(page.at(-1)));
      }
      if (query.sql.includes("count(*)")) return [{ total: BigInt(calls.length) }];
      assert.match(query.sql, /ORDER BY \(r\.new_info_at/);
      return [...calls].sort((a, b) => Number(b.first) - Number(a.first) || a.id.localeCompare(b.id))
        .slice(0, 200)
        .map((call) => ({ id: call.id, status: "OPEN", work_order_id: id(999), owner_name: null, address: null, location_note: null }));
    },
  };
  const client = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  const controller = new AuthorityRemovalQueueController(async () => new AuthorityRemovalQueueService(client));
  const get = async (alarmCursor?: string, alarm = true) => {
    const request = {
      tenantContext: { tenantId: id(801), userId: id(802), permissions: ["authority_removals:read"] },
      query: { status: "OPEN", limit: "200", ...(alarm ? { alarm: "true", alarmCursor } : {}) },
    } as unknown as Request;
    return (await controller.list(request)).body as {
      data: { id: string }[];
      pagination: { total: number; limit: number; offset: number };
      alarm?: { newIds: string[]; cursor: string; hasMore: boolean };
    };
  };

  const ordinary = await get(undefined, false);
  assert.equal(ordinary.data.length, 200);
  assert.equal(ordinary.pagination.total, 201);
  assert.equal(ordinary.alarm, undefined);
  const { alarm: baseline, ...samePage } = await get();
  assert.deepEqual(samePage, ordinary);
  assert.deepEqual(baseline?.newIds, [], "a consulta optativa deve estabelecer a linha de base silenciosa");
  assert.equal(baseline?.hasMore, false);

  calls[200].first = true;
  calls.push({ id: id(203), createdAt: time(3), first: false }, { id: id(202), createdAt: time(3), first: false });
  boundary = time(4);
  const next = await get(baseline!.cursor);
  assert.equal(next.data[0].id, id(201));
  assert.ok(!next.data.some((row) => row.id === id(202)));
  assert.deepEqual(next.alarm?.newIds, [id(202), id(203)]);
  assert.equal(next.alarm?.hasMore, false);

  const burst = Array.from({ length: 201 }, (_, i) => ({ id: id(i + 301), createdAt: time(4), first: false }));
  calls.push(...burst);
  boundary = time(5);
  const firstPage = (await get(next.alarm!.cursor)).alarm!;
  assert.equal(firstPage.hasMore, true);
  assert.deepEqual(firstPage.newIds, burst.slice(0, 200).map((call) => call.id));

  calls.push({ id: id(502), createdAt: time(5), first: false });
  boundary = time(6);
  const secondPage = (await get(firstPage.cursor)).alarm!;
  assert.equal(secondPage.hasMore, false);
  assert.deepEqual(secondPage.newIds, [id(501)]);
  const later = (await get(secondPage.cursor)).alarm!;
  assert.deepEqual(later.newIds, [id(502)]);
  assert.deepEqual((await get(later.cursor)).alarm?.newIds, []);
});
