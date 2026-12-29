import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import type { SessaoRealHarness } from "./users-seg-desativado-sessao.js";

// Nada de `src/` entra por import estático: a suíte ajusta o ambiente antes de carregar a aplicação.

// B-REQUISITOS-DE-CRIACAO — toda OS criada pelo produto com banco nasce num pátio. Teste que cria OS por rota ou serviço
// chama isto antes: a organização ganha uma filial e UM pátio ativo e, com `userId`, a pessoa passa a ver a empresa inteira se
// ainda não tiver acesso gravado. Com um pátio só o servidor o preenche, e o corpo dos pedidos do teste não muda.
export async function garantirPatioDaOs(
  client: PrismaClient,
  tenantId: string,
  pessoa: { readonly userId?: string } = {},
): Promise<{ readonly branchId: string; readonly yardId: string }> {
  const branch = await client.branch.create({
    data: { tenant_id: tenantId, name: "Filial sintética", code: `OSP-${randomUUID().slice(0, 12)}`, kind: "FILIAL", status: "active" },
    select: { id: true },
  });
  const yard = await client.yard.create({
    data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio sintético", address: "Rua Sintética" },
    select: { id: true },
  });
  const { userId } = pessoa;
  if (userId && (await client.userAccessScope.count({ where: { tenant_id: tenantId, user_id: userId } })) === 0) {
    await client.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
    });
  }
  return { branchId: branch.id, yardId: yard.id };
}

export type Alcance = "empresa" | "nenhum" | { readonly patios?: readonly string[]; readonly filiais?: readonly string[] };
export type Pessoa = { readonly userId: string; readonly headers: Record<string, string> };

/** Troca o acesso gravado da pessoa pelo pedido. */
export async function gravarAlcance(client: PrismaClient, tenantId: string, userId: string, alcance: Alcance): Promise<void> {
  const base = { tenant_id: tenantId, user_id: userId, created_by: userId, updated_by: userId };
  await client.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: userId } });
  if (alcance === "nenhum") return;
  if (alcance === "empresa") {
    await client.userAccessScope.create({ data: { ...base, scope_type: "ORGANIZATION" } });
    return;
  }
  for (const yard_id of alcance.patios ?? []) await client.userAccessScope.create({ data: { ...base, scope_type: "YARD", yard_id } });
  for (const branch_id of alcance.filiais ?? []) await client.userAccessScope.create({ data: { ...base, scope_type: "BRANCH", branch_id } });
}

/** Pessoa com sessão real, o papel da organização com as permissões do catálogo e o alcance gravado. */
export async function novaPessoa(h: SessaoRealHarness, tenantId: string, papel: string, alcance: Alcance): Promise<Pessoa & { entrarNovamente: () => Promise<Pessoa> }> {
  const { ensurePermission } = await import("./db-permissions.js");
  const { entrar, novoUsuario, portador } = await import("./users-seg-desativado-sessao.js");
  if (!(await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: papel } }))) {
    const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog.js");
    const role = await h.admin.role.create({ data: { tenant_id: tenantId, key: papel, name: `Papel ${papel}`, scope: "tenant" } });
    for (const key of (ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
  }
  const novo = await novoUsuario(h, tenantId, `os-patio-${randomUUID().slice(0, 8)}`, papel);
  await gravarAlcance(h.admin, tenantId, novo.userId, alcance);
  const entrarNovamente = async (): Promise<Pessoa> => {
    const sessao = await entrar(h, { tenantId, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  };
  return { ...await entrarNovamente(), entrarNovamente };
}
