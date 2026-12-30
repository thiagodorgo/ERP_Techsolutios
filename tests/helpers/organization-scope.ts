/** Concede à pessoa do teste o alcance da organização inteira, pelo mesmo cadastro que o servidor consulta em memória. */
export async function grantOrganizationScope(tenantId: string | undefined, userId: string | undefined): Promise<void> {
  if (!tenantId || !userId) return;
  const { getMemoryUserAccessScopeStoreForTests } = await import("../../src/modules/core-saas/services/user-access-scope.service.js");
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
}
