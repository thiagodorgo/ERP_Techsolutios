import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
// B-LEG-M06-02 · fatia L7 · T-P09 — CA-P09: e-mail do leiloeiro gravado pela ROTA e restrito.
// Prova: grava com a trava da rota (impound:update), valida e normaliza o endereço,
// o DTO devolve o e-mail SÓ para quem edita, quem só lê não vê o campo, outra organização
// recebe 404 indistinguível, e a auditoria registra a mudança SEM o endereço.
// Vermelho-controle: na base (sem a L7) o campo é ignorado — o PATCH não grava e o DTO não devolve.
// Cadastro de leiloeiro é da ORGANIZAÇÃO, não de pátio (plano, l.837): os dois pátios da
// organização alcançam o mesmo cadastro; o isolamento medido é entre organizações (404).
// A parte "o envio passa a aceitar" do T-P09 depende da fatia P7 (envio), que NÃO está na
// base desta branch; será coberta quando P7 mergear (declarado no corpo do PR).
// Sessão real por JWT (nunca cabeçalho x-role) e papel efêmero SEM bypass de RLS.
import "dotenv/config";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { PrismaClient } from "@prisma/client";
import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
} from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("leiloeiro: e-mail gravado e restrito", {
    skip: "Defina DATABASE_URL para o PostgreSQL descartável do bloco.",
  });
} else {
  test("leiloeiro: e-mail gravado e restrito", { timeout: 900_000 }, async () => {
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const [{ PrismaClient: Client }, { createPgAdapter }] = await Promise.all([
      import("@prisma/client"),
      import("../src/database/pg-connection.js"),
    ]);
    const admin = new Client({
      adapter: createPgAdapter(connectionString),
    }) as unknown as PrismaClient;
    const role = await createEphemeralRole(admin, connectionString);

    const EMAIL_ENVIADO = "  Leiloeiro.Exemplo@CORREIO.invalid ";
    const EMAIL_NORMALIZADO = "leiloeiro.exemplo@correio.invalid";

    let server: Server | undefined;
    const tenantIds: string[] = [];

    try {
      const postura = (await role.client.$queryRawUnsafe(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(
        postura,
        [{ rolsuper: false, rolbypassrls: false }],
        "o app roda SEM superusuário e SEM bypass de RLS",
      );

      // O cliente global da aplicação (`src/database/prisma.ts`) passa a ser o do papel,
      // antes de qualquer import dos módulos da aplicação.
      (globalThis as { prisma?: unknown }).prisma = role.client;

      const [
        { attachAuthenticatedActor },
        { createLetterCadastrosRouter },
        { LetterCadastrosService },
        { PrismaLetterCadastrosRepository },
        { signAccessToken },
      ] = await Promise.all([
        import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
        import("../src/modules/letter-cadastros/letter-cadastros.routes.js"),
        import("../src/modules/letter-cadastros/letter-cadastros.service.js"),
        import("../src/modules/letter-cadastros/letter-cadastros-prisma.repository.js"),
        import("../src/modules/auth/index.js"),
      ]);

      // ---- Cenário: duas organizações, dois pátios na organização A ------------------
      const stamp = Date.now();
      const orgA = await admin.tenant.create({
        data: { name: `Org Leilao A ${stamp}`, slug: `org-leilao-a-${stamp}` },
      });
      const orgB = await admin.tenant.create({
        data: { name: `Org Leilao B ${stamp}`, slug: `org-leilao-b-${stamp}` },
      });
      tenantIds.push(orgA.id, orgB.id);

      const patioA1 = await admin.branch.create({
        data: { tenant_id: orgA.id, name: `Patio A1 ${stamp}`, code: `PA1-${stamp}` },
      });
      const patioA2 = await admin.branch.create({
        data: { tenant_id: orgA.id, name: `Patio A2 ${stamp}`, code: `PA2-${stamp}` },
      });
      const patioB1 = await admin.branch.create({
        data: { tenant_id: orgB.id, name: `Patio B1 ${stamp}`, code: `PB1-${stamp}` },
      });

      const editorA = await admin.user.create({
        data: {
          tenant_id: orgA.id,
          name: `Editor A ${stamp}`,
          email: `editor.a.${stamp}@exemplo.invalid`,
          status: "active",
        },
      });
      const leitorA = await admin.user.create({
        data: {
          tenant_id: orgA.id,
          name: `Leitor A ${stamp}`,
          email: `leitor.a.${stamp}@exemplo.invalid`,
          status: "active",
        },
      });
      const editorB = await admin.user.create({
        data: {
          tenant_id: orgB.id,
          name: `Editor B ${stamp}`,
          email: `editor.b.${stamp}@exemplo.invalid`,
          status: "active",
        },
      });

      await admin.permission.createMany({
        data: [
          { key: "impound:read", description: "Ler registros de patio" },
          { key: "impound:update", description: "Atualizar registros de patio" },
        ],
        skipDuplicates: true,
      });
      const permRead = await admin.permission.findUniqueOrThrow({
        where: { key: "impound:read" },
      });
      const permUpdate = await admin.permission.findUniqueOrThrow({
        where: { key: "impound:update" },
      });

      const papelManagerA = await admin.role.create({
        data: { tenant_id: orgA.id, key: "manager", name: "Gestor", scope: "tenant" },
      });
      const papelViewerA = await admin.role.create({
        data: { tenant_id: orgA.id, key: "viewer", name: "Leitor", scope: "tenant" },
      });
      const papelManagerB = await admin.role.create({
        data: { tenant_id: orgB.id, key: "manager", name: "Gestor", scope: "tenant" },
      });
      await admin.rolePermission.createMany({
        data: [
          { role_id: papelManagerA.id, permission_id: permRead.id },
          { role_id: papelManagerA.id, permission_id: permUpdate.id },
          { role_id: papelViewerA.id, permission_id: permRead.id },
          { role_id: papelManagerB.id, permission_id: permRead.id },
          { role_id: papelManagerB.id, permission_id: permUpdate.id },
        ],
      });
      await admin.userRoleAssignment.createMany({
        data: [
          { tenant_id: orgA.id, user_id: editorA.id, role_id: papelManagerA.id },
          { tenant_id: orgA.id, user_id: leitorA.id, role_id: papelViewerA.id },
          { tenant_id: orgB.id, user_id: editorB.id, role_id: papelManagerB.id },
        ],
      });

      const leiloeiroA = await admin.officialAuctioneer.create({
        data: {
          tenant_id: orgA.id,
          branch_id: patioA1.id,
          name: `Leiloeiro A ${stamp}`,
          registration_number: `JUC-${stamp}-A`,
          status: "ACTIVE",
          created_by: editorA.id,
          updated_by: editorA.id,
        },
      });
      const leiloeiroA2 = await admin.officialAuctioneer.create({
        data: {
          tenant_id: orgA.id,
          branch_id: patioA2.id,
          name: `Leiloeiro A2 ${stamp}`,
          registration_number: `JUC-${stamp}-A2`,
          status: "ACTIVE",
          created_by: editorA.id,
          updated_by: editorA.id,
        },
      });
      const leiloeiroB = await admin.officialAuctioneer.create({
        data: {
          tenant_id: orgB.id,
          branch_id: patioB1.id,
          name: `Leiloeiro B ${stamp}`,
          registration_number: `JUC-${stamp}-B`,
          status: "ACTIVE",
          created_by: editorB.id,
          updated_by: editorB.id,
        },
      });

      // ---- App mínimo: sessão real (JWT) + rota de produção --------------------------
      const service = new LetterCadastrosService(
        new PrismaLetterCadastrosRepository(role.client), undefined, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]),
      );
      const app = express();
      app.use(express.json());
      app.use(attachAuthenticatedActor());
      app.use("/api/v1", createLetterCadastrosRouter(async () => service));
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => {
        server?.once("listening", () => resolve());
      });
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const tokenEditorA = await signAccessToken({
        user_id: editorA.id,
        tenant_id: orgA.id,
        email: `editor.a.${stamp}@exemplo.invalid`,
        roles: ["manager"],
      });
      const tokenLeitorA = await signAccessToken({
        user_id: leitorA.id,
        tenant_id: orgA.id,
        email: `leitor.a.${stamp}@exemplo.invalid`,
        roles: ["viewer"],
      });
      const tokenEditorB = await signAccessToken({
        user_id: editorB.id,
        tenant_id: orgB.id,
        email: `editor.b.${stamp}@exemplo.invalid`,
        roles: ["manager"],
      });

      const http = async (
        method: string,
        path: string,
        token: string,
        body?: unknown,
      ): Promise<{ status: number; body: Record<string, unknown> }> => {
        const response = await fetch(`${baseUrl}/api/v1${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
      const erroDe = (body: Record<string, unknown>): Record<string, unknown> =>
        (body.error ?? {}) as Record<string, unknown>;
      const dadosDe = (body: Record<string, unknown>): Record<string, unknown> =>
        (body.data ?? {}) as Record<string, unknown>;

      // ---- 1. Quem edita grava o e-mail pela rota, normalizado -----------------------
      const gravar = await http(
        "PATCH",
        `/letter-cadastros/auctioneers/${leiloeiroA.id}`,
        tokenEditorA,
        { email: EMAIL_ENVIADO },
      );
      assert.equal(
        gravar.status,
        200,
        `PATCH de quem edita grava o e-mail (resposta: ${JSON.stringify(gravar.body)})`,
      );
      assert.equal(
        dadosDe(gravar.body).email,
        EMAIL_NORMALIZADO,
        "o DTO devolve o e-mail normalizado (trim + minúsculas) para quem edita",
      );
      const noBanco = await admin.officialAuctioneer.findUniqueOrThrow({
        where: { id: leiloeiroA.id },
      });
      assert.equal(
        noBanco.email,
        EMAIL_NORMALIZADO,
        "o banco guarda o e-mail normalizado — na base (sem a L7) o campo seria ignorado",
      );

      // ---- 2. E-mail inválido: 422 e nada muda ---------------------------------------
      const invalido = await http(
        "PATCH",
        `/letter-cadastros/auctioneers/${leiloeiroA.id}`,
        tokenEditorA,
        { email: "sem-arroba" },
      );
      assert.equal(invalido.status, 422, "e-mail inválido é rejeitado com 422");
      assert.equal(erroDe(invalido.body).code, "LETTER_CADASTROS_INVALID");
      assert.equal(erroDe(invalido.body).reason, "invalid_input");
      const aposInvalido = await admin.officialAuctioneer.findUniqueOrThrow({
        where: { id: leiloeiroA.id },
      });
      assert.equal(
        aposInvalido.email,
        EMAIL_NORMALIZADO,
        "PATCH inválido não altera o e-mail guardado",
      );

      // ---- 3. Quem só lê não edita: 403 pela trava da rota ----------------------------
      const leitorTentaGravar = await http(
        "PATCH",
        `/letter-cadastros/auctioneers/${leiloeiroA.id}`,
        tokenLeitorA,
        { email: "leitor.tenta@exemplo.invalid" },
      );
      assert.equal(
        leitorTentaGravar.status,
        403,
        "quem só lê (impound:read) é bloqueado pela trava impound:update da rota",
      );
      const apos403 = await admin.officialAuctioneer.findUniqueOrThrow({
        where: { id: leiloeiroA.id },
      });
      assert.equal(
        apos403.email,
        EMAIL_NORMALIZADO,
        "PATCH bloqueado não altera o e-mail guardado",
      );

      // ---- 4. O e-mail some para quem só lê ------------------------------------------
      const listaLeitor = await http(
        "GET",
        "/letter-cadastros/auctioneers",
        tokenLeitorA,
      );
      assert.equal(listaLeitor.status, 200, "quem só lê lista os cadastros");
      const itensLeitor = (listaLeitor.body.data ?? []) as Array<Record<string, unknown>>;
      const itemLeitor = itensLeitor.find((item) => item.id === leiloeiroA.id);
      assert.ok(itemLeitor, "quem só lê enxerga o cadastro do leiloeiro");
      assert.ok(
        !("email" in itemLeitor),
        `o DTO NÃO devolve o campo e-mail para quem só lê (veio: ${JSON.stringify(itemLeitor)})`,
      );
      assert.equal(itemLeitor.name, `Leiloeiro A ${stamp}`, "os demais campos seguem visíveis");

      const listaEditor = await http(
        "GET",
        "/letter-cadastros/auctioneers",
        tokenEditorA,
      );
      assert.equal(listaEditor.status, 200, "quem edita lista os cadastros");
      const itensEditor = (listaEditor.body.data ?? []) as Array<Record<string, unknown>>;
      const itemEditor = itensEditor.find((item) => item.id === leiloeiroA.id);
      assert.ok(itemEditor, "quem edita enxerga o cadastro do leiloeiro");
      assert.equal(
        itemEditor.email,
        EMAIL_NORMALIZADO,
        "o DTO devolve o e-mail para quem edita",
      );

      // ---- 5. Outra organização não alcança: 404 indistinguível -----------------------
      const outraOrg = await http(
        "PATCH",
        `/letter-cadastros/auctioneers/${leiloeiroA.id}`,
        tokenEditorB,
        { email: "invasor@exemplo.invalid" },
      );
      assert.equal(
        outraOrg.status,
        404,
        "editor de outra organização recebe 404 no cadastro da organização A",
      );
      assert.equal(erroDe(outraOrg.body).code, "LETTER_CADASTROS_NOT_FOUND");
      const apos404 = await admin.officialAuctioneer.findUniqueOrThrow({
        where: { id: leiloeiroA.id },
      });
      assert.equal(
        apos404.email,
        EMAIL_NORMALIZADO,
        "a tentativa de outra organização não altera o e-mail guardado",
      );

      // Controle positivo: o MESMO ator de outra organização edita o próprio cadastro
      // (o 404 acima vem do isolamento, não de um ator quebrado).
      const orgPropria = await http(
        "PATCH",
        `/letter-cadastros/auctioneers/${leiloeiroB.id}`,
        tokenEditorB,
        { email: "leiloeiro.b@exemplo.invalid" },
      );
      assert.equal(
        orgPropria.status,
        200,
        `editor da organização B edita o próprio cadastro (resposta: ${JSON.stringify(orgPropria.body)})`,
      );

      // ---- 6. Cadastro da ORGANIZAÇÃO, não de pátio (plano, l.837) -------------------
      // O editor da organização A alcança o cadastro do segundo pátio pela mesma rota.
      const segundoPatio = await http(
        "PATCH",
        `/letter-cadastros/auctioneers/${leiloeiroA2.id}`,
        tokenEditorA,
        { email: "leiloeiro.a2@exemplo.invalid" },
      );
      assert.equal(
        segundoPatio.status,
        200,
        "o cadastro é da organização: o editor alcança o leiloeiro do segundo pátio",
      );

      // ---- 7. Auditoria registra a mudança SEM o endereço -----------------------------
      const auditorias = await admin.auditLog.findMany({
        where: {
          tenant_id: orgA.id,
          entity: "official_auctioneer",
          entity_id: leiloeiroA.id,
          action: "official_auctioneer.updated",
        },
      });
      assert.ok(
        auditorias.length >= 1,
        "a atualização do leiloeiro gera registro de auditoria",
      );
      const marcouMudanca = auditorias.some(
        (row) => (row.metadata as Record<string, unknown>).email_changed === true,
      );
      assert.ok(
        marcouMudanca,
        "a auditoria registra que o e-mail mudou (email_changed=true)",
      );
      for (const row of auditorias) {
        const bruto = JSON.stringify(row.metadata);
        assert.ok(
          !bruto.includes(EMAIL_NORMALIZADO) && !bruto.toLowerCase().includes("correio.invalid"),
          `a auditoria NÃO contém o endereço de e-mail (metadata: ${bruto})`,
        );
      }
    } finally {
      if (server) {
        await closeServer(server).catch(() => undefined);
      }
      if (tenantIds.length > 0) {
        await admin.officialAuctioneer
          .deleteMany({ where: { tenant_id: { in: tenantIds } } })
          .catch(() => undefined);
        await admin.branch
          .deleteMany({ where: { tenant_id: { in: tenantIds } } })
          .catch(() => undefined);
        await cleanupIdentityFixture(admin, tenantIds).catch(() => undefined);
      }
      await role.drop().catch(() => undefined);
      await admin.$disconnect().catch(() => undefined);
    }
  });
}
