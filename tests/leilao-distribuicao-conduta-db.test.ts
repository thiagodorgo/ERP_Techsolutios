import "./fixtures/legacy-m01/prisma-mode.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { env } from "../src/config/env.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;

test("T-E17 · POST de distribuição respeita a condução da venda", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do banco descartável é obrigatória");
  const admin = createPrismaClient(url);
  let server: Server | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    const q = async <T>(sql: string, ...args: unknown[]) => await admin.$queryRawUnsafe<T[]>(sql, ...args);
    const one = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(sql, ...args))[0]!.id;
    const tag = randomUUID().slice(0, 8);
    const email = (label: string) => [`e17-${label}-${tag}`, "example.invalid"].join("@");
    const tenant = await one("INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios']) RETURNING id::text", `e17-${tag}`);
    const branch = await one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial E17',$2) RETURNING id::text", tenant, `F${tag}`);
    const yardA = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A') RETURNING id::text", tenant, branch);
    const service = await admin.serviceCatalog.create({ data: { tenant_id: tenant, name: `Diária ${randomUUID().slice(0, 6)}` } });    const table = await admin.priceTable.create({ data: { tenant_id: tenant, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true, scope: "PUBLIC_AGREEMENT", valid_from: new Date(Date.now() - 120 * 86400000) } });    await admin.tariff.create({      data: {        tenant_id: tenant, price_table_id: table.id, service_catalog_id: service.id,        name: "Diária", unit_price: "50.00", currency: "BRL", billing_mode: "DAILY", origin: "test", status: "active", is_active: true,      },    });
    const profile = await one(`INSERT INTO jurisdiction_profiles
      (tenant_id,name,scope,daily_model,daily_cap,daily_service_catalog_id,required_photo_sets)
      VALUES ($1::uuid,'Perfil E17','PUBLIC_AGREEMENT','ROLLING_24H','SIX_MONTHS',$2::uuid,'["FRONT"]'::jsonb) RETURNING id::text`, tenant, service.id);
    const roleId = await one("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin E17','TENANT') RETURNING id::text", tenant);
    for (const key of ["auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim", "impound:transition", "impound:read"]) {
      const permission = await ensurePermission(admin as never, key);
      await q("INSERT INTO role_permissions (role_id,permission_id) VALUES ($1::uuid,$2::uuid)", roleId, permission.id);
    }
    const user = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Ator E17',$2,'active') RETURNING id::text", tenant, email("user"));
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, user, roleId);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)", tenant, user);
    role = await createEphemeralRole(admin, url);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ||= "15m";
    const [{ createApp }, { signAccessToken }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/auth/index.js"), import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = await signAccessToken({ user_id: user, tenant_id: tenant, email: email("user"), roles: ["tenant_admin"] });

    const httpSettlement = async (method: string, route: string, id: string, accessToken: string) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${id}/auction/${route}`, { method, headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
      return { status: response.status, body: (await response.json()) as { error?: { reason?: string } } };
    };

    const { computeEventHash, genesisHash } = await import("../src/modules/impound/impound.hashchain.js");
    async function sale(conduct: "AUCTIONEER" | "INTERNAL") {
      const enteredAt = new Date(Date.now() - 90 * 86400000);
      const frozenAt = new Date(enteredAt.getTime() + 3 * 86400000);
      const id = await one(`INSERT INTO impound_processes
        (tenant_id,profile_id,yard_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,frozen_at)
        VALUES ($1::uuid,$2::uuid,$3::uuid,'Autoridade',true,'Teste','AUCTION_CLOSED',$4,$5) RETURNING id`, tenant, profile, yardA, enteredAt, frozenAt);
      const payload = { from: null, to: "IN_REMOVAL" };
      const prevHash = genesisHash(tenant, id);
      const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
      await q(`INSERT INTO custody_events (tenant_id,process_id,seq,type,payload,occurred_at,prev_hash,hash)
        VALUES ($1::uuid,$2::uuid,1,'STATUS_CHANGE',$3::jsonb,$4,$5,$6)`, tenant, id, JSON.stringify(payload), enteredAt, prevHash, hash);
      await q("UPDATE impound_processes SET custody_seq_head=1,custody_hash_head=$2 WHERE id=$1::uuid", id, hash);
      await q(`INSERT INTO auction_edicts (tenant_id,process_id,round_number,conduct,classification,appraisal_amount,min_bid_amount,edict_reference,published_at,business_days,status)
        VALUES ($1::uuid,$2::uuid,1,$3,'CONSERVED',10000,5000,$4,now()-interval '30 days',15,'CLOSED')`, tenant, id, conduct, randomUUID());
      await q(`INSERT INTO auction_attempts (tenant_id,process_id,round_number,outcome,winner_ref,sold_amount,sale_note_reference,recorded_by)
        VALUES ($1::uuid,$2::uuid,1,'SOLD','Arrematante',9500,'NOTA-1',$3::uuid)`, tenant, id, user);
      await q(`INSERT INTO process_charges (tenant_id,process_id,kind,quantity,unit_amount,total_amount,settled_at)
        VALUES ($1::uuid,$2::uuid,'REMOVAL',1,150,150,now())`, tenant, id);
      return id;
    }

    const external = await sale("AUCTIONEER");
    const internal = await sale("INTERNAL");
    const snapshot = async () => ({
      charges: await q("SELECT * FROM process_charges WHERE process_id=$1::uuid ORDER BY id", external),
      settlements: await q("SELECT id FROM settlements WHERE process_id=$1::uuid", external),
      events: await q("SELECT id FROM custody_events WHERE process_id=$1::uuid ORDER BY seq", external),
    });
    const before = await snapshot();
    assert.deepEqual(before.settlements, []);
    const refused = await httpSettlement("POST", "settlement", external, token);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error?.reason, "auction_conduct_external");
    assert.deepEqual(await snapshot(), before);
    const accepted = await httpSettlement("POST", "settlement", internal, token);
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    assert.equal((await q("SELECT id FROM settlements WHERE process_id=$1::uuid", internal)).length, 1);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});

test("T-E17 · rodada efetiva externa barra antes do fechamento de diárias", async () => {
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
  const { getMemoryAuctionRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
  const { AuctionSettlementService, getMemoryAuctionSettlementRepositoryForTests } = await import("../src/modules/auction/auction.settlement.service.js");
  const impound = getMemoryImpoundRepositoryForTests();
  const auction = getMemoryAuctionRepositoryForTests();
  const repository = getMemoryAuctionSettlementRepositoryForTests();
  const scopes = getMemoryUserAccessScopeStoreForTests();
  const actor = {
    tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:pickup"],
  };
  const { tenantId, userId } = actor;
  const processId = randomUUID();
  const now = new Date();
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  impound.seedProcessForTests({
    id: processId, tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "AUCTION_CLOSED",
    originAuthority: "Autoridade", enteredAt: now, frozenAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now,
  });
  function sell(roundNumber: number) {
    auction.seedAttemptForTests({
      id: randomUUID(), tenantId, processId, roundNumber, outcome: "SOLD", winnerRef: "Lote 1",
      soldAmount: "9500.19", recordedBy: randomUUID(), createdAt: now, updatedAt: now,
    });
  }
  sell(1);
  const edicts = ["INTERNAL", "AUCTIONEER"].map((conduct, index) => ({
    id: randomUUID(), tenantId, processId, roundNumber: index + 1, conduct,
    status: "CLOSED" as const, createdAt: now, updatedAt: now,
  }));
  sell(2);
  const sold = await auction.getState(tenantId, processId);
  assert.ok(sold);
  const rounds = { getState: async () => ({ ...sold, edicts }) };
  let closings = 0;
  const service = new AuctionSettlementService(
    repository, impound, rounds,
    async () => ({ claimCents: 15003, currency: "BRL" }),
    async () => {
      closings++;
      return { examined: 0, accrued: 0, errors: 0 };
    },
    async () => ({
      dailyServiceConfigured: true, debtsSettled: false, reconciliationConsistent: true, settledTotal: "0.00",
      overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 1,
    }),
    scopes,
  );
  await assert.rejects(service.distribute(actor, processId, {}), { statusCode: 409, reason: "auction_conduct_external" });
  assert.equal(closings, 0);
});

test("T-E17 · recusa externa preserva a leitura da liquidação", async () => {
  const { assertInternalConduct } = await import("../src/modules/auction/auction.settlement.repository.js");
  const round = Object.freeze({ conduct: "AUCTIONEER" });
  assert.throws(() => assertInternalConduct(round), { statusCode: 409, reason: "auction_conduct_external" });
  assert.doesNotThrow(() => assertInternalConduct({ conduct: "INTERNAL" }));
});

test("T-E17 · escrita recusa mudança de condução na rodada efetiva", async () => {
  const { PrismaAuctionSettlementRepository } = await import("../src/modules/auction/auction-settlement-prisma.repository.js");
  const tenantId = randomUUID();
  const processId = randomUUID();
  const repo = new PrismaAuctionSettlementRepository({
    async $queryRaw(parts: TemplateStringsArray, ...args: unknown[]) {
      const sql = parts.join("?");
      if (sql.includes("impound_processes")) return [{ status: "AUCTION_CLOSED" }];
      if (sql.includes("auction_attempts")) return [{ outcome: "SOLD", round_number: 2, sold_amount: "9500.00" }];
      assert.match(sql, /FROM auction_edicts/);
      assert.match(sql, /FOR SHARE/);
      assert.deepEqual(args, [tenantId, processId, 2]);
      return [{ conduct: "AUCTIONEER" }];
    },
    settlement: { findMany: async () => [] },
  } as never);
  await assert.rejects(repo.distributeSettlementAtomic({
    tenantId, processId, expectedFrom: "AUCTION_CLOSED", soldRound: 2, hammerCents: 950000,
  } as never), { statusCode: 409, reason: "auction_conduct_external" });
});
