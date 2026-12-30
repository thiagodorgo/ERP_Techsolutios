import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { readActiveGroupExitAccounts } from "../src/modules/core-saas/services/tenant-admin-guard.js";

const now = new Date("2026-12-30T08:00:00Z");
const past = new Date(now.getTime() - 1);
const future = new Date(now.getTime() + 1);

const invitations = {
  ausente: [],
  pendente: [{ id: "atual", expires_at: future, used_at: null, revoked_at: null }],
  vencido: [{ id: "antigo", expires_at: past, used_at: null, revoked_at: null }],
  revogado: [{ id: "antigo", expires_at: future, used_at: null, revoked_at: past }],
  substituido: [
    { id: "antigo", expires_at: future, used_at: null, revoked_at: past },
    { id: "novo", expires_at: future, used_at: null, revoked_at: null },
  ],
  usado: [{ id: "antigo", expires_at: future, used_at: past, revoked_at: null }],
};

const passwords = {
  ausente: [],
  provisoria: [{ must_change_password: true, locked_until: null }],
  propria: [{ must_change_password: false, locked_until: null }],
  bloqueada: [{ must_change_password: false, locked_until: future }],
  desbloqueada: [{ must_change_password: false, locked_until: past }],
  limite: [{ must_change_password: false, locked_until: now }],
};

type Account = {
  id: string;
  status: string;
  role_assignments: { role_id: string }[];
  access_scopes: { scope_type: string }[];
  auth_identity_links: { attached_via: string }[];
  local_auth_credentials: { must_change_password: boolean; locked_until: Date | null }[];
  user_invitations: { id: string; expires_at: Date; used_at: Date | null; revoked_at: Date | null }[];
  mfa_enrollments: { status: string; locked_until: Date | null }[];
};

function admin(): Account {
  return {
    id: "admin",
    status: "active",
    role_assignments: [{ role_id: "admin" }],
    access_scopes: [],
    auth_identity_links: [],
    local_auth_credentials: passwords.propria,
    user_invitations: invitations.ausente,
    mfa_enrollments: [],
  };
}

function transaction(accounts: Account[]): Prisma.TransactionClient {
  return {
    user: {
      async findMany({ where, select }: Prisma.UserFindManyArgs) {
        assert.equal(where?.tenant_id, "organizacao");
        assert.equal(where?.status, "active");
        return accounts.filter(({ status }) => status === where.status).map((account) => {
          const invitationSelection = select?.user_invitations;
          const invitationWhere = typeof invitationSelection === "object" ? invitationSelection.where : undefined;
          const enrollmentSelection = select?.mfa_enrollments;
          const enrollmentWhere = typeof enrollmentSelection === "object" ? enrollmentSelection.where : undefined;
          return {
            ...account,
            user_invitations: account.user_invitations.filter((invitation) =>
              (!invitationWhere || invitationWhere.revoked_at !== null || invitation.revoked_at === null) &&
              (!invitationWhere || invitationWhere.used_at !== null || invitation.used_at === null)),
            mfa_enrollments: account.mfa_enrollments.filter(({ status }) => !enrollmentWhere?.status || status === enrollmentWhere.status),
          };
        });
      },
    },
  } as unknown as Prisma.TransactionClient;
}

test("P-GRUPO-COBERTURA-CONVITE-PENDENTE: matriz de convite e senha", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const expected: Record<keyof typeof passwords, boolean> = {
    ausente: false,
    provisoria: false,
    propria: true,
    bloqueada: false,
    desbloqueada: true,
    limite: true,
  };

  for (const [invitation, userInvitations] of Object.entries(invitations)) {
    for (const password of Object.keys(passwords) as (keyof typeof passwords)[]) {
      await t.test(invitation + " / senha " + password, async () => {
        const tx = transaction([{
          ...admin(),
          local_auth_credentials: passwords[password],
          user_invitations: userInvitations,
        }]);
        const [account] = await readActiveGroupExitAccounts(tx, "organizacao");
        assert.equal(account?.organizationWideAdmin, expected[password]);
      });
    }
  }
});

test("P-GRUPO-COBERTURA-CONVITE-PENDENTE: situação da conta, alcance e segundo fator", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const accounts = [
    { ...admin(), id: "inativo", status: "inactive" },
    { ...admin(), id: "sem-perfil", role_assignments: [] },
    { ...admin(), id: "so-patio", access_scopes: [{ scope_type: "YARD" }] },
    { ...admin(), id: "empresa-inteira", access_scopes: [{ scope_type: "ORGANIZATION" }] },
    { ...admin(), id: "mfa-bloqueado", mfa_enrollments: [{ status: "active", locked_until: future }] },
    { ...admin(), id: "mfa-expirado", mfa_enrollments: [{ status: "active", locked_until: past }] },
    { ...admin(), id: "mfa-no-limite", mfa_enrollments: [{ status: "active", locked_until: now }] },
    { ...admin(), id: "mfa-revogado", mfa_enrollments: [{ status: "revoked", locked_until: future }] },
  ];
  const actual = await readActiveGroupExitAccounts(transaction(accounts), "organizacao");
  assert.equal(actual.some(({ userId }) => userId === "inativo"), false);
  assert.deepEqual(
    actual.filter(({ organizationWideAdmin }) => organizationWideAdmin).map(({ userId }) => userId),
    ["empresa-inteira", "mfa-expirado", "mfa-no-limite", "mfa-revogado"],
  );
});
