// B-LEG-M08-06 · T-D11 (NG-1 da junta do PR #828), reordenado no B-LEG-M08-06b (EMENDA-EIXOS-R2).
// Desde a decisão do dono (decisoes-dono.md:1197) o documento de saída não tem pessoa: nenhum dado pessoal
// é lido e a trilha de acesso NÃO é tocada. Com o INSERT em party_data_access_logs REVOGADO, o GET e o
// POST seguem 200/201 sem trilha; com o INSERT em process_document_prints REVOGADO, o POST responde um
// erro específico e nenhuma linha fica gravada; devolvido o GRANT, a mesma rota volta a gravar. O app roda
// sobre papel NOSUPERUSER NOBYPASSRLS:
// o DATABASE_URL do processo é trocado para a URL do papel ANTES de importar o app, então o singleton
// Prisma que as rotas de documento usam nasce restrito. A semeadura e a limpeza usam a conexão
// privilegiada (superusuário), como nos moldes -db da casa.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

const adminUrl = process.env.DATABASE_URL;

if (!adminUrl) {
  test("B-LEG-M08-06 T-D11: atomicidade do registro de impressão", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [{ createPrismaClient }, { withRoleCatalogLock, buildConnectionStringForRole }, { TODOS_OS_MODULOS }, { ensurePermission }] =
    await Promise.all([
      import("../src/database/pg-connection.js"),
      import("./helpers/auth-identity-fixture.js"),
      import("./helpers/san3-18-modulos.js"),
      import("./helpers/db-permissions.js"),
    ]);

  test("T-D11-reg — trilha negada devolve erro sem impressão", async () => {
    const admin = createPrismaClient(adminUrl);
    const sufixo = randomUUID().slice(0, 8);
    const roleName = `dfix828qt41295_${sufixo}`;
    const rolePassword = `dfix-${sufixo}`;
    let tenantId = "";
    let appPrisma: { $disconnect: () => Promise<void> } | null = null;
    let server: { close: (cb: () => void) => void } | null = null;
    try {
      const tenant = await admin.tenant.create({
        data: { name: `M08-06 T-D11 ${sufixo}`, slug: `m0806-td11-${sufixo}`, modules: [...TODOS_OS_MODULOS] },
      });
      tenantId = tenant.id;
      const profile = await admin.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: `Perfil ${sufixo}`, scope: "PUBLIC_AGREEMENT" },
      });
      const processoRows = (await admin.$queryRawUnsafe(
        `INSERT INTO impound_processes
           (tenant_id, profile_id, origin_authority, vehicle_plate, status, entered_at,
            regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
            regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements)
         VALUES ($1::uuid, $2::uuid, 'Autoridade Sintética', 'SYN0A01', 'ACTIVE_CUSTODY', now(),
                 'PUBLIC_AGREEMENT', 10, 30, 60, 15, 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb)
         RETURNING id`,
        tenantId,
        profile.id,
      )) as Array<{ id: string }>;
      // O impresso lê o pátio do processo (ERRATA-R2 2); sem pátio a rota responde 404.
      const branchId = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial sintética", code: `TD11-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" }, select: { id: true } })).id;
      const yardRows = (await admin.$queryRawUnsafe(
        `INSERT INTO yards (tenant_id, branch_id, name, address, street, address_number, address_neighborhood, address_city, address_state)
         VALUES ($1::uuid, $2::uuid, 'Pátio Sintético T-D11', 'Endereço Sintético', 'Rua Sintética', '1', 'Bairro Sintético', 'Cidade Sintética', 'SP')
         RETURNING id`,
        tenantId,
        branchId,
      )) as Array<{ id: string }>;
      await admin.$executeRawUnsafe(
        `UPDATE impound_processes SET yard_id = $2::uuid WHERE tenant_id = $1::uuid AND id = $3::uuid`,
        tenantId,
        yardRows[0]!.id,
        processoRows[0]!.id,
      );
      const processId = processoRows[0]!.id;
      const partyRows = (await admin.$queryRawUnsafe(
        `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence)
         VALUES ($1::uuid, 'PERSON', 'Condutor Sintético T-D11', 'CPF', '11144477735', 'CONFIRMED') RETURNING id`,
        tenantId,
      )) as Array<{ id: string }>;
      const partyId = partyRows[0]!.id;
      await admin.$queryRawUnsafe(
        `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'DRIVER', $4::jsonb, 'legacy')`,
        tenantId,
        processId,
        partyId,
        JSON.stringify({ displayName: "Condutor Sintético T-D11", documentType: "CPF", documentKey: "11144477735", contacts: [] }),
      );
      const email = `td11-${sufixo}@example.invalid`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Operação Sintética", email } });
      const papel = await admin.role.create({
        data: { tenant_id: tenantId, key: "tenant_admin", name: `Operação ${sufixo}`, scope: "tenant" },
      });
      for (const key of ["release:process", "impound:read", "parties:read", "parties:read_personal"]) {
        const permission = await ensurePermission(admin as any, key);
        await admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permission.id } });
      }
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: papel.id } });
      // 1) Grant de escopo: o portão do serviço lê user_access_scopes (falha fechada sem concessão).
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)",
        tenantId,
        user.id,
      );

      // Papel da aplicação com DML concedido. Toda escrita de catálogo passa pelo lock de catálogo do
      // arnês da casa (tests/helpers/auth-identity-fixture.ts).
      await withRoleCatalogLock(admin as any, async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE ROLE "${roleName}" LOGIN PASSWORD '${rolePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`,
        );
        await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
        await tx.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`);
        await tx.$executeRawUnsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"`);
      });
      const privileges = async () =>
        ((await admin.$queryRawUnsafe(
          `SELECT has_table_privilege($1, 'party_data_access_logs', 'INSERT') AS insert_trilha,
                  has_table_privilege($1, 'process_document_prints', 'INSERT') AS insert_impressao`,
          roleName,
        )) as Array<{ insert_trilha: boolean; insert_impressao: boolean }>)[0]!;

      // O app nasce DEPOIS da troca: o singleton Prisma das rotas de documento usa o papel restrito.
      process.env.DATABASE_URL = buildConnectionStringForRole(adminUrl, roleName, rolePassword);
      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, { prisma: appClient }, pg] =
        await Promise.all([
          import("../src/app.js"),
          import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
          import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
          import("../src/modules/core-saas/repositories/index.js"),
          import("../src/modules/auth/index.js"),
          import("../src/database/prisma.js"),
          import("pg"),
        ]);
      appPrisma = appClient as any;
      const roleUrl = process.env.DATABASE_URL;
      const postureClient = new pg.Client({ connectionString: roleUrl });
      await postureClient.connect();
      try {
        const posture = (
          await postureClient.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)
        ).rows[0];
        assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel medido é NOSUPERUSER NOBYPASSRLS");
      } finally {
        await postureClient.end();
      }

      const service = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          admin as any,
          new repositories.TenantRepository(admin as any),
          new repositories.UserRepository(admin as any),
          new repositories.RoleRepository(admin as any),
          new repositories.UserRoleRepository(admin as any),
          new repositories.AuditLogRepository(admin as any),
        ),
      );
      const appServer = createApp(service as any).listen(0, "127.0.0.1");
      server = appServer;
      await new Promise<void>((resolve) => appServer.once("listening", resolve));
      const baseUrl = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: [papel.key] });
      const authHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const rota = `${baseUrl}/api/v1/impound-processes/${processId}/exit-documents/transport-authorization/prints`;
      const countPrints = async (): Promise<number> => {
        const rows = (await admin.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM process_document_prints WHERE tenant_id = $1::uuid`,
          tenantId,
        )) as Array<{ n: number }>;
        return rows[0]!.n;
      };
      const countLogs = async (): Promise<number> => {
        const rows = (await admin.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id = $1::uuid`,
          tenantId,
        )) as Array<{ n: number }>;
        return rows[0]!.n;
      };

      assert.equal(await countPrints(), 0);
      assert.equal(await countLogs(), 0);
      const documento = `${baseUrl}/api/v1/impound-processes/${processId}/exit-documents/driver-term`;

      // 3) GET 200 sem pessoa e sem trilha (o papel DRIVER existe no banco e não é lido).
      const lido = await fetch(documento, { headers: authHeaders });
      const lidoBody = (await lido.json()) as any;
      assert.equal(lido.status, 200, JSON.stringify(lidoBody));
      assert.equal(lidoBody.data.party, null);
      assert.equal(lidoBody.data.personalData, false);
      assert.equal(await countLogs(), 0, "o GET não gravou trilha");

      // 4) REVOKE INSERT na trilha.
      await withRoleCatalogLock(admin as any, async (tx) => {
        await tx.$executeRawUnsafe(`REVOKE INSERT ON party_data_access_logs FROM "${roleName}"`);
      });
      assert.deepEqual({ ...(await privileges()) }, { insert_trilha: false, insert_impressao: true });

      // 5) POST 201 com a trilha negada: o documento sem pessoa não depende da trilha.
      const semTrilha = await fetch(rota, { method: "POST", headers: authHeaders, body: "{}" });
      const semTrilhaBody = (await semTrilha.json()) as any;
      assert.equal(semTrilha.status, 201, JSON.stringify(semTrilhaBody));
      assert.equal(semTrilhaBody.data.withPersonalData, false);
      assert.equal(semTrilhaBody.data.partyId, null);
      assert.equal(await countPrints(), 1, "o 201 gravou exatamente uma impressão");
      assert.equal(await countLogs(), 0, "nenhuma trilha");

      // 6) REVOKE INSERT na impressão.
      await withRoleCatalogLock(admin as any, async (tx) => {
        await tx.$executeRawUnsafe(`REVOKE INSERT ON process_document_prints FROM "${roleName}"`);
      });
      assert.deepEqual({ ...(await privileges()) }, { insert_trilha: false, insert_impressao: false });

      // 7) POST com o INSERT negado: erro específico, contagens inalteradas. O 42501 do driver é erro
      // "opaco" para o tratador comum de rota (src/modules/core-saas/routes/http.ts), que responde o 400
      // fixo, sem a mensagem do banco — medido nesta suíte.
      const negado = await fetch(rota, { method: "POST", headers: authHeaders, body: "{}" });
      const negadoBody = (await negado.json()) as any;
      assert.equal(negado.status, 400, `o INSERT negado derruba o POST (veio ${negado.status}: ${JSON.stringify(negadoBody)})`);
      assert.deepEqual(negadoBody, { error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Invalid request." } });
      assert.equal(await countPrints(), 1, "resposta de erro não deixou linha de impressão gravada");
      assert.equal(await countLogs(), 0, "nem trilha");

      // 8) GRANT de volta e 9) a MESMA rota grava de novo.
      await withRoleCatalogLock(admin as any, async (tx) => {
        await tx.$executeRawUnsafe(`GRANT INSERT ON process_document_prints TO "${roleName}"`);
      });
      const emitido = await fetch(rota, { method: "POST", headers: authHeaders, body: "{}" });
      const emitidoBody = (await emitido.json()) as any;
      assert.equal(emitido.status, 201, JSON.stringify(emitidoBody));
      assert.equal(emitidoBody.data.withPersonalData, false);
      assert.equal(await countPrints(), 2, "o 201 gravou exatamente mais uma impressão");
      assert.equal(await countLogs(), 0, "e nenhuma trilha");
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      if (appPrisma) await appPrisma.$disconnect();
      if (tenantId) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM process_document_prints WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM party_data_access_logs WHERE tenant_id = $1::uuid", tenantId);
          // impound_process_documents (atos versionados, só-inserção) referenciam o processo: saem antes dele.
          await tx.$executeRawUnsafe("DELETE FROM impound_process_documents WHERE tenant_id = $1::uuid", tenantId);
        });
        await admin.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = $1::uuid", tenantId);
        await admin.$executeRawUnsafe("DELETE FROM cloud_usage_events WHERE tenant_id = $1::uuid", tenantId);
        await admin.processPartyRole.deleteMany({ where: { tenant_id: tenantId } });
        await admin.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await admin.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid", tenantId);
        await admin.$executeRawUnsafe("DELETE FROM yards WHERE tenant_id = $1::uuid", tenantId);
        await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
        await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await admin.party.deleteMany({ where: { tenant_id: tenantId } });
        await admin.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
        await admin.rolePermission.deleteMany({ where: { role_id: { in: (await admin.role.findMany({ where: { tenant_id: tenantId }, select: { id: true } })).map((row) => row.id) } } });
        await admin.role.deleteMany({ where: { tenant_id: tenantId } });
        await admin.user.deleteMany({ where: { tenant_id: tenantId } });
        await admin.tenant.deleteMany({ where: { id: tenantId } });
      }
      await withRoleCatalogLock(admin as any, async (tx) => {
        await tx.$executeRawUnsafe(`DROP OWNED BY "${roleName}"`);
        await tx.$executeRawUnsafe(`DROP ROLE "${roleName}"`);
      });
      await admin.$disconnect();
      process.env.DATABASE_URL = adminUrl;
    }
  });
}
