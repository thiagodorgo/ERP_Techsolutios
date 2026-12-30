import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { readActiveGroupExitAccounts } from "../src/modules/core-saas/services/tenant-admin-guard.js";

test("P-GRUPO-COBERTURA-CONVITE-PENDENTE: a projeção exclui convite pendente sem senha própria", async () => {
  const admin = { role_assignments: [{ role_id: "admin" }], access_scopes: [], auth_identity_links: [] };
  const invitation = [{ id: "convite" }];
  const provisional = [{ must_change_password: true }];
  const ownPassword = [{ must_change_password: false }];
  const users = [
    { ...admin, id: "sem-senha", local_auth_credentials: [], user_invitations: invitation },
    { ...admin, id: "convite-aberto", local_auth_credentials: provisional, user_invitations: invitation },
    { ...admin, id: "senha-propria", local_auth_credentials: ownPassword, user_invitations: invitation },
    { ...admin, id: "provisoria-manual", local_auth_credentials: provisional, user_invitations: [] },
    { ...admin, id: "so-patio", local_auth_credentials: ownPassword, user_invitations: [], access_scopes: [{ scope_type: "YARD" }] },
  ];
  const tx = { user: { findMany: async () => users } } as unknown as Prisma.TransactionClient;

  const accounts = await readActiveGroupExitAccounts(tx, "organizacao");
  assert.deepEqual(
    accounts.filter(({ organizationWideAdmin }) => organizationWideAdmin).map(({ userId }) => userId),
    ["senha-propria", "provisoria-manual"],
  );
});
