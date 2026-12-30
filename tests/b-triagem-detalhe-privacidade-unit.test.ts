import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { PrismaAuthorityRemovalQueueRepository } from "../src/modules/authority/authority-removal-queue.repository.js";

const actor = { tenantId: "org", userId: "operador", canReceive: true, canReadPersonal: true };
function setup() {
  const date = new Date("2026-01-01T00:00:00Z");
  const row: any = { id: "pedido", plate: "ABC1D23", owner_name: null, vehicle_model: null, vehicle_color: null, status: "OPEN", requested_at: date, received_at: null, updated_at: date, new_info_at: date, joined_count: 1, authority_unit_id: null, authority_unit_name: null, authority_name: null, tow_type: null, occurrence_type: null, city: null, state: null, address: null, location_note: null, latitude: null, longitude: null, vehicle_quantity: null, work_order_id: null, yard_id: "a", yard_name: null, yard_ready: true, service_ready: true, legal_basis: null, service_catalog_id: null, service_name: null, merged_into_id: null, agent_name: null, registration_number: null, raw_input: null, credential_id: "cred", joined_entries: [{ id: "novo", receivedAt: date.toISOString(), credentialId: "outra", authorityUnitId: null, yardId: "b", clientActionId: null, fields: { plate: "XYZ1A23" }, truncated: [], hash: "x", joined: false }] };
  const writes: string[] = [];
  const tx = {
    userAccessScope: { findMany: async () => [{ id: "scope", scope_type: "YARD", yard_id: "a", branch_id: null, team_id: null, jurisdiction_profile_id: null }] },
    $executeRaw: async (sql: TemplateStringsArray) => { const text = sql.join("?"); if (!text.includes("set_config")) writes.push(text); return 1; },
    $queryRaw: async (sql: any) => { const text = Array.isArray(sql) ? sql.join("?") : sql.sql; if (text.includes("SELECT r.id") || (text.includes("authority_credentials") && !text.includes("authority_removal_requests"))) return []; return [row]; },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  return { row, writes, repository: new PrismaAuthorityRemovalQueueRepository(client) };
}

test("abrir detalhe sem acesso à novidade preserva o sinal", async () => {
  const { repository, writes } = setup();
  const detail = await repository.find(actor, "pedido", true);
  assert.equal(detail?.joined.length, 0);
  assert.deepEqual(writes, []);
});

// D-DONO-2612-MESMO-ORGAO-PODE-VER.
test("complemento da mesma credencial aparece inteiro, mesmo em pátio que a pessoa não alcança, e abrir tira o sinal", async () => {
  const { repository, row, writes } = setup();
  row.joined_entries[0].credentialId = "cred";
  const detail = await repository.find(actor, "pedido", true);
  assert.equal(detail?.joined.length, 1);
  assert.match(JSON.stringify(detail?.joined), /XYZ1A23/);
  assert.equal(detail?.joinedHiddenCount, 0);
  assert.equal(writes.length, 1);
});

test("complemento de outro órgão em pátio inacessível, ou sem pátio, é contado e nunca mostrado", async () => {
  for (const yardId of ["b", null]) {
    const { repository, row } = setup();
    row.joined_entries[0].yardId = yardId;
    const detail = await repository.find(actor, "pedido", false);
    assert.equal(detail?.joined.length, 0);
    assert.equal(detail?.joinedHiddenCount, 1);
    assert.doesNotMatch(JSON.stringify(detail), /XYZ1A23/);
  }
});

test("abrir novidade acessível remove o sinal", async () => {
  const { repository, row, writes } = setup();
  row.joined_entries[0].yardId = "a";
  await repository.find(actor, "pedido", true);
  assert.equal(writes.length, 1);
  assert.match(writes[0]!, /new_info_at = NULL/);
});

test("detalhe de pedido absorvido oculta principal fora do alcance", async () => {
  const { repository, row } = setup();
  row.merged_into_id = "principal-inacessivel";
  const detail = await repository.find(actor, "pedido", false);
  assert.equal(detail?.mergedIntoId, null);
});

test("novidade com entradas visíveis e ocultas mantém o sinal", async () => {
  const { repository, row, writes } = setup();
  row.joined_entries.push({ ...row.joined_entries[0], id: "visivel", yardId: "a" });
  row.joined_count = 2;
  const detail = await repository.find(actor, "pedido", true);
  assert.equal(detail?.joined.length, 1);
  assert.deepEqual(writes, []);
});

test("triagem: controle, formato, espaços e preenchimentos invisíveis contam como campos vazios", async () => {
  const { repository, row } = setup();
  for (const invisible of ["\u200B", "\u007F", "\u0085", "\u2007", "\u3164", "\u2800", "\u2060\u180B\u{E0100}"]) {
    Object.assign(row, {
      owner_name: invisible,
      plate: invisible,
      vehicle_model: invisible,
      vehicle_color: invisible,
      address: invisible,
      location_note: invisible,
    });
    const detail = await repository.find(actor, "pedido", false);
    assert.deepEqual(detail?.pendingFields, ["owner_name", "plate", "vehicle_model", "vehicle_color", "location"]);
  }

  Object.assign(row, {
    owner_name: "João",
    plate: "ABC1D23",
    vehicle_model: "Coupé",
    vehicle_color: "🩶",
    address: "Praça São João",
  });
  assert.deepEqual((await repository.find(actor, "pedido", false))?.pendingFields, []);

  Object.assign(row, { address: "\u200B", latitude: 0, longitude: 0 });
  assert.deepEqual((await repository.find(actor, "pedido", false))?.pendingFields, []);
});
