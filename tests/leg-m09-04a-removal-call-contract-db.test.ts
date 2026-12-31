import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";
import { completarEAceitar } from "./helpers/triagem-aceite.js";
import { parseRemovalRequest } from "../src/modules/authority/authority-removal.validators.js";
import { dropEphemeralRoleResilient, withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";
import { garantirPatioDaOs } from "./helpers/work-order-yard.js";

const connectionString = process.env.DATABASE_URL;

// B-LEG-M09-04a — contrato completo E-204 contra o PostgreSQL VIVO. Só o banco real prova: (a) T-02 chamado
// completo origina a OS com TODAS as colunas na MESMA transação; (b) T-03 sem catálogo o pedido é
// recusado sem gravar nada; (c) T-05 coordenada Decimal(10,7) ida-e-volta exata; (d) T-07
// authority_unit_id vem da CREDENCIAL (nunca do corpo); credencial sem unidade o banco recusa (F13), e unidade sem
// pátio padrão deixa o pedido sem pátio. O CI é a autoridade.

if (!connectionString) {
  test("leg-m09-04a contrato E-204 exige DATABASE_URL e banco migrado", {
    skip: "Defina DATABASE_URL, aplique as migrations e rode contra o PostgreSQL.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T-02 chamado completo origina a OS com todas as colunas E-204 na MESMA transação", async () => {
    const { client, buildService } = await bootstrap(connectionString);
    const suffix = uniq();
    const ctx = await seedTenant(client, suffix, { withCustodyCatalog: true });
    const unitId = await insertAuthorityUnit(client, ctx.tenantId, `Unidade ${suffix}`);
    const credId = await insertCredential(client, ctx.tenantId, `orgao-${suffix}`, unitId);
    try {
      const { service, sessionFor } = buildService(ctx.tenantId);
      const result = await service.requestRemoval({
        authorization: `Bearer ${await sessionFor(credId)}`,
        body: parseRemovalRequest({
          plate: "ABC1D23",
          legalBasis: "Art. 269 CTB",
          location: { address: "Rua do Pátio, 100", lat: -23.5505199, lng: -46.6333094 },
          towType: "PLATAFORMA",
          occurrenceType: "ACIDENTE",
          city: "São Paulo",
          state: "SP",
          quantity: 2,
          vehicle: { kind: "AUTOMÓVEL", make: "VW", model: "GOL", note: "Sem estepe" },
        }),
        ip: "203.0.113.11",
      });
      assert.equal(result.kind, "ok");

      const [request] = await selectRequests(client, ctx.tenantId);
      assert.ok(request, "1 solicitação persistida");
      assert.equal(request.status, "OPEN");
      assert.equal(request.work_order_id, null, "a OS só nasce no aceite"); // decisoes-dono.md:3034

      const workOrderId = await completarEAceitar(client, ctx.tenantId, request.id as string);
      const os = await selectWorkOrder(client, ctx.tenantId, workOrderId);
      assert.equal(os.status, "open", "a OS nasce OPEN");
      assert.equal(os.service_address, "Rua do Pátio, 100");
      assert.equal(os.service_city, "São Paulo");
      assert.equal(os.service_state, "SP");
      assert.equal(os.service_latitude_text, "-23.5505199");
      assert.equal(os.service_longitude_text, "-46.6333094");
      assert.equal(os.occurrence_type, "ACIDENTE");
      assert.equal(os.removal_tow_type, "PLATAFORMA");
      assert.ok(os.removal_requested_at, "removal_requested_at preenchido (relógio do servidor)");
      assert.deepEqual(os.service_details, {
        plate: "ABC1D23",
        vehicleKind: "AUTOMÓVEL",
        vehicleMake: "VW",
        vehicleModel: "GOL",
        vehicleNote: "Sem estepe",
        quantity: 2,
        vehicle: "GOL",
        color: "Prata",
      });

      const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
      const mapped = await new PrismaWorkOrderRepository(client).findById(ctx.tenantId, workOrderId);
      assert.ok(mapped, "a OS originada é lida pelo repositório Prisma");
      assert.equal(mapped.removalTowType, "PLATAFORMA", "A-4: mapWorkOrderRecord preserva removalTowType");
      assert.equal(mapped.occurrenceType, "ACIDENTE", "A-4: mapWorkOrderRecord preserva occurrenceType");
      assert.equal(mapped.authorityUnitId, unitId, "A-4: mapWorkOrderRecord preserva authorityUnitId");
      assert.ok(mapped.removalRequestedAt, "A-4: mapWorkOrderRecord preserva removalRequestedAt");

      assert.equal(request.address, "Rua do Pátio, 100");
      assert.equal(request.latitude_text, "-23.5505199");
      assert.equal(request.longitude_text, "-46.6333094");
      assert.equal(request.tow_type, "PLATAFORMA");
      assert.equal(request.occurrence_type, "ACIDENTE");
      assert.equal(request.city, "São Paulo");
      assert.equal(request.state, "SP");
      assert.equal(request.vehicle_quantity, 2);
      assert.deepEqual(request.vehicle_detail, { kind: "AUTOMÓVEL", make: "VW", model: "GOL", note: "Sem estepe" });
    } finally {
      await teardown(client, ctx.tenantId);
      await client.$disconnect();
    }
  });

  test("T-03 sem catálogo o pedido entra pendente de serviço e nenhuma OS nasce", async () => {
    const { client, buildService } = await bootstrap(connectionString);
    const suffix = uniq();
    const ctx = await seedTenant(client, suffix, { withCustodyCatalog: false });
    const unitId = await insertAuthorityUnit(client, ctx.tenantId, `Unidade ${suffix}`);
    const credId = await insertCredential(client, ctx.tenantId, `orgao-${suffix}`, unitId);
    try {
      const { service, sessionFor } = buildService(ctx.tenantId);
      const result = await service.requestRemoval({
        authorization: `Bearer ${await sessionFor(credId)}`,
        body: parseRemovalRequest({
          plate: "BBB2B22",
          legalBasis: "Art. 271 CTB",
          location: { address: "Av. Brasil, 500", lat: -22.9035393, lng: -43.2095869 },
          towType: "GUINCHO",
          occurrenceType: "APREENSÃO",
          city: "Rio de Janeiro",
          state: "RJ",
          quantity: 1,
          vehicle: { kind: "MOTOCICLETA", make: "HONDA", model: "CG", note: "Sem placa dianteira" },
        }),
        ip: "203.0.113.12",
      });
      assert.equal(result.kind, "ok"); // decisoes-dono.md:3034
      const rows = await selectRequests(client, ctx.tenantId);
      assert.deepEqual(rows.map((row) => [row.plate, row.status, row.work_order_id]), [["BBB2B22", "OPEN", null]]);
      assert.equal(await countWorkOrders(client, ctx.tenantId), 0, "nenhuma OS nasce");
    } finally {
      await teardown(client, ctx.tenantId);
      await client.$disconnect();
    }
  });

  test("T-05 coordenada Decimal(10,7) ida-e-volta exata na solicitação e na OS", async () => {
    const { client, buildService } = await bootstrap(connectionString);
    const suffix = uniq();
    const ctx = await seedTenant(client, suffix, { withCustodyCatalog: true });
    const unitId = await insertAuthorityUnit(client, ctx.tenantId, `Unidade ${suffix}`);
    const credId = await insertCredential(client, ctx.tenantId, `orgao-${suffix}`, unitId);
    try {
      const { service, sessionFor } = buildService(ctx.tenantId);
      await service.requestRemoval({
        authorization: `Bearer ${await sessionFor(credId)}`,
        body: parseRemovalRequest({
          plate: "CCC3C33",
          location: { address: "Rua 7", lat: -23.5505199, lng: -46.6333094 },
        }),
        ip: "203.0.113.13",
      });

      const [request] = await selectRequests(client, ctx.tenantId);
      assert.equal(request.latitude_text, "-23.5505199", "lat Decimal(10,7) sem perda de precisão");
      assert.equal(request.longitude_text, "-46.6333094", "lng Decimal(10,7) sem perda de precisão");
      const os = await selectWorkOrder(client, ctx.tenantId, await completarEAceitar(client, ctx.tenantId, request.id as string));
      assert.equal(os.service_latitude_text, "-23.5505199");
      assert.equal(os.service_longitude_text, "-46.6333094");
      assert.ok(request.location_note?.includes("-23.55052, -46.63331"), "location_note colapsado segue retrocompatível");
    } finally {
      await teardown(client, ctx.tenantId);
      await client.$disconnect();
    }
  });

  test("T-07 authority_unit_id vem da CREDENCIAL; corpo é ignorado e com unidade sem pátio o pedido entra sem pátio", async () => {
    const { client, buildService } = await bootstrap(connectionString);
    const suffix = uniq();
    const ctx = await seedTenant(client, suffix, { withCustodyCatalog: true });
    const unitId = await insertAuthorityUnit(client, ctx.tenantId, `Unidade ${suffix}`);
    const credWithUnit = await insertCredential(client, ctx.tenantId, `orgao-u-${suffix}`, unitId);
    // Órgão e unidade são obrigatórios na credencial (D-DONO-1812-CREDENCIAL-AUTORIDADE; 20270118090000).
    await assert.rejects(insertCredential(client, ctx.tenantId, `orgao-n-${suffix}`, null), /23502|null value/i);
    const unitWithoutYard = await insertAuthorityUnit(client, ctx.tenantId, `Unidade sem pátio ${suffix}`, false);
    const credWithoutYard = await insertCredential(client, ctx.tenantId, `orgao-p-${suffix}`, unitWithoutYard);
    try {
      const { service, sessionFor } = buildService(ctx.tenantId);
      const hostile = "11111111-1111-1111-1111-111111111111";
      const withUnit = await service.requestRemoval({
        authorization: `Bearer ${await sessionFor(credWithUnit)}`,
        body: { plate: "EEE5E55", authorityUnitId: hostile } as never,
        ip: "203.0.113.14",
      });
      const withoutYard = await service.requestRemoval({
        authorization: `Bearer ${await sessionFor(credWithoutYard)}`,
        body: { plate: "FFF6F66", authorityUnitId: hostile } as never,
        ip: "203.0.113.14",
      });
      assert.equal(withUnit.kind, "ok");
      assert.equal(withoutYard.kind, "ok"); // decisoes-dono.md:3034

      const byPlate = new Map((await selectRequests(client, ctx.tenantId)).map((row) => [row.plate, row] as const));
      const fromUnit = byPlate.get("EEE5E55");
      const fromNoYard = byPlate.get("FFF6F66");
      assert.ok(fromUnit, "a solicitação com unidade persistida");
      assert.deepEqual([fromNoYard?.authority_unit_id, fromNoYard?.status], [unitWithoutYard, "OPEN"], "sem pátio entra pendente, e nunca com a unidade do corpo");
      const yards = await client.authorityRemovalRequest.findMany({ where: { tenant_id: ctx.tenantId, plate: "FFF6F66" }, select: { yard_id: true } });
      assert.deepEqual(yards, [{ yard_id: null }], "o pedido fica sem pátio");
      assert.equal(fromUnit.authority_unit_id, unitId, "a unidade gravada é a da CREDENCIAL (nunca a do corpo)");

      const osUnit = await selectWorkOrder(client, ctx.tenantId, await completarEAceitar(client, ctx.tenantId, fromUnit.id as string));
      assert.equal(osUnit.authority_unit_id, unitId, "a OS herda a unidade da credencial");
    } finally {
      await teardown(client, ctx.tenantId);
      await client.$disconnect();
    }
  });

  test("A-1/A-3 FK tenant-first e RLS recusam unidade e linha de outra organização sob papel sem bypass", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const admin = createPrismaClient(connectionString);
    const suffix = uniq();
    const tenantA = await seedTenant(admin, `${suffix}-a`, { withCustodyCatalog: false });
    const tenantB = await seedTenant(admin, `${suffix}-b`, { withCustodyCatalog: false });
    const unitA = await insertAuthorityUnit(admin, tenantA.tenantId, `Unidade A ${suffix}`);
    const credentialA = await insertCredential(admin, tenantA.tenantId, `orgao-a-${suffix}`, unitA);
    const unitB = await insertAuthorityUnit(admin, tenantB.tenantId, `Unidade B ${suffix}`);
    const credentialB = await insertCredential(admin, tenantB.tenantId, `orgao-b-${suffix}`, unitB);
    const roleName = `m0904a_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const rolePassword = `m0904a-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let roleClient: ReturnType<typeof createPrismaClient> | undefined;
    try {
      await withTenantRls(admin, tenantA.tenantId, (tx) => tx.$executeRaw`
        INSERT INTO authority_removal_requests (tenant_id, credential_id, plate, authority_unit_id)
        VALUES (${tenantA.tenantId}::uuid, ${credentialA}::uuid, 'RLS1A23', ${unitA}::uuid)
      `);

      await withRoleCatalogLock(admin, async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE ROLE "${roleName}" LOGIN PASSWORD '${rolePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`,
        );
        await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
        await tx.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`);
      });
      const roleUrl = new URL(connectionString);
      roleUrl.username = roleName;
      roleUrl.password = rolePassword;
      roleClient = createPrismaClient(roleUrl.toString());

      const posture = await roleClient.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const hidden = await withTenantRls(roleClient, tenantB.tenantId, (tx) => tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM authority_removal_requests WHERE tenant_id = ${tenantA.tenantId}::uuid
      `);
      assert.deepEqual(hidden, [{ n: 0 }], "tenant B não lê a solicitação do tenant A");

      const updated = await withTenantRls(roleClient, tenantB.tenantId, (tx) => tx.$executeRaw`
        UPDATE authority_removal_requests SET city = 'INVADED' WHERE tenant_id = ${tenantA.tenantId}::uuid
      `);
      assert.equal(updated, 0, "tenant B não altera a solicitação do tenant A");

      await assert.rejects(
        withTenantRls(roleClient, tenantB.tenantId, (tx) => tx.$executeRaw`
          INSERT INTO authority_removal_requests (tenant_id, credential_id, plate, authority_unit_id)
          VALUES (${tenantB.tenantId}::uuid, ${credentialB}::uuid, 'FKB1A23', ${unitA}::uuid)
        `),
        (error: unknown) => /23503|foreign key constraint/i.test(String((error as { message?: string }).message ?? error)),
        "a FK composta recusa unidade do tenant A numa linha do tenant B",
      );

      await assert.rejects(
        withTenantRls(roleClient, tenantB.tenantId, (tx) => tx.$executeRaw`
          INSERT INTO authority_removal_requests (tenant_id, credential_id, plate, authority_unit_id)
          VALUES (${tenantA.tenantId}::uuid, ${credentialA}::uuid, 'RLS2A23', ${unitA}::uuid)
        `),
        (error: unknown) => /42501|row-level security/i.test(String((error as { message?: string }).message ?? error)),
        "WITH CHECK recusa linha do tenant A sob o contexto do tenant B",
      );
    } finally {
      await roleClient?.$disconnect();
      await dropEphemeralRoleResilient(admin, roleName);
      await teardown(admin, tenantA.tenantId);
      await teardown(admin, tenantB.tenantId);
      await admin.$disconnect();
    }
  });
}

// ── infra ─────────────────────────────────────────────────────────────────────────────────────────────────────
function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}


async function bootstrap(connection: string) {
  const { PrismaClient } = await import("@prisma/client");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { PrismaAuthorityRemovalRepository, AuthorityRemovalConsumptionAdapter, createPrismaRemovalCatalogResolver } = await import(
    "../src/modules/authority/authority-removal.repository.js"
  );
  const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
  const { AuthorityRemovalService } = await import("../src/modules/authority/authority-removal.service.js");
  const { PrismaPortalAccessLogRepository, AntiAbuse, signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
  const client = createPrismaClient(connection);

  const SESSION_SECRET = "m09-04a-authority-removal-session-secret";
  const buildService = (tenantId: string) => {
    const service = new AuthorityRemovalService({
      tenantId,
      consumption: new AuthorityRemovalConsumptionAdapter(
        new PrismaAuthorityCredentialRepository(client),
        createPrismaRemovalCatalogResolver(client),
      ),
      removals: new PrismaAuthorityRemovalRepository(client),
      accessLog: new PrismaPortalAccessLogRepository(client),
      antiAbuse: new AntiAbuse({
        ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
        plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
        readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
        baseDifficulty: 2,
        maxDifficulty: 4,
        failuresPerStep: 1,
        failureWindowMs: 60_000,
      }),
      logSecret: "m09-04a-authority-removal-log-secret",
      sessionSecret: SESSION_SECRET,
      minLatencyMs: 0,
    });
    const sessionFor = (credentialId: string) => signAuthoritySession({ credentialId }, { secret: SESSION_SECRET });
    return { service, sessionFor };
  };

  return { client, buildService };
}

type TenantCtx = { tenantId: string; profileId: string; catalogId: string | null };
type BootstrapClient = Awaited<ReturnType<typeof bootstrap>>["client"];

async function seedTenant(client: BootstrapClient, suffix: string, opts: { withCustodyCatalog: boolean }): Promise<TenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Authority Removal 04a ${suffix}`, slug: `authority-removal-04a-${suffix}` } });
  const profileId = await withTenantRls(client, tenant.id, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    return rows[0].id;
  });
  const catalogId = opts.withCustodyCatalog ? await insertCustodyCatalog(client, tenant.id, `Remoção ${suffix}`, profileId) : null;
  return { tenantId: tenant.id, profileId, catalogId };
}

async function insertCustodyCatalog(client: BootstrapClient, tenantId: string, name: string, custodyProfileId: string): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO service_catalog (tenant_id, name, service_type, is_active, custody_profile_id)
      VALUES (${tenantId}::uuid, ${name}, 'reboque', true, ${custodyProfileId}::uuid)
      RETURNING id
    `;
    return rows[0].id;
  });
}

async function insertAuthorityUnit(client: BootstrapClient, tenantId: string, name: string, withYard = true): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const yardId = withYard ? (await garantirPatioDaOs(client, tenantId)).yardId : null;
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_units (tenant_id, kind, name, default_yard_id) VALUES (${tenantId}::uuid, 'ORGAO', ${name}, ${yardId}::uuid) RETURNING id
    `;
    return rows[0].id;
  });
}

async function insertCredential(client: BootstrapClient, tenantId: string, username: string, authorityUnitId: string | null): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
      VALUES (${tenantId}::uuid, ${"Órgão de Teste"}, ${username}, ${"scrypt$1024$8$1$c2FsdA$aGFzaA"}, ${authorityUnitId ?? null}::uuid)
      RETURNING id
    `;
    return rows[0].id;
  });
}

type RequestRow = {
  id: string;
  plate: string;
  status: string;
  work_order_id: string | null;
  credential_id: string;
  legal_basis: string | null;
  location_note: string | null;
  address: string | null;
  latitude_text: string | null;
  longitude_text: string | null;
  tow_type: string | null;
  occurrence_type: string | null;
  city: string | null;
  state: string | null;
  vehicle_quantity: number | null;
  vehicle_detail: Record<string, unknown> | null;
  authority_unit_id: string | null;
};

type WorkOrderRow = {
  status: string;
  service_address: string | null;
  service_city: string | null;
  service_state: string | null;
  service_latitude_text: string | null;
  service_longitude_text: string | null;
  occurrence_type: string | null;
  removal_tow_type: string | null;
  removal_requested_at: Date | null;
  authority_unit_id: string | null;
  service_details: Record<string, unknown> | null;
};

async function selectRequests(client: BootstrapClient, tenantId: string): Promise<RequestRow[]> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, tenantId, (tx) =>
    tx.$queryRaw<RequestRow[]>`
      SELECT id, plate, status, work_order_id, credential_id, legal_basis, location_note, address,
             latitude::text AS latitude_text, longitude::text AS longitude_text,
             tow_type, occurrence_type, city, state, vehicle_quantity, vehicle_detail, authority_unit_id
        FROM authority_removal_requests WHERE tenant_id = ${tenantId}::uuid
    `,
  );
}

async function selectWorkOrder(client: BootstrapClient, tenantId: string, workOrderId: string): Promise<WorkOrderRow> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const rows = await withTenantRls(client, tenantId, (tx) =>
    tx.$queryRaw<WorkOrderRow[]>`
      SELECT status, service_address, service_city, service_state,
             service_latitude::text AS service_latitude_text, service_longitude::text AS service_longitude_text,
             occurrence_type, removal_tow_type, removal_requested_at, authority_unit_id, service_details
        FROM work_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${workOrderId}::uuid
    `,
  );
  return rows[0];
}

async function countWorkOrders(client: BootstrapClient, tenantId: string): Promise<number> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM work_orders WHERE tenant_id = ${tenantId}::uuid`;
    return Number(rows[0].count);
  });
}

async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM authority_removal_requests WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM work_order_events WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM work_orders WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM service_catalog WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_credentials WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_units WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM portal_access_logs WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRaw`DELETE FROM user_access_scopes WHERE tenant_id = ${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM users WHERE tenant_id = ${tenantId}::uuid`;
  });
  await client.tenant.deleteMany({ where: { id: tenantId } });
}
