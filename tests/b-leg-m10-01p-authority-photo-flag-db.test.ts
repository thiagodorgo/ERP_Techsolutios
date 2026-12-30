import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  desmontarSessaoReal,
  montarSessaoReal,
  novaOrganizacao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";

import type { AuthorityRepairPhotoDeps } from "../src/modules/authority/authority-repair-photo.service.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01p (parte `can_upload_photos` / D-DONO-1512-Q01-FOTO) — as provas de BANCO sob o papel
// efêmero NOSUPERUSER NOBYPASSRLS.
//
//   T-P6c-db  credencial ACTIVE com `can_upload_photos=false` no PRISMA: o upload do authority-portal
//             devolve `forbidden`, NUNCA lê o multipart (loadUpload 0×), NUNCA chama o impound e grava
//             exatamente UMA linha `portal_access_logs` FORBIDDEN com `process_id` NULL;
//   T-P8-db   o POST de criação (rota real, sob RBAC persistente) grava a auditoria `authority_credential.
//             created` com `canUploadPhotos` (allowlist) — sem never senha/hash/username; e o gestor SEM a
//             permissão leva 403 `permission_required`;
//   T-P8b-db  o POST /photo-upload (rota real) grava `authority_credential.photo_upload_changed` com
//             metadata allowlisted EXATA {oldValue,newValue} — alternância false→true→false.
//
// A trilha probatória do ACESSO vive em `portal_access_logs` (append-only, lida pelo admin da fixture); a
// auditoria de PROVISIONAMENTO vive em `audit_logs`. Ambas só existem em prisma (nesta suíte o
// process.env.CORE_SAAS_PERSISTENCE = "prisma").
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M10-01p · T-P6c-db/T-P8-db/T-P8b-db exigem DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  const SESSION_SECRET = "authority-photo-flag-db-session-secret-32";
  const LOG_SECRET = "authority-photo-flag-db-log-secret-32";

  // Envelope que a auditoria do ERP acrescenta a TODA linha de `audit_logs` (não é metadado do chamador;
  // as chaves opcionais — actorEmail/requestId/ipAddress/userAgent — só aparecem quando definidas). Para
  // isolar o que o CONTROLADOR contribui, tira-se o envelope inteiro e compara o resto com a allowlist.
  const AUDIT_ENVELOPE = new Set([
    "actorType",
    "actorEmail",
    "outcome",
    "severity",
    "correlationId",
    "requestId",
    "ipAddress",
    "userAgent",
    "resourceType",
    "resourceId",
  ]);

  let harnessPromise: Promise<SessaoRealHarness> | undefined;

  const harness = (): Promise<SessaoRealHarness> =>
    (harnessPromise ??= (async () => {
      const h = await montarSessaoReal(connectionString);

      try {
        const { env } = await import("../src/config/env.js");

        assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte roda em prisma, nunca em memória");
        assert.equal((await import("../src/database/prisma.js")).prisma, h.client, "o portão e o app usam o papel efêmero");
      } catch (error) {
        await desmontarSessaoReal(h);
        throw error;
      }

      return h;
    })());

  after(async () => {
    if (harnessPromise) {
      const h = await harnessPromise.catch(() => undefined);

      if (h) {
        await desmontarSessaoReal(h);
      }
    }
  });

  // Usuário com o papel `tenant_admin` E a permissão `authority_credentials:manage` ligada no banco (o mesmo
  // molde de `administradorDe`, que NÃO concede authority_credentials:manage — por isso serve também de prova
  // negativa do 403). O token é assinado direto, sem `sid`, para um usuário ativo.
  async function gestorDeCredenciais(
    h: SessaoRealHarness,
    tenantId: string,
  ): Promise<{ readonly userId: string; readonly headers: Record<string, string> }> {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const role =
      (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: "tenant_admin" } })) ??
      (await h.admin.role.create({
        data: { tenant_id: tenantId, key: "tenant_admin", name: "Papel tenant_admin", scope: "tenant" },
      }));

    // A emissão cria a unidade e o seu vínculo de pátio padrão.
    for (const key of ["authority_credentials:manage", "screen:registry.authorityCredentials", "authority_units:create", "authority_units:update"]) {
      const permission = await h.admin.permission.upsert({ where: { key }, update: {}, create: { key, description: `Permissão ${key}` } });
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }

    const user = await h.admin.user.create({
      data: {
        tenant_id: tenantId,
        name: "Gestor de credenciais",
        email: `gestor-cred-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`,
        status: "active",
      },
    });

    await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });

    await h.admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["tenant_admin"] });

    return { userId: user.id, headers: { authorization: `Bearer ${token}` } };
  }

  // As rotas do CONSOLE `/authority-credentials` são classificadas para o módulo `patios` (route-modules.ts) e o
  // gate de módulo rebate a organização que não o contratou ANTES do RBAC. Habilitar o módulo deixa a prova
  // alcançar a checagem de permissão (e a negativa `permission_required` de T-P8-db ser de RBAC, não de módulo).
  async function habilitarPatios(h: SessaoRealHarness, tenantId: string): Promise<void> {
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  }

  async function patioDaUnidade(h: SessaoRealHarness, tenantId: string, tag: string): Promise<string> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, tenantId);
    const yard = await h.admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branchId, name: `Pátio ${tag}`, address: `Endereço ${tag}` },
    });
    return yard.id;
  }

  function contribChaves(metadata: unknown): string[] {
    const record = metadata as Record<string, unknown>;
    return Object.keys(record).filter((key) => !AUDIT_ENVELOPE.has(key)).sort();
  }

  test("T-P6c-db — ACTIVE com false no Prisma: forbidden, multipart não lido, impound intocado, 1 linha FORBIDDEN sem process_id", async () => {
    const h = await harness();
    const org = await novaOrganizacao(h, "m10-01p-p6c");

    const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
    const { PrismaPortalAccessLogRepository } = await import("../src/modules/portal-shared/portal-access-log.repository.js");
    const { AuthorityRepairPhotoService } = await import("../src/modules/authority/authority-repair-photo.service.js");
    const { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, signAuthoritySession } = await import("../src/modules/portal-shared/index.js");

    const credentials = new PrismaAuthorityCredentialRepository(h.client);
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const unit = await h.admin.authorityUnit.create({
      data: { tenant_id: org.tenantId, kind: "ORGAO", name: "Unidade Central" },
    });
    const created = await credentials.create({
      tenantId: org.tenantId,
      authorityName: "Órgão Central",
      username: `central-${Date.now()}`,
      passwordHash: "scrypt$1024$8$1$c2FsdA$aGFzaA",
      createdBy: null,
      canUploadPhotos: false,
      authorityUnitId: unit.id,
    });

    let impoundCalls = 0;
    const impound = {
      listRepairPhotos: async () => {
        impoundCalls += 1;
        throw new Error("impound.listRepairPhotos não deve ser chamado no FORBIDDEN");
      },
      addInspectionPhoto: async () => {
        impoundCalls += 1;
        throw new Error("impound.addInspectionPhoto não deve ser chamado no FORBIDDEN");
      },
      getInspectionPhotoDownload: async () => {
        impoundCalls += 1;
        throw new Error("impound.getInspectionPhotoDownload não deve ser chamado no FORBIDDEN");
      },
    } as unknown as AuthorityRepairPhotoDeps["impound"];

    const service = new AuthorityRepairPhotoService({
      currentProcessAccess: async () => { throw new Error("alcance não deve ser consultado sem a concessão de envio"); },
      tenantId: org.tenantId,
      credentials,
      approvals: {
        findLinkedRelease: async () => {
          throw new Error("approvals.findLinkedRelease não deve ser chamado no FORBIDDEN");
        },
      },
      presentations: {
        findById: async () => {
          throw new Error("presentations.findById não deve ser chamado no FORBIDDEN");
        },
      },
      impound,
      accessLog: new PrismaPortalAccessLogRepository(h.client),
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: LOG_SECRET,
      sessionSecret: SESSION_SECRET,
      minLatencyMs: 0,
    });

    let loadUploadCalls = 0;
    const session = await signAuthoritySession({ credentialId: created.id }, { secret: SESSION_SECRET });

    const result = await service.upload({
      authorization: `Bearer ${session}`,
      processId: crypto.randomUUID(),
      presentationId: crypto.randomUUID(),
      ip: "127.0.0.1",
      loadUpload: async () => {
        loadUploadCalls += 1;
        throw new Error("loadUpload não deve ser chamado no FORBIDDEN");
      },
    });

    assert.equal(result.kind, "forbidden", "flag false no prisma → forbidden (nunca session_invalid/created)");
    assert.equal(loadUploadCalls, 0, "o multipart não pode ser lido com flag false");
    assert.equal(impoundCalls, 0, "o impound não pode ser tocado no FORBIDDEN");

    // A trilha probatória: EXATAMENTE uma linha FORBIDDEN de REPAIR_PHOTO_UPLOADED, sem process_id.
    const rows = await h.admin.portalAccessLog.findMany({
      where: { tenant_id: org.tenantId },
      orderBy: { occurred_at: "asc" },
    });

    assert.equal(rows.length, 1, "exatamente UMA linha de acesso no tenant");
    assert.equal(rows[0]!.portal, "AUTHORITY");
    assert.equal(rows[0]!.action, "REPAIR_PHOTO_UPLOADED");
    assert.equal(rows[0]!.outcome, "FORBIDDEN");
    assert.equal(rows[0]!.process_id, null, "FORBIDDEN nunca carrega process_id (portal_access_logs_process_found_chk)");
  });

  test("T-P8-db — criação (rota real) audita canUploadPhotos; gestor sem permissão leva 403 permission_required", async () => {
    const h = await harness();
    const org = await novaOrganizacao(h, "m10-01p-p8db");
    const gestor = await gestorDeCredenciais(h, org.tenantId);

    // Negativa em ORGANIZAÇÃO SEPARADA: o administrador PADRÃO (tenant_admin sem authority_credentials:manage)
    // é recusado. Org própria evita a contaminação do papel compartilhado (o gestor adiciona a permissão no
    // mesmo `tenant_admin` e, se fosse o mesmo tenant, o admin também a herdaria e a prova negativa falsearia).
    const { administradorDe } = await import("./helpers/users-seg-desativado-sessao.js");
    const orgNeg = await novaOrganizacao(h, "m10-01p-p8db-neg");
    const admin = await administradorDe(h, orgNeg.tenantId);

    await habilitarPatios(h, org.tenantId);
    await habilitarPatios(h, orgNeg.tenantId);
    const yardId = await patioDaUnidade(h, org.tenantId, "p8db");

    const negado = await requestJson(h.baseUrl, "/api/v1/authority-credentials", {
      method: "POST",
      headers: admin.headers,
      body: { authority_name: "Órgão Central", username: "orgao.negado" },
    });
    assert.equal(negado.status, 403);
    assert.deepEqual(negado.body.error, {
      code: "FORBIDDEN",
      reason: "permission_required",
      message: "One of these permissions is required: authority_credentials:manage.",
    });

    // Positiva: o gestor com a permissão ligada cria (flag ausente → false) e o `created` entra na auditoria.
    const criado = await requestJson(h.baseUrl, "/api/v1/authority-credentials", {
      method: "POST",
      headers: gestor.headers,
      body: { authority_name: "Órgão Central", username: "orgao.auditado", authority_unit_name: "Unidade Um", yard_id: yardId, agent_phone: "11988887777", agent_email: "agente@example.com", can_upload_photos: false },
    });
    assert.equal(criado.status, 201);
    const dto = criado.body.data as { id: string; canUploadPhotos: boolean; status: string };
    assert.equal(dto.canUploadPhotos, false, "flag ausente/explicita false → false");

    const trilhas = await h.admin.auditLog.findMany({
      where: { tenant_id: org.tenantId, action: "authority_credential.created" },
    });
    assert.equal(trilhas.length, 1, "uma única trilha created na organização");
    const metadata = trilhas[0]!.metadata as Record<string, unknown>;
    assert.deepEqual(contribChaves(metadata), ["accessStatus", "canUploadPhotos", "delivery", "status"], "só a allowlist do criado + envelope");
    assert.equal(metadata.canUploadPhotos, false, "canUploadPhotos entra na auditoria com o valor efetivo");
    assert.equal(metadata.status, "ACTIVE");
    // B-CRED-AUTORIDADE-LINK: não há mais senha gerada; a trilha diz a situação do acesso e do envio.
    assert.equal(metadata.accessStatus, "AWAITING_SEND");
    assert.equal(metadata.delivery, "unavailable");
    const json = JSON.stringify(metadata).toLowerCase();
    assert.ok(!json.includes("orgao.auditado"), "o username não vaza na auditoria");
    assert.ok(!json.includes("órgão central"), "o authority_name não vaza na auditoria");
    assert.ok(!json.includes("agente@example.com") && !json.includes("98888"), "o contato do agente não vaza na auditoria");
    assert.ok(!json.includes("scrypt"), "nenhum hash de senha vaza na auditoria");
  });

  test("T-P8b-db — /photo-upload (rota real) audita {oldValue,newValue} exatos na alternância", async () => {
    const h = await harness();
    const org = await novaOrganizacao(h, "m10-01p-p8bdb");
    const gestor = await gestorDeCredenciais(h, org.tenantId);

    await habilitarPatios(h, org.tenantId);
    const yardId = await patioDaUnidade(h, org.tenantId, "p8bdb");

    const criado = await requestJson(h.baseUrl, "/api/v1/authority-credentials", {
      method: "POST",
      headers: gestor.headers,
      body: { authority_name: "Órgão Central", username: "orgao.alterna", authority_unit_name: "Unidade Um", yard_id: yardId, agent_phone: "11988887777", agent_email: "agente@example.com" },
    });
    assert.equal(criado.status, 201);
    const id = (criado.body.data as { id: string }).id;

    const liga = await requestJson(h.baseUrl, `/api/v1/authority-credentials/${id}/photo-upload`, {
      method: "POST",
      headers: gestor.headers,
      body: { can_upload_photos: true },
    });
    assert.equal(liga.status, 200);
    assert.equal((liga.body.data as { canUploadPhotos: boolean }).canUploadPhotos, true);

    const desliga = await requestJson(h.baseUrl, `/api/v1/authority-credentials/${id}/photo-upload`, {
      method: "POST",
      headers: gestor.headers,
      body: { can_upload_photos: false },
    });
    assert.equal(desliga.status, 200);
    assert.equal((desliga.body.data as { canUploadPhotos: boolean }).canUploadPhotos, false);

    const trilhas = await h.admin.auditLog.findMany({
      where: { tenant_id: org.tenantId, action: "authority_credential.photo_upload_changed", entity_id: id },
      orderBy: { created_at: "asc" },
    });
    assert.equal(trilhas.length, 2, "duas trilhas: false→true e true→false");

    const primeira = trilhas[0]!.metadata as Record<string, unknown>;
    const segunda = trilhas[1]!.metadata as Record<string, unknown>;
    assert.deepEqual(contribChaves(primeira), ["newValue", "oldValue"], "SÓ {oldValue,newValue} + envelope");
    assert.equal(primeira.oldValue, false);
    assert.equal(primeira.newValue, true);
    assert.deepEqual(contribChaves(segunda), ["newValue", "oldValue"]);
    assert.equal(segunda.oldValue, true);
    assert.equal(segunda.newValue, false);
    assert.doesNotMatch(JSON.stringify([primeira, segunda]), /username|authority_name|password|token|secret|hash/i);
  });
}
