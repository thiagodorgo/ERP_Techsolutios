import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import {
  PrismaRemovalQueueGroupMembershipReader,
  resolveRemovalQueueYardScope,
} from "../src/modules/authority/authority-removal-queue-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaGroupManagerMarksReader } from "../src/modules/group-panel/group-panel.prisma.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const CLOCK = () => new Date("2026-12-18T15:00:00.000Z");
let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

type Scenario = {
  readonly actor: AuthenticatedActor;
  readonly tenantA: string;
  readonly tenantB: string;
  readonly tenantC: string;
  readonly groupG: string;
  readonly groupG2: string;
  readonly yard1: string;
};

if (!connectionString) {
  test("B-GRV-RECEIVE-PERMISSAO: integração exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("fila: gestor do grupo vigente vê todos os pátios da organização ativa", async () => {
    await withRole(async (admin, role) => {
      const scenario = await seedScenario(admin, { membership: "active", mark: "live" });
      assert.deepEqual(await resolve(role, scenario.actor), {
        kind: "all_yards",
        source: "group_manager",
      });
    });
  });

  test("fila: marca revogada, de outro grupo, vencida, futura ou de outra identidade não amplia", async () => {
    await withRole(async (admin, role) => {
      const cases = [
        await seedScenario(admin, { membership: "active", mark: "revoked" }),
        await seedScenario(admin, { membership: "other_group", mark: "live" }),
        await seedScenario(admin, { membership: "expired", mark: "live" }),
        await seedScenario(admin, { membership: "future", mark: "live" }),
        await seedScenario(admin, { membership: "active", mark: "other_identity" }),
      ];
      for (const scenario of cases) {
        assert.deepEqual(await resolve(role, scenario.actor), {
          kind: "yards",
          yardIds: [scenario.yard1],
          source: "user_scope",
        });
      }
    });
  });

  test("fila: gestor de G ativo em A nunca usa vínculo de B nem C sob RLS", async () => {
    await withRole(async (admin, role) => {
      const scenario = await seedScenario(admin, { membership: "only_b", mark: "live" });
      await role.client.$executeRawUnsafe(
        "SELECT set_config('app.current_tenant_id', $1, false)",
        scenario.tenantB,
      );
      assert.deepEqual(await resolve(role, scenario.actor), {
        kind: "yards",
        yardIds: [scenario.yard1],
        source: "user_scope",
      });
    });
  });
}

async function resolve(role: EphemeralRole, actor: AuthenticatedActor) {
  return resolveRemovalQueueYardScope(
    {
      scopes: new RlsUserAccessScopeRepository(role.client),
      marks: new PrismaGroupManagerMarksReader(role.client),
      memberships: new PrismaRemovalQueueGroupMembershipReader(role.client),
      clock: CLOCK,
    },
    actor,
  );
}

async function withRole(run: (admin: PrismaClient, role: EphemeralRole) => Promise<void>): Promise<void> {
  const admin = await getPrisma();
  const role = await createEphemeralRole(
    admin,
    connectionString!,
    (url) => createPrismaClient(url, { max: 1 }),
  );
  try {
    const attributes = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      role.roleName,
    );
    assert.deepEqual(attributes, [{ rolsuper: false, rolbypassrls: false }]);
    await run(admin, role);
  } finally {
    await role.drop();
  }
}

async function seedScenario(
  db: PrismaClient,
  options: {
    readonly membership: "active" | "other_group" | "expired" | "future" | "only_b";
    readonly mark: "live" | "revoked" | "other_identity";
  },
): Promise<Scenario> {
  const suffix = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const identityA = randomUUID();
  const identityOther = randomUUID();
  const yard1 = randomUUID();
  const groupG = randomUUID();
  const groupG2 = randomUUID();

  await db.$executeRawUnsafe(
    "INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2),($3::uuid,$4)",
    groupG,
    `Grupo G ${suffix}`,
    groupG2,
    `Grupo G2 ${suffix}`,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6),($7::uuid,$8,$9)",
    tenantA,
    `Organização A ${suffix}`,
    `grv-a-${suffix}`,
    tenantB,
    `Organização B ${suffix}`,
    `grv-b-${suffix}`,
    tenantC,
    `Organização C ${suffix}`,
    `grv-c-${suffix}`,
  );
  const email = `gestor-${suffix}@example.test`;
  await db.$executeRawUnsafe(
    "INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4),($5::uuid,$6::uuid,$7,$4)",
    userA,
    tenantA,
    `Gestor A ${suffix}`,
    email,
    userB,
    tenantB,
    `Gestor B ${suffix}`,
  );
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantA);
  await db.$executeRawUnsafe(
    "INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$5::uuid,$3,$4)",
    yard1,
    tenantA,
    `Pátio Y1 ${suffix}`,
    "Endereço sintético",
    branchId,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)",
    tenantA,
    userA,
    yard1,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO auth_identities (id) VALUES ($1::uuid),($2::uuid)",
    identityA,
    identityOther,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO auth_identity_links (identity_id,tenant_id,user_id,attached_via) VALUES ($1::uuid,$2::uuid,$3::uuid,'backfill'),($4::uuid,$5::uuid,$6::uuid,'backfill')",
    identityA,
    tenantA,
    userA,
    identityOther,
    tenantB,
    userB,
  );

  const markedIdentity = options.mark === "other_identity" ? identityOther : identityA;
  const revokedAt = options.mark === "revoked" ? new Date("2026-12-17T12:00:00.000Z") : null;
  await db.economicGroupManager.create({
    data: {
      tenant_id: tenantA,
      group_id: groupG,
      identity_id: markedIdentity,
      revoked_at: revokedAt,
    },
  });

  if (options.membership === "active") {
    await insertMembership(db, tenantA, groupG, "2026-01-01", null);
  } else if (options.membership === "other_group") {
    await insertMembership(db, tenantA, groupG2, "2026-01-01", null);
  } else if (options.membership === "expired") {
    await insertMembership(db, tenantA, groupG, "2026-01-01", "2026-12-18");
  } else if (options.membership === "future") {
    await insertMembership(db, tenantA, groupG, "2026-12-19", null);
  } else {
    await insertMembership(db, tenantB, groupG, "2026-01-01", null);
    await insertMembership(db, tenantC, groupG2, "2026-01-01", null);
  }

  return {
    actor: { userId: userA, tenantId: tenantA, email, roles: ["manager"], authType: "jwt" },
    tenantA,
    tenantB,
    tenantC,
    groupG,
    groupG2,
    yard1,
  };
}

async function insertMembership(
  db: PrismaClient,
  tenantId: string,
  groupId: string,
  validFrom: string,
  validTo: string | null,
): Promise<void> {
  await db.$executeRawUnsafe(
    "INSERT INTO economic_group_members (tenant_id,group_id,valid_from,valid_to) VALUES ($1::uuid,$2::uuid,$3::date,$4::date)",
    tenantId,
    groupId,
    validFrom,
    validTo,
  );
}
