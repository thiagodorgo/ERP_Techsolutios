import assert from "node:assert/strict";
import test from "node:test";
import { resolveSecondPerson } from "../src/modules/auction/auction.repository.js";
import type { AuctionAttempt } from "../src/modules/auction/auction.types.js";

const sale = [{ outcome: "SOLD", roundNumber: 1, recordedBy: "sale-author" }] as AuctionAttempt[];
const refusal = "self_confirmation_forbidden" as const;
const denied = (status: number, reason: string) => (error: unknown) => {
  const actual = error as { statusCode?: number; reason?: string };
  return actual.statusCode === status && actual.reason === reason;
};

test("leiloado: autor da carga nao pode autorizar nem entregar mesmo como gestor", async () => {
  const imported = sale.map((attempt) => ({ ...attempt, origin: "LEGACY_IMPORT" }));
  await assert.rejects(
    resolveSecondPerson(imported, "sale-author", "self_pickup_forbidden", { reason: "motivo válido" }, async () => true),
    denied(403, "self_pickup_forbidden"),
  );
  assert.equal(await resolveSecondPerson(imported, "outro", "self_pickup_forbidden", undefined, async () => false), null);
});

test("decisao F4: marca ativa é obrigatória mesmo com motivo", async () => {
  await assert.rejects(resolveSecondPerson(sale, "sale-author", refusal, { reason: "motivo válido" }, async () => false), denied(403, refusal));
});

test("decisao F4: gestor precisa de motivo", async () => {
  await assert.rejects(resolveSecondPerson(sale, "sale-author", refusal, {}, async () => true), denied(422, "same_person_reason_required"));
});

test("decisao F4: segunda pessoa não gera exceção nem consulta marca", async () => {
  let calls = 0;
  const result = await resolveSecondPerson(sale, "other-user", refusal, { reason: "motivo válido" }, async () => { calls++; return true; });
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test("decisao F4: falta da sessão ou do autor conserva as recusas", async () => {
  await assert.rejects(resolveSecondPerson(sale, "sale-author", refusal, undefined, async () => true), denied(403, refusal));
  await assert.rejects(resolveSecondPerson([], "sale-author", refusal, { reason: "motivo válido" }, async () => true), denied(409, "sale_author_unknown"));
  assert.equal(await resolveSecondPerson(sale, "sale-author", refusal, { reason: "motivo válido" }, async () => true), "motivo válido");
});

test("decisao F4: consulta do gestor falha fechado e prende os filtros", async () => {
  const { PrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const calls: Array<{ model: string; input: unknown }> = [];
  let identity: string | null = "identity";
  let memberships = [{ group_id: "group" }];
  let mark: { id: string } | null = { id: "mark" };
  const client = {
    $executeRaw: async () => 1,
    $queryRaw: async () => identity ? [{ identity_id: identity }] : [],
    economicGroupMember: { findMany: async (input: unknown) => { calls.push({ model: "membership", input }); return memberships; } },
    economicGroupManager: { findFirst: async (input: unknown) => { calls.push({ model: "manager", input }); return mark; } },
  };
  const repo = new PrismaAuctionRepository(client as never);
  const at = new Date("2026-12-26T02:00:00.000Z");
  assert.equal(await repo.isActiveGroupManager("tenant", "user", at), true);
  assert.deepEqual(calls, [
    { model: "membership", input: { where: { tenant_id: "tenant", valid_from: { lte: new Date("2026-12-25T00:00:00.000Z") }, OR: [{ valid_to: null }, { valid_to: { gt: new Date("2026-12-25T00:00:00.000Z") } }], group: { deleted_at: null } }, select: { group_id: true }, take: 2 } },
    { model: "manager", input: { where: { identity_id: "identity", group_id: "group", revoked_at: null }, select: { id: true } } },
  ]);
  calls.length = 0;
  memberships = [{ group_id: "a" }, { group_id: "b" }];
  assert.equal(await repo.isActiveGroupManager("tenant", "user", at), false);
  assert.equal(calls.length, 1, "ambiguidade não consulta marca");
  calls.length = 0;
  memberships = [{ group_id: "group" }];
  mark = null;
  assert.equal(await repo.isActiveGroupManager("tenant", "user", at), false);
  identity = null;
  calls.length = 0;
  assert.equal(await repo.isActiveGroupManager("tenant", "user", at), false);
  assert.equal(calls.length, 0, "sem identidade não consulta vínculos nem marcas");
});
