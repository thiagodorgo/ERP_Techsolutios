import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { ProviderAuthorityPrismaReader } from "../src/modules/provider-connections/provider-authority-prisma.reader.js";

for (const withdrawn of ["role", "grant"] as const) {
  test(`Autoridade transacional: retirada de ${withdrawn} espera a decisão em andamento`, async () => {
    const locked = new Set<string>();
    let revoked = false;
    const tx = {
      $queryRaw: async (parts: TemplateStringsArray) => {
        const sql = parts.join("?");
        if (sql.includes("FOR SHARE")) {
          if (sql.includes("user_role_assignments")) locked.add("role");
          if (sql.includes("user_permission_grants")) locked.add("grant");
        }
        return [];
      },
      user: { findFirst: async () => ({ status: "active", local_auth_credentials: [] }) },
      userRoleAssignment: { findMany: async ({select}: any) => select.role.select.id
        ? [{ role: { id: "admin-role", key: "tenant_admin" } }]
        : (() => {
          // A retirada chega depois de ler o papel, antes de terminar a autoridade.
          revoked = !locked.has(withdrawn);
          return [{role: {role_permissions: []}}];
        })() },
      userPermissionGrant: { findMany: async () => [{ effect: "allow", starts_at: new Date(0), expires_at: null,
        revoked_at: withdrawn === "grant" && revoked ? new Date() : null,
        permission: { key: "provider_connections:manage" } }] },
    };
    const reader = new ProviderAuthorityPrismaReader(tx as unknown as Prisma.TransactionClient, "organization");
    const authority = await reader.authorize("confirmer", "provider_connections:manage", true);
    assert.equal(authority, "organization");
    assert.equal(revoked, false, "A autoridade usada na decisão não pode ter sido retirada durante sua leitura");
    assert.deepEqual([...locked].sort(), ["grant", "role"]);
  });
}
