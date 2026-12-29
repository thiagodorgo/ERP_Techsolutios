import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// -------------------------------------------------------------------------------------------------------------
// B-LEG-M01-04b0 — contraprova de BANCO do filtro `restriction_type=ANY`. O que o PostgreSQL prova: o `total`
// da lista é idêntico a `count(DISTINCT process_id)` das restrições ativas da organização no banco, o papel de
// aplicação é NOSUPERUSER NOBYPASSRLS e a leitura passa pelo RLS forçado. Três organizações para provar o
// isolamento. A camada de memória/rota mora em `b-leg-m01-04b0-restricao-qualquer.test.ts`.
// -------------------------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const WRITE: ImpoundActorContext["permissions"] = ["impound:read", "impound:create", "impound:update", "impound:transition"];
const READ_ONLY: ImpoundActorContext["permissions"] = ["impound:read"];

type Admin = ReturnType<typeof createPrismaClient>;
type Service = import("../src/modules/impound/impound.service.js").ImpoundService;
type Repository = import("../src/modules/impound/impound-prisma.repository.js").RlsPrismaImpoundRepository;

type TenantCtx = {
  readonly tenantId: string;
  readonly profileId: string;
  readonly secondaryProfileId: string;
  readonly yardId: string;
  readonly secondaryYardId: string;
  readonly userId: string;
  readonly manager: ImpoundActorContext;
  readonly reader: ImpoundActorContext;
};

function uniq(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

async function bootstrap(connection: string): Promise<{ admin: Admin; service: Service; repository: Repository }> {
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const admin = createPrismaClient(connection);
  const repository = new RlsPrismaImpoundRepository(admin);
  return { admin, service: new ImpoundService(repository), repository };
}

async function seedTenant(admin: Admin, suffix: string): Promise<TenantCtx> {
  const tenant = await admin.tenant.create({ data: { name: `Restricao Qualquer ${suffix}`, slug: `restricao-qualquer-${suffix}` } });
  await seedVehicleType(admin, tenant.id);
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
  const { profileId, secondaryProfileId, yardId, secondaryYardId, userId, readerId } = await withTenantRls(admin, tenant.id, async (tx) => {
    const profiles = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenant.id}::uuid, ${`Setor ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const yards = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES (${tenant.id}::uuid, ${branchId}::uuid, ${`Pátio ${suffix}`}, 'Rua Sintética, 1') RETURNING id
    `;
    const secondaryProfiles = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenant.id}::uuid, ${`Setor secundário ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const secondaryYards = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES (${tenant.id}::uuid, ${branchId}::uuid, ${`Pátio secundário ${suffix}`}, 'Rua Sintética, 2') RETURNING id
    `;
    const users = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email)
      VALUES (${tenant.id}::uuid, 'Gestor de Teste', ${`gestor-${suffix}@example.invalid`}) RETURNING id
    `;
    const readers = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email)
      VALUES (${tenant.id}::uuid, 'Auditor de Teste', ${`auditor-${suffix}@example.invalid`}) RETURNING id
    `;
    return {
      profileId: profiles[0]!.id,
      secondaryProfileId: secondaryProfiles[0]!.id,
      yardId: yards[0]!.id,
      secondaryYardId: secondaryYards[0]!.id,
      userId: users[0]!.id,
      readerId: readers[0]!.id,
    };
  });
  return {
    tenantId: tenant.id,
    profileId,
    secondaryProfileId,
    yardId,
    secondaryYardId,
    userId,
    manager: { tenantId: tenant.id, userId, roles: ["manager"], permissions: WRITE },
    reader: { tenantId: tenant.id, userId: readerId, roles: ["auditor"], permissions: READ_ONLY },
  };
}

async function openProcess(
  service: Service,
  ctx: TenantCtx,
  plate = "ANY9A21",
  profileId = ctx.profileId,
  yardId = ctx.yardId,
): Promise<string> {
  const process = await service.create(ctx.manager, withSeededVehicleType(ctx.manager, {
    profile_id: profileId,
    origin_authority: "Autoridade de teste",
    vehicle_plate: plate,
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: yardId,
  }));
  return process.id;
}

function isImpoundError(status: number, reason?: string) {
  return (error: unknown): boolean =>
    typeof error === "object" && error !== null && "statusCode" in error
    && (error as { statusCode: number }).statusCode === status
    && (reason === undefined || ("reason" in error && (error as { reason: string }).reason === reason));
}

if (!connectionString) {
  test("B-LEG-M01-04b0 · filtro ANY contra o PostgreSQL exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL 16 e aplique as migrações para executar esta suíte.",
  });
} else {
  const { admin, service } = await bootstrap(connectionString);
  test.after(async () => {
    await admin.$disconnect();
  });

  // ── T-29 -db · ANY no PostgreSQL, oráculo SQL e papel NOSUPERUSER NOBYPASSRLS ─────────────────────────────
  test("T-29 -db: ANY no PostgreSQL sob papel sem bypass, com oráculo SQL", async () => {
    const [a, b, c] = await Promise.all([seedTenant(admin, uniq()), seedTenant(admin, uniq()), seedTenant(admin, uniq())]);
    const p1 = await openProcess(service, a, "ANY1A21");
    const p2 = await openProcess(service, a, "ANY1A22", a.secondaryProfileId, a.secondaryYardId);
    const p3 = await openProcess(service, a, "ANY1A23");
    const p4 = await openProcess(service, a, "ANY1A24");
    const p5 = await openProcess(service, a, "ANY1A25");
    const pB = await openProcess(service, b, "ANY1B21");
    const pC = await openProcess(service, c, "ANY1C21");

    const day = 86_400_000;
    const now = Date.now();
    const past = new Date(now - 2 * day).toISOString();
    const future = new Date(now + day).toISOString();
    const closedValidTo = new Date(now - day).toISOString();

    // P1: duas restrições ativas SEM fundir; P2: BLOCK ativo; P3: encerrada; P4: início futuro; P5: limpo.
    await service.createLegalRestriction(a.manager, p1, { type: "RENAJUD", reason: "Renajud ativo", origin: "MANUAL", valid_from: past });
    await service.createLegalRestriction(a.manager, p1, { type: "THEFT", reason: "Furto ativo", origin: "MANUAL", valid_from: past });
    await service.createLegalRestriction(a.manager, p2, { type: "BLOCK", reason: "Bloqueio ativo", origin: "MANUAL", valid_from: past });
    const closed = await service.createLegalRestriction(a.manager, p3, { type: "FINANCING", reason: "Financiamento baixado", origin: "MANUAL", valid_from: past });
    await service.updateLegalRestriction(a.manager, p3, closed.id, { valid_to: closedValidTo, closure_reason: "Baixa fundamentada" });
    await service.createLegalRestriction(a.manager, p4, { type: "THEFT", reason: "Furto futuro", origin: "MANUAL", valid_from: future });

    // Organizações B e C com restrições ativas próprias para provar o isolamento do total.
    await service.createLegalRestriction(b.manager, pB, { type: "RENAJUD", reason: "Renajud da B", origin: "MANUAL", valid_from: past });
    await service.createLegalRestriction(c.manager, pC, { type: "JUDICIAL_CASE", reason: "Caso judicial da C", origin: "MANUAL", valid_from: past });

    const eligible = await service.list(a.manager, { yard_id: a.yardId, limit: 1 });
    const status = eligible.items[0]!.status;
    const queue = await service.list(a.manager, { status, yard_id: a.yardId, queue_totals: true, limit: 1, offset: 4 });
    assert.equal(queue.total, 4);
    assert.deepEqual(queue.items, []);
    assert.deepEqual(queue.queueTotals, [{
      status, total: 4, withRestriction: 1,
      byYard: [{ yardId: a.yardId, count: 4 }],
      byAuthority: [{ originAuthority: "Autoridade de teste", count: 4 }],
    }]);

    const anyA = await service.list(a.manager, { restriction_type: "ANY", limit: 50 });
    assert.deepEqual(anyA.items.map((item) => item.id).sort(), [p1, p2].sort(), "só P1 e P2 qualificam na organização A");
    assert.equal(anyA.total, 2, "total calculado DEPOIS do filtro");
    assert.equal(anyA.items.filter((item) => item.id === p1).length, 1, "P1 não duplica");
    assert.deepEqual(
      anyA.items.find((item) => item.id === p1)?.restrictionAlerts?.map((alert) => `${alert.type}:${alert.reason}`).sort(),
      ["RENAJUD:Renajud ativo", "THEFT:Furto ativo"],
    );

    const anyB = await service.list(b.manager, { restriction_type: "ANY", limit: 50 });
    assert.deepEqual(anyB.items.map((item) => item.id), [pB], "organização B vê apenas o próprio processo");
    assert.equal(anyB.total, 1);

    const anyC = await service.list(c.manager, { restriction_type: "ANY", limit: 50 });
    assert.deepEqual(anyC.items.map((item) => item.id), [pC]);
    assert.equal(anyC.total, 1);

    // Oráculo SQL: o total é a contagem DISTINTA por processo das restrições ativas da organização.
    const oracleA = (await admin.$queryRawUnsafe(
      `SELECT count(DISTINCT process_id)::int AS n FROM process_legal_restrictions
       WHERE tenant_id = $1::uuid AND valid_from <= now() AND valid_to IS NULL`,
      a.tenantId,
    )) as Array<{ n: number }>;
    assert.equal(oracleA[0]!.n, anyA.total, "o total da lista bate com o oráculo SQL da organização A");

    const oracleB = (await admin.$queryRawUnsafe(
      `SELECT count(DISTINCT process_id)::int AS n FROM process_legal_restrictions
       WHERE tenant_id = $1::uuid AND valid_from <= now() AND valid_to IS NULL`,
      b.tenantId,
    )) as Array<{ n: number }>;
    assert.equal(oracleB[0]!.n, anyB.total);

    // Papel de aplicação NOSUPERUSER NOBYPASSRLS e a mesma leitura sob o RLS forçado.
    const role = await createEphemeralRole(admin, connectionString!);
    try {
      const [atributos] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(atributos, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação é NOSUPERUSER NOBYPASSRLS");

      const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
      const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
      const roleService = new ImpoundService(new RlsPrismaImpoundRepository(role.client));
      const scopedRoleService = new ImpoundService(
        new RlsPrismaImpoundRepository(role.client),
        undefined,
        {
          listByUserForTenant: async (_userId: string, tenantId: string) =>
            tenantId === a.tenantId
              ? [{ scope_type: "AUTHORITY" as const, jurisdiction_profile_id: a.profileId }]
              : [],
        },
      );

      const anyASobPapel = await roleService.list(a.manager, { restriction_type: "ANY", limit: 50 });
      assert.deepEqual(anyASobPapel.items.map((item) => item.id).sort(), [p1, p2].sort());
      assert.equal(anyASobPapel.total, 2, "a lista do produto roda sob NOSUPERUSER NOBYPASSRLS");

      const recorteSetor = await scopedRoleService.list(a.manager, { restriction_type: "ANY", limit: 50 });
      assert.deepEqual(recorteSetor.items.map((item) => item.id), [p1], "o recorte AUTHORITY exclui o outro setor");
      assert.equal(recorteSetor.total, 1);

      const totaisRecorteSetor = await scopedRoleService.list(a.manager, {
        restriction_type: "ANY", queue_totals: true, limit: 1, offset: 1,
      });
      assert.deepEqual(totaisRecorteSetor.items, []);
      assert.equal(totaisRecorteSetor.total, recorteSetor.total, "T-05D-03-db: agregado e lista usam o mesmo alcance");
      assert.deepEqual(totaisRecorteSetor.queueTotals, [{
        status: recorteSetor.items[0]!.status, total: 1, withRestriction: 1,
        byYard: [{ yardId: a.yardId, count: 1 }],
        byAuthority: [{ originAuthority: "Autoridade de teste", count: 1 }],
      }]);

      const filtroCombinado = await roleService.list(a.manager, {
        restriction_type: "ANY",
        yard_id: a.yardId,
        search: "ANY1A21",
        limit: 50,
      });
      assert.deepEqual(filtroCombinado.items.map((item) => item.id), [p1], "ANY combina pátio e busca");
      assert.equal(filtroCombinado.total, 1);

      const anyBSobPapel = await roleService.list(b.manager, { restriction_type: "ANY", limit: 50 });
      assert.deepEqual(anyBSobPapel.items.map((item) => item.id), [pB]);
      const anyCSobPapel = await roleService.list(c.manager, { restriction_type: "ANY", limit: 50 });
      assert.deepEqual(anyCSobPapel.items.map((item) => item.id), [pC]);

      const oracleSobRls = await withTenantRls(role.client, a.tenantId, async (tx) =>
        (await tx.$queryRawUnsafe(
          `SELECT count(DISTINCT process_id)::int AS n FROM process_legal_restrictions
           WHERE tenant_id = $1::uuid AND valid_from <= now() AND valid_to IS NULL`,
          a.tenantId,
        )) as Array<{ n: number }>);
      assert.equal(oracleSobRls[0]!.n, anyA.total, "sob o contexto da dona, o oráculo bate com o total da lista");
    } finally {
      await role.drop();
    }

    // Controle: os cinco processos de A existem mesmo com o filtro ANY (sem filtro, cinco linhas).
    const semFiltro = await service.list(a.manager, { limit: 50 });
    assert.equal(semFiltro.total, 5);
    assert.equal(p5 !== p4 && p4 !== p3 && p3 !== p2 && p2 !== p1, true, "controle: processos distintos");
  });
}
