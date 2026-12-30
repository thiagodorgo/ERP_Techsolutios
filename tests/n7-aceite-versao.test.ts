import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { Request } from "express";

import { AuthorityRemovalQueueController } from "../src/modules/authority/authority-removal-queue.controller.js";
import { AuthorityRemovalQueueService } from "../src/modules/authority/authority-removal-queue.service.js";
import type { LockedRemoval } from "../src/modules/authority/authority-removal-unit.js";

// O repositório de auditoria inicializa o cliente padrão no import. A transação usa o dublê.
process.env.DATABASE_URL ||= "postgresql://sem-conexao:sem-conexao@127.0.0.1:1/sem_conexao";

const origem = "00000000-0000-4000-8000-000000000001";
const destino = "00000000-0000-4000-8000-000000000002";
const atual = "2026-12-26T18:00:00.123Z";
const velha = "2026-12-26T18:00:00.122Z";

function preparar(options: { status?: LockedRemoval["status"]; outroPatio?: boolean; juntar?: boolean } = {}) {
  const date = new Date(atual);
  const pedido = {
    id: origem, status: options.status ?? "OPEN", plate: options.juntar ? null : "ABC1D23",
    mergedIntoId: null, updatedAt: date, requestedAt: date, yardId: options.outroPatio ? "b" : "a",
    workOrderId: null, ownerName: "Pessoa Sintética", vehicleModel: "Modelo Sintético", vehicleColor: "Prata",
    serviceCatalogId: "servico", vehicleDetail: {}, joinedEntries: [], rawInput: null,
  };
  const alvo = { ...pedido, id: destino, yardId: "a", plate: "ABC1D23" };
  const rows = [pedido, alvo];
  const escritas: string[] = [];
  const tx = {
    userAccessScope: { findMany: async () => [{ id: "scope", scope_type: "YARD", yard_id: "a", branch_id: null, team_id: null, jurisdiction_profile_id: null }] },
    workOrder: {
      count: async () => 0,
      findUnique: async () => null,
      create: async ({ data }: { data: object }) => {
        escritas.push("criar OS");
        return { ...data, id: "os", created_at: date, updated_at: date };
      },
    },
    workOrderEvent: { create: async ({ data }: { data: object }) => ({ ...data, created_at: date }) },
    auditLog: { create: async () => { escritas.push("auditoria"); } },
    $executeRaw: async (sql: TemplateStringsArray) => {
      const query = sql.join("?");
      if (/^\s*UPDATE authority_removal_requests/i.test(query)) escritas.push("alterar pedido");
      return 1;
    },
    $queryRaw: async (sql: TemplateStringsArray | { sql: string; values: unknown[] }, ...args: unknown[]) => {
      const query = "sql" in sql ? sql.sql : sql.join("?");
      const values = "sql" in sql ? sql.values : args;
      if (query.includes("SELECT id, plate")) {
        return rows.filter((row) => row.id === values[1]).map((row) => ({ ...row, updatedAt: new Date(velha) }));
      }
      if (query.includes("ORDER BY id FOR UPDATE")) {
        return rows.filter((row) => (values[1] as string[]).includes(row.id));
      }
      if (query.includes('AS "credentialId", r.status')) {
        return rows.filter((row) => (values[1] as string[]).includes(row.id));
      }
      if (query.includes("FROM yards") || query.includes("FROM users") || query.includes("FROM service_catalog")) return [{ id: "a" }];
      if (query.includes("RETURNING received_at")) {
        escritas.push("receber pedido");
        pedido.status = "RECEIVED";
        return [{ received_at: date }];
      }
      if (query.includes("sc.name AS service_name")) {
        const row = rows.find((item) => item.id === values[1] && item.yardId === "a");
        return row ? [{
          id: row.id, status: row.status, requested_at: date, updated_at: row.updatedAt,
          joined_entries: [], joined_count: 0, new_info_at: null, received_at: null,
          yard_ready: true, service_ready: true, work_order_id: row.workOrderId,
          owner_name: row.ownerName, vehicle_model: row.vehicleModel, vehicle_color: row.vehicleColor,
          plate: row.plate, address: null, location_note: null, latitude: null, longitude: null, agent_name: null,
        }] : [];
      }
      return [];
    },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const controller = new AuthorityRemovalQueueController(async () => new AuthorityRemovalQueueService(client));
  const request = (body?: unknown) => ({
    body, params: { callId: origem },
    tenantContext: { tenantId: "org", userId: "operador", permissions: ["authority_removals:receive"] },
  }) as Request;

  return {
    receber: (body?: unknown) => controller.receive(request(body)),
    juntar: (body: object = {}) => controller.merge(request({ targetCallId: destino, ...body })),
    detalhe: () => controller.get(request()),
    escritas,
  };
}

test("T1 aceite usa a versão do detalhe e cria uma OS", async () => {
  const { receber, detalhe, escritas } = preparar();
  const { data } = await detalhe();
  assert.equal(data.updatedAt.toISOString(), atual);
  assert.equal((await receber({ expectedUpdatedAt: data.updatedAt.toISOString() })).data.status, "RECEIVED");
  assert.deepEqual(escritas, ["criar OS", "receber pedido", "auditoria"]);
});

test("T2 aceite recusa a versão anterior à releitura sob trava, sem escrita nem OS", async () => {
  const { receber, escritas } = preparar();
  await assert.rejects(receber({ expectedUpdatedAt: velha }), { statusCode: 409, reason: "request_changed" });
  assert.deepEqual(escritas, []);
});

test("T3 aceite exige a versão lida: sem ela recusa sem escrita, com a atual recebe", async () => {
  const semVersao = preparar();
  await assert.rejects(semVersao.receber(), { statusCode: 400, reason: "expected_updated_at_required" });
  assert.deepEqual(semVersao.escritas, []);
  const { receber, escritas } = preparar();
  assert.equal((await receber({ expectedUpdatedAt: atual })).data.status, "RECEIVED");
  assert.deepEqual(escritas, ["criar OS", "receber pedido", "auditoria"]);
});

test("T4 aceite de outro pátio com versão velha retorna 404", async () => {
  const { receber, escritas } = preparar({ outroPatio: true });
  await assert.rejects(receber({ expectedUpdatedAt: velha }), { statusCode: 404, reason: "authority_removal_not_found" });
  assert.deepEqual(escritas, []);
});

test("T5 aceite de pedido já recebido com versão velha retorna call_already_received", async () => {
  const { receber, escritas } = preparar({ status: "RECEIVED" });
  await assert.rejects(receber({ expectedUpdatedAt: velha }), { statusCode: 409, reason: "call_already_received" });
  assert.deepEqual(escritas, []);
});

test("T6 junção recusa versão velha da origem sem escrita", async () => {
  const { juntar, escritas } = preparar({ juntar: true });
  await assert.rejects(juntar({ expectedUpdatedAt: velha, targetExpectedUpdatedAt: atual }), { statusCode: 409, reason: "request_changed" });
  assert.deepEqual(escritas, []);
});

test("T7 junção recusa versão velha do destino sem escrita", async () => {
  const { juntar, escritas } = preparar({ juntar: true });
  await assert.rejects(juntar({ expectedUpdatedAt: atual, targetExpectedUpdatedAt: velha }), { statusCode: 409, reason: "request_changed" });
  assert.deepEqual(escritas, []);
});

test("T8 junção aceita versões atuais e recusa sem escrita quando falta alguma", async () => {
  for (const body of [{}, { expectedUpdatedAt: atual }, { targetExpectedUpdatedAt: atual }]) {
    const { juntar, escritas } = preparar({ juntar: true });
    await assert.rejects(juntar(body), { statusCode: 400, reason: "expected_updated_at_required" });
    assert.deepEqual(escritas, []);
  }
  const { juntar, escritas } = preparar({ juntar: true });
  assert.equal((await juntar({ expectedUpdatedAt: atual, targetExpectedUpdatedAt: atual })).data.id, destino);
  assert.deepEqual(escritas, ["alterar pedido", "alterar pedido", "auditoria"]);
});

test("T9 versões inválidas retornam 400 nas duas portas", async () => {
  const { receber, juntar, escritas } = preparar({ juntar: true });
  await assert.rejects(receber({ expectedUpdatedAt: 123 }), { statusCode: 400, reason: "expectedUpdatedAt_invalid" });
  await assert.rejects(juntar({ expectedUpdatedAt: null }), { statusCode: 400, reason: "expectedUpdatedAt_invalid" });
  await assert.rejects(juntar({ targetExpectedUpdatedAt: "inválida" }), { statusCode: 400, reason: "targetExpectedUpdatedAt_invalid" });
  assert.deepEqual(escritas, []);
});
