import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog.js";

// Os doubles antigos só conheciam a escrita. A concessão individual agora relê
// status, papel e permissões do autor na mesma transação antes de gravar.
export function addIndividualGrantWriterFixture(
  tx: Record<string, any>,
  permissions: readonly string[] = ROLE_PERMISSIONS.tenant_admin,
): void {
  const findUser = tx.user.findFirst;
  tx.user.findFirst = async (...args: unknown[]) => ({
    ...await findUser(...args), status: "active", local_auth_credentials: [],
  });
  tx.userRoleAssignment.findMany = async () => [{ role: { id: "writer-role", key: "tenant_admin" } }];
  const inherited = new Set<string>(ROLE_PERMISSIONS.tenant_admin);
  tx.rolePermission = { findMany: async () => permissions.filter((key) => inherited.has(key)).map((key) => ({ permission: { key } })) };
  tx.userPermissionGrant.findMany = async () => permissions.filter((key) => !inherited.has(key)).map((permission) => ({
    permission: { key: permission }, effect: "allow", starts_at: new Date("2000-01-01T00:00:00Z"), expires_at: null, revoked_at: null,
  }));
}
