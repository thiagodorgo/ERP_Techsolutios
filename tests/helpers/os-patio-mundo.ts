import { randomUUID } from "node:crypto";

import { requestJson } from "./auth-identity-fixture.js";
import { ensurePermission } from "./db-permissions.js";
import { TODOS_OS_MODULOS } from "./san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./users-seg-desativado-sessao.js";

// B-SEG-OS-PATIO (F2 e F3) — a semente comum: servidor real, login real, perfis e alcance no banco, papel sem bypass de
// RLS, duas organizações e dois pátios. Quem chama força `CORE_SAAS_PERSISTENCE = "prisma"` antes de importar.

export type Alcance = "empresa" | "nenhum" | { readonly patios: readonly string[] };
export type Pessoa = { readonly userId: string; readonly headers: Record<string, string> };
export type Resposta = { readonly status: number; readonly body: any };
export type MundoOsPatio = {
  readonly h: SessaoRealHarness;
  readonly org: string;
  readonly outraOrg: string;
  readonly p1: string;
  readonly p2: string;
  readonly unidade1: string;
  readonly unidade2: string;
  readonly unidadeFora: string;
};

export async function montarOsPatio(connectionString: string, tag: string): Promise<MundoOsPatio> {
  const h = await montarSessaoReal(connectionString);
  try {
    return await semear(h, tag);
  } catch (error) {
    await desmontarSessaoReal(h);
    throw error;
  }
}

async function semear(h: SessaoRealHarness, tag: string): Promise<MundoOsPatio> {
  const org = (await novaOrganizacao(h, `${tag}-1`)).tenantId;
  const outraOrg = (await novaOrganizacao(h, `${tag}-2`)).tenantId;
  await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
  const { insertFilialSql } = await import("./yard-branch-seed.js");
  const patioComUnidade = async (tenant_id: string, nome: string): Promise<readonly [string, string]> => {
    const branch_id = await insertFilialSql(h.admin, tenant_id, { name: `Filial ${nome}` });
    const patio = await h.admin.yard.create({ data: { tenant_id, branch_id, name: `Pátio ${nome}`, address: "Rua Sintética" } });
    const unidade = await h.admin.authorityUnit.create({ data: { tenant_id, kind: "UOP", name: `Unidade ${nome}`, default_yard_id: patio.id } });
    return [patio.id, unidade.id];
  };
  const [p1, unidade1] = await patioComUnidade(org, "um");
  const [p2, unidade2] = await patioComUnidade(org, "dois");
  const [, unidadeFora] = await patioComUnidade(outraOrg, "fora");
  return { h, org, outraOrg, p1, p2, unidade1, unidade2, unidadeFora };
}

async function papelDoCatalogo(m: MundoOsPatio, papel: string): Promise<string> {
  const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog.js");
  const existente = await m.h.admin.role.findFirst({ where: { tenant_id: m.org, key: papel } });
  if (existente) return existente.id;
  const role = await m.h.admin.role.create({ data: { tenant_id: m.org, key: papel, name: `Papel ${papel}`, scope: "tenant" } });
  for (const key of (ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!) {
    const permission = await ensurePermission(m.h.admin, key);
    await m.h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
  }
  return role.id;
}

export async function gravarAlcance(m: MundoOsPatio, userId: string, alcance: Alcance): Promise<void> {
  const base = { tenant_id: m.org, user_id: userId, created_by: userId, updated_by: userId };
  await m.h.admin.userAccessScope.deleteMany({ where: { tenant_id: m.org, user_id: userId } });
  if (alcance === "nenhum") return;
  if (alcance === "empresa") await m.h.admin.userAccessScope.create({ data: { ...base, scope_type: "ORGANIZATION" } });
  else for (const yard_id of alcance.patios) await m.h.admin.userAccessScope.create({ data: { ...base, scope_type: "YARD", yard_id } });
}

let sequencia = 0;
export async function novaPessoa(m: MundoOsPatio, papeis: readonly string[], alcance: Alcance): Promise<Pessoa> {
  const ids: string[] = [];
  for (const papel of papeis) ids.push(await papelDoCatalogo(m, papel));
  const novo = await novoUsuario(m.h, m.org, `os-patio-${++sequencia}`, papeis[0]!);
  for (const role_id of ids.slice(1)) await m.h.admin.userRoleAssignment.create({ data: { tenant_id: m.org, user_id: novo.userId, role_id } });
  await gravarAlcance(m, novo.userId, alcance);
  const sessao = await entrar(m.h, { tenantId: m.org, email: novo.email, password: novo.password });
  return { userId: novo.userId, headers: portador(sessao.accessToken) };
}

export async function novaOs(m: MundoOsPatio, titulo: string, dados: Record<string, unknown> = {}, tenant_id = m.org): Promise<string> {
  const os = await m.h.admin.workOrder.create({ data: { tenant_id, code: `OSP-${randomUUID().slice(0, 8)}`, title: titulo, ...dados } as never });
  return os.id;
}

export async function chamar(m: MundoOsPatio, quem: Pessoa, caminho: string, method = "GET", body?: Record<string, unknown>): Promise<Resposta> {
  const r = await requestJson(m.h.baseUrl, `/api/v1${caminho}`, { method, headers: quem.headers, ...(body === undefined ? {} : { body }) });
  return { status: r.status, body: r.body };
}
