import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import {
  PrismaRemovalQueueGroupMembershipReader,
  RemovalQueueScopeUnavailableError,
  resolveRemovalQueueYardScope,
  type RemovalQueueGroupMembershipReader,
  type RemovalQueueScopeDeps,
} from "../src/modules/authority/authority-removal-queue-scope.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { GroupManagerMarksReader } from "../src/modules/group-panel/group-panel.types.js";

const TENANT_A = "10000000-0000-4000-8000-000000000001";
const USER_A = "20000000-0000-4000-8000-000000000001";
const YARD_1 = "30000000-0000-4000-8000-000000000001";
const GROUP_G = "40000000-0000-4000-8000-000000000001";
const DAY = new Date("2026-12-18T15:00:00.000Z");

const actor: AuthenticatedActor = {
  userId: USER_A,
  tenantId: TENANT_A,
  email: "gestor-a@example.test",
  roles: ["manager"],
  authType: "jwt",
};

function scopeReader(scopeType: "YARD" | "ORGANIZATION"): UserAccessScopeReader {
  return {
    async listByUserForTenant() {
      return scopeType === "YARD"
        ? [{ scope_type: "YARD", yard_id: YARD_1 }]
        : [{ scope_type: "ORGANIZATION" }];
    },
  };
}

const noMarks: GroupManagerMarksReader = { async listMarksForActor() { return []; } };
const liveMark: GroupManagerMarksReader = {
  async listMarksForActor() {
    return [{ groupId: GROUP_G, revokedAt: null }];
  },
};
const noMembership: RemovalQueueGroupMembershipReader = { async findActiveForTenant() { return null; } };

function deps(overrides: Partial<RemovalQueueScopeDeps> = {}): RemovalQueueScopeDeps {
  return {
    scopes: scopeReader("YARD"),
    marks: noMarks,
    memberships: noMembership,
    clock: () => DAY,
    ...overrides,
  };
}

test("fila: sem marca o alcance é o do escopo do usuário", async () => {
  assert.deepEqual(await resolveRemovalQueueYardScope(deps(), actor), {
    kind: "yards",
    yardIds: [YARD_1],
    source: "user_scope",
  });
  assert.deepEqual(
    await resolveRemovalQueueYardScope(deps({ scopes: scopeReader("ORGANIZATION") }), actor),
    { kind: "organization", source: "user_scope" },
  );
});

test("fila: adaptador de vínculo sempre filtra a organização ativa", async () => {
  const captured: unknown[] = [];
  const tx = {
    async $executeRaw() { return 1; },
    economicGroupMember: {
      async findFirst(input: unknown) {
        captured.push(input);
        return { id: "50000000-0000-4000-8000-000000000001" };
      },
    },
  };
  const prisma = {
    async $transaction<T>(work: (client: typeof tx) => Promise<T>): Promise<T> {
      return work(tx);
    },
  } as unknown as PrismaClient;
  const memberships = new PrismaRemovalQueueGroupMembershipReader(prisma);

  const result = await resolveRemovalQueueYardScope(
    deps({ marks: liveMark, memberships }),
    actor,
  );

  assert.deepEqual(result, { kind: "all_yards", source: "group_manager" });
  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0], {
    where: {
      tenant_id: TENANT_A,
      group_id: { in: [GROUP_G] },
      valid_from: { lte: new Date("2026-12-18T00:00:00.000Z") },
      OR: [
        { valid_to: null },
        { valid_to: { gt: new Date("2026-12-18T00:00:00.000Z") } },
      ],
    },
    select: { id: true },
  });
});

test("fila: porta de marcas ou vínculo falhando fecha com 503", async () => {
  const failingMarks: GroupManagerMarksReader = {
    async listMarksForActor() { throw new Error("marks_unavailable"); },
  };
  const failingMemberships: RemovalQueueGroupMembershipReader = {
    async findActiveForTenant() { throw new Error("memberships_unavailable"); },
  };

  for (const candidate of [
    deps({ marks: failingMarks }),
    deps({ marks: liveMark, memberships: failingMemberships }),
  ]) {
    await assert.rejects(
      () => resolveRemovalQueueYardScope(candidate, actor),
      (error: unknown) =>
        error instanceof RemovalQueueScopeUnavailableError &&
        error.status === 503 &&
        error.reason === "queue_scope_unavailable",
    );
  }
});
