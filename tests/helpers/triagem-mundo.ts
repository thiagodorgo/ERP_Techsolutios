import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";

import type { PrismaClient } from "@prisma/client";

import { closeServer, getBaseUrl, requestJson } from "./auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./users-seg-desativado-sessao.js";
import { novaPessoa, type Alcance, type Pessoa } from "./work-order-yard.js";

// Pedidos do órgão, da entrada ao aceite: portal com sessão assinada e console com login real, sobre o app inteiro, no
// Postgres e sob papel sem superusuário e sem bypass de RLS. Quem chama força CORE_SAAS_PERSISTENCE antes de importar.

export type Resposta = { readonly status: number; readonly body: any };

export type MundoTriagem = {
  readonly h: SessaoRealHarness;
  readonly org: string;
  readonly outraOrg: string;
  readonly filial: string;
  readonly p1: string;
  readonly p2: string;
  readonly inativo: string;
  readonly fora: string;
  readonly servico: string;
  readonly perfil: string;
  readonly unidade: string;
  readonly portal: string;
  readonly servidorDoPortal: Server;
  readonly gestor: Pessoa;
};

export async function montarMundoTriagem(connectionString: string): Promise<MundoTriagem> {
  const { env } = await import("../../src/config/env.js");
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "A triagem -db precisa carregar o aplicativo em modo prisma");
  const { insertFilialSql } = await import("./yard-branch-seed.js");
  const h = await montarSessaoReal(connectionString);
  const org = (await novaOrganizacao(h, "triagem-1")).tenantId;
  const outraOrg = (await novaOrganizacao(h, "triagem-2")).tenantId;
  await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])`, [...TODOS_OS_MODULOS], [org, outraOrg]);
  const filial = await insertFilialSql(h.admin, org, { name: "Filial 1" });
  const p1 = await novoPatio(h.admin, org, filial, "Pátio 1");
  const p2 = await novoPatio(h.admin, org, filial, "Pátio 2");
  const inativo = await novoPatio(h.admin, org, filial, "Pátio desativado", false);
  const fora = await novoPatio(h.admin, outraOrg, await insertFilialSql(h.admin, outraOrg), "Pátio de fora");
  const [perfil] = await h.admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${org}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`;
  const servico = await novoServico(h.admin, org, perfil!.id);
  const unidade = await novaUnidade(h.admin, org, p1);
  (env as { PORTAL_TENANT_ID: string }).PORTAL_TENANT_ID = org;
  const { createPortalApp } = await import("../../src/portal-app.js");
  const servidorDoPortal = createPortalApp().listen(0);
  return {
    h, org, outraOrg, filial, p1, p2, inativo, fora, servico, perfil: perfil!.id, unidade, servidorDoPortal,
    portal: await getBaseUrl(servidorDoPortal),
    gestor: await novaPessoa(h, org, "manager", "empresa"),
  };
}

export async function desmontarMundoTriagem(m: MundoTriagem): Promise<void> {
  await closeServer(m.servidorDoPortal);
  await desmontarSessaoReal(m.h);
}

export async function novoPatio(admin: PrismaClient, org: string, filial: string, nome: string, active = true): Promise<string> {
  return (await admin.yard.create({ data: { tenant_id: org, branch_id: filial, name: nome, address: "Rua Sintética", active } })).id;
}

export async function novoServico(admin: PrismaClient, org: string, perfil: string | null, ativo = true): Promise<string> {
  const [servico] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO service_catalog (tenant_id, name, service_type, is_active, custody_profile_id)
    VALUES (${org}::uuid, ${`Remoção ${randomUUID().slice(0, 6)}`}, 'reboque', ${ativo}, ${perfil}::uuid) RETURNING id::text`;
  return servico!.id;
}

export async function novaUnidade(admin: PrismaClient, org: string, patio: string | null): Promise<string> {
  return (await admin.authorityUnit.create({ data: { tenant_id: org, kind: "UOP", name: "Unidade sintética", default_yard_id: patio } })).id;
}

export async function novaCredencial(m: Pick<MundoTriagem, "h" | "org">, unidade: string, orgao = "Órgão sintético", canUploadPhotos = false): Promise<string> {
  const { AUTHORITY_LOCATION_NOTICE_VERSION } = await import("../../src/modules/authority/authority-location-notice.js");
  const criada = await m.h.admin.authorityCredential.create({
    data: {
      tenant_id: m.org, username: `orgao-${randomUUID().slice(0, 8)}`, authority_name: orgao, password_hash: "sintetico", authority_unit_id: unidade,
      location_notice_version: AUTHORITY_LOCATION_NOTICE_VERSION, location_notice_accepted_at: new Date(),
      can_upload_photos: canUploadPhotos,
    },
  });
  return criada.id;
}

export const novaPlaca = (): string => `T${randomUUID().replace(/\W/g, "").slice(0, 6)}`.toUpperCase();

export async function noPortal(m: MundoTriagem, credencial: string, method: string, caminho: string, body?: unknown): Promise<Resposta> {
  const { signAuthoritySession } = await import("../../src/modules/portal-shared/index.js");
  const { env } = await import("../../src/config/env.js");
  const sessao = await signAuthoritySession({ credentialId: credencial }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET });
  const r = await fetch(`${m.portal}/portal/v1/authority${caminho}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${sessao}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const texto = await r.text();
  let lido: unknown = texto;
  try {
    lido = JSON.parse(texto);
  } catch {
    // resposta sem JSON: fica o texto
  }
  return { status: r.status, body: lido };
}

/** O pedido pelo portal. A referência das fotos muda a cada pedido: conferida aqui, vai em `fotos` e sai da comparação do corpo. */
export async function pedir(m: MundoTriagem, credencial: string, body: unknown): Promise<Resposta & { readonly fotos?: string }> {
  const r = await noPortal(m, credencial, "POST", "/removals", body);
  if (r.status !== 200) return r;
  const { photoTargetRef, ...data } = r.body.data;
  assert.match(String(photoTargetRef), /^[0-9a-f-]{36}$/);
  return { status: r.status, body: { ...r.body, data }, fotos: photoTargetRef };
}

// Os cenários que representam o operador enviam a revisão lida antes da ação.
export async function aceitarRevisado(m: MundoTriagem, quem: Pessoa, id: string): Promise<Resposta> {
  const expectedUpdatedAt = (await linha(m, id)).updated_at.toISOString();
  return noConsole(m, quem, "POST", `/${id}/receive`, { expectedUpdatedAt });
}

export async function juntarRevisados(m: MundoTriagem, quem: Pessoa, origem: string, destino: string): Promise<Resposta> {
  const [revisaoOrigem, revisaoDestino] = await Promise.all([linha(m, origem), linha(m, destino)]);
  return noConsole(m, quem, "POST", `/${origem}/merge`, {
    targetCallId: destino,
    expectedUpdatedAt: revisaoOrigem.updated_at.toISOString(),
    targetExpectedUpdatedAt: revisaoDestino.updated_at.toISOString(),
  });
}

export async function noConsole(m: MundoTriagem, quem: Pessoa, method: string, caminho: string, body?: unknown): Promise<Resposta> {
  const r = await requestJson(m.h.baseUrl, `/api/v1/authority-removals${caminho}`, { method, headers: quem.headers, ...(body === undefined ? {} : { body }) } as never);
  return { status: r.status, body: r.body };
}

export const pessoa = (m: MundoTriagem, papel: string, alcance: Alcance): Promise<Pessoa> => novaPessoa(m.h, m.org, papel, alcance);

export type LinhaDoPedido = {
  readonly photo_target_ref: string;
  readonly id: string; readonly credential_id: string; readonly status: string; readonly plate: string | null; readonly owner_name: string | null;
  readonly vehicle_model: string | null; readonly vehicle_color: string | null; readonly yard_id: string | null; readonly service_catalog_id: string | null;
  readonly work_order_id: string | null; readonly merged_into_id: string | null; readonly client_action_id: string | null; readonly address: string | null;
  readonly raw_input: any; readonly joined_entries: any[]; readonly new_info_at: Date | null; readonly updated_at: Date; readonly city: string | null;
  readonly legal_basis: string | null; readonly latitude: unknown; readonly state: string | null; readonly vehicle_quantity: number | null;
};

export const linhasDa = (m: MundoTriagem, credencial: string): Promise<LinhaDoPedido[]> =>
  m.h.admin.$queryRaw<LinhaDoPedido[]>`
    SELECT * FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND credential_id = ${credencial}::uuid ORDER BY created_at, id`;

export const linhasDaPlaca = (m: MundoTriagem, placa: string): Promise<LinhaDoPedido[]> =>
  m.h.admin.$queryRaw<LinhaDoPedido[]>`
    SELECT * FROM authority_removal_requests WHERE tenant_id = ${m.org}::uuid AND plate = ${placa} ORDER BY created_at, id`;

export const linha = async (m: MundoTriagem, id: string): Promise<LinhaDoPedido> =>
  (await m.h.admin.$queryRaw<LinhaDoPedido[]>`SELECT * FROM authority_removal_requests WHERE id = ${id}::uuid`)[0]!;

export const totalDeOs = (m: MundoTriagem): Promise<number> => m.h.admin.workOrder.count({ where: { tenant_id: m.org } });

export const COMPLETO = { ownerName: "Pessoa Sintética", vehicle: { model: "Modelo Sintético", color: "Prata" }, location: "Rua do Fato, 10" };
