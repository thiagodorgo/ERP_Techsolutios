// B-J4-FINANCEIRO-DIA — prova de ISOLAMENTO entre organizações e GUARDA do estorno (verificação cruzada,
// iso979-claude-0700). Complementa o T-01 (`b-j4-financeiro-dia-db.test.ts`), que só faz a perna cross-org
// do estorno. Aqui, com o papel efêmero NOSUPERUSER NOBYPASSRLS (nunca papel global, nunca papel do seed):
//
//   (1) o ator da organização A tenta, sobre dado da organização B: estornar lançamento, excluir lançamento,
//       editar título e excluir título. Cada tentativa dá 404 IGUAL ao de um id inexistente (não vaza
//       existência); saldo, linhas e títulos de B ficam byte-idênticos (md5 da linha inteira, por SQL) e nenhum
//       contra-lançamento nasce em lugar nenhum;
//   (2) segunda camada, pelo REPOSITÓRIO com a conexão administrativa (que contorna o RLS): o filtro
//       `tenant_id` do repositório de lançamentos e do de títulos é a única coisa que impede A de ler/alterar
//       B. Sem esta camada, retirar o filtro passaria verde, porque o RLS FORCE isola sozinho na camada HTTP;
//   (3) controle positivo: o administrador da própria B faz as mesmas quatro operações (201/200), provando que
//       os 404 de (1) vieram do isolamento e não de dado inválido;
//   (4) guarda do estorno pelo resolvedor persistente (decisoes-dono "Só Admin da org mantém" e
//       D-DONO-2012-ESTORNO-PAPEL-MISTO, resposta (b), 20/12): papel `super_admin` e `platform_admin`
//       ENVENENADOS (ainda com a linha de `financial_entries:reverse`, sem o corte da migração) e o
//       `super_admin` SÓ com a concessão individual `allow` (sem papel da organização: fora da pergunta (b),
//       fica fechado até o dono responder) recebem 403 e nada muda; o papel misto `super_admin`+`tenant_admin`,
//       `tenant_admin` e `finance` estornam (201), com exatamente um contra-lançamento no banco.
//       O born-block aplicado no efetivo final do resolvedor persistente é o que segura os 403: retirá-lo
//       deixa este teste vermelho; voltar à regra antiga (misto/allow bloqueados) também.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL?.trim();
const TITULO = "[J4-ISO] isolamento A×B e guarda do estorno sob papel NOSUPERUSER NOBYPASSRLS";

if (!connectionString) {
  test(TITULO, { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  test(TITULO, async (t) => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const roleIds = {
      adminA: randomUUID(),
      superA: randomUUID(),
      platformA: randomUUID(),
      financeA: randomUUID(),
      adminB: randomUUID(),
    };
    const ids = {
      accountA: randomUUID(),
      accountB: randomUUID(),
      entryB1: randomUUID(),
      entryB2: randomUUID(),
      titleB: randomUUID(),
    };
    let server: Server | undefined;

    try {
      // ---------------------------------------------------------------- terreno
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "camada HTTP roda sob papel sem bypass");
      const adminPosture = await admin.$queryRawUnsafe<Array<{ bypass: boolean }>>(
        "SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      assert.equal(adminPosture[0]?.bypass, true, "camada 2 precisa de conexão que contorna o RLS, senão é vácua");
      const force = await admin.$queryRawUnsafe<Array<{ relname: string; relforcerowsecurity: boolean }>>(
        "SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('financial_entries','financial_titles') ORDER BY relname",
      );
      assert.deepEqual(force.map((row) => [row.relname, row.relforcerowsecurity]), [
        ["financial_entries", true],
        ["financial_titles", true],
      ]);

      const perm = async (key: string) => (await ensurePermission(admin, key)).id;
      const reverse = await perm("financial_entries:reverse");
      const entryUpdate = await perm("financial_entries:update");
      const titleUpdate = await perm("financial_titles:update");
      const titleDelete = await perm("financial_titles:delete");

      for (const [tid, label] of [[tenantA, "a"], [tenantB, "b"]] as const) {
        await admin.$executeRawUnsafe(
          "INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)",
          tid,
          `j4iso-${label}-${tid.slice(0, 8)}`,
        );
      }

      // Papéis DA ORGANIZAÇÃO (tenant_id fixo), com chave válida do catálogo, criados por id — nunca papel global.
      const orgRoles: Array<[string, string, string, string[]]> = [
        [roleIds.adminA, tenantA, "tenant_admin", [reverse, entryUpdate, titleUpdate, titleDelete]],
        // ENVENENADOS: ainda carregam a linha de reverse (estado anterior ao corte da migração).
        [roleIds.superA, tenantA, "super_admin", [reverse, entryUpdate]],
        [roleIds.platformA, tenantA, "platform_admin", [reverse, entryUpdate]],
        [roleIds.financeA, tenantA, "finance", [reverse, entryUpdate]],
        [roleIds.adminB, tenantB, "tenant_admin", [reverse, entryUpdate, titleUpdate, titleDelete]],
      ];
      for (const [id, tid, key, perms] of orgRoles) {
        await admin.$executeRawUnsafe(
          "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $4, 'tenant')",
          id,
          tid,
          key,
          `${key} (j4iso)`,
        );
        for (const permissionId of perms) {
          await admin.$executeRawUnsafe(
            "INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)",
            id,
            permissionId,
          );
        }
      }

      const makeUser = async (tid: string, label: string, roles: string[]): Promise<string> => {
        const userId = randomUUID();
        await admin.$executeRawUnsafe(
          "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')",
          userId,
          tid,
          label,
          `${label}-${userId}@example.invalid`,
        );
        for (const roleId of roles) {
          await admin.$executeRawUnsafe(
            "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
            tid,
            userId,
            roleId,
          );
        }
        await concederOrganizacao(admin, tid, userId); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
        return userId;
      };
      const users = {
        adminA: await makeUser(tenantA, "admin-a", [roleIds.adminA]),
        superA: await makeUser(tenantA, "super-a", [roleIds.superA]),
        platformA: await makeUser(tenantA, "platform-a", [roleIds.platformA]),
        financeA: await makeUser(tenantA, "finance-a", [roleIds.financeA]),
        mixedA: await makeUser(tenantA, "mixed-a", [roleIds.superA, roleIds.adminA]),
        superGrantA: await makeUser(tenantA, "super-grant-a", [roleIds.superA]),
        adminB: await makeUser(tenantB, "admin-b", [roleIds.adminB]),
      };
      // super_admin com concessão individual `allow` do estorno: o born-block vale sobre o efetivo FINAL.
      await admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'j4iso: allow individual do estorno', $4::uuid, $4::uuid)`,
        tenantA,
        users.superGrantA,
        reverse,
        users.adminA,
      );

      // Dado de B: conta, dois lançamentos avulsos (estornáveis/excluíveis) e um título aberto sem pagamento.
      for (const [accountId, tid] of [[ids.accountA, tenantA], [ids.accountB, tenantB]] as const) {
        await admin.$executeRawUnsafe(
          "INSERT INTO financial_accounts (id, tenant_id, name, kind, currency) VALUES ($1::uuid, $2::uuid, 'Caixa j4iso', 'cash', 'BRL')",
          accountId,
          tid,
        );
      }
      const insertEntry = async (id: string, tid: string, accountId: string, amount: string) =>
        admin.$executeRawUnsafe(
          `INSERT INTO financial_entries (id, tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia, description, reconciled)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'in', $4::numeric, 'BRL', 'cash', now(), to_char(now(), 'YYYY-MM'), 'j4iso', false)`,
          id,
          tid,
          accountId,
          amount,
        );
      await insertEntry(ids.entryB1, tenantB, ids.accountB, "1500.00");
      await insertEntry(ids.entryB2, tenantB, ids.accountB, "250.00");
      await admin.$executeRawUnsafe(
        `INSERT INTO financial_titles (id, tenant_id, direction, party_type, party_name, description, category, amount, currency, issue_date, due_date, paid_amount, status, competencia)
         VALUES ($1::uuid, $2::uuid, 'receivable', 'customer', 'Cliente B', 'Titulo B', 'j4iso', 900.00, 'BRL', now(), now() + interval '10 days', 0, 'open', to_char(now(), 'YYYY-MM'))`,
        ids.titleB,
        tenantB,
      );

      // Retrato de B por SQL: md5 da LINHA INTEIRA (inclui updated_at/deleted_at) e o saldo da conta.
      const snapshotB = async () => {
        const rows = await admin.$queryRawUnsafe<Array<{ e: string; ti: string; ac: string; saldo: string; n_e: bigint; n_t: bigint }>>(
          `SELECT
             (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) FROM financial_entries x WHERE x.tenant_id = $1::uuid) AS e,
             (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) FROM financial_titles x WHERE x.tenant_id = $1::uuid) AS ti,
             (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) FROM financial_accounts x WHERE x.tenant_id = $1::uuid) AS ac,
             (SELECT coalesce(sum(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::text
                FROM financial_entries WHERE tenant_id = $1::uuid AND account_id = $2::uuid AND deleted_at IS NULL) AS saldo,
             (SELECT count(*) FROM financial_entries WHERE tenant_id = $1::uuid) AS n_e,
             (SELECT count(*) FROM financial_titles WHERE tenant_id = $1::uuid) AS n_t`,
          tenantB,
          ids.accountB,
        );
        const row = rows[0]!;
        return { e: row.e, ti: row.ti, ac: row.ac, saldo: row.saldo, n_e: Number(row.n_e), n_t: Number(row.n_t) };
      };
      // Contra-lançamento em QUALQUER organização (conexão que contorna o RLS) que aponte para dado de B.
      const contraEmQualquerLugar = async () =>
        Number(
          (await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
            "SELECT count(*) AS n FROM financial_entries WHERE reversal_of IN ($1::uuid, $2::uuid)",
            ids.entryB1,
            ids.entryB2,
          ))[0]?.n,
        );
      const countA = async () =>
        Number(
          (await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
            "SELECT (SELECT count(*) FROM financial_entries WHERE tenant_id = $1::uuid) + (SELECT count(*) FROM financial_titles WHERE tenant_id = $1::uuid) AS n",
            tenantA,
          ))[0]?.n,
        );

      const before = await snapshotB();
      assert.deepEqual([before.n_e, before.n_t, before.saldo], [2, 1, "1750.00"]);

      // ---------------------------------------------------------------- app real (resolvedor de produção)
      const [{ default: express }, { createFinancialEntryRouter }, { createFinancialTitleRouter }] = await Promise.all([
        import("express"),
        import("../src/modules/financial-entries/financial-entry.routes.js"),
        import("../src/modules/financial-titles/financial-title.routes.js"),
      ]);
      let currentUser = users.adminA;
      let currentTenant = tenantA;
      const app = express();
      app.use(express.json());
      app.use((request, _response, next) => {
        request.actor = {
          tenantId: currentTenant,
          userId: currentUser,
          email: `j4iso-${currentUser}@example.invalid`,
          authType: "jwt",
          // O JWT pode dizer o que quiser: no modo prisma o contexto vem do banco, não do token.
          roles: ["tenant_admin", "super_admin"],
          permissions: ["financial_entries:reverse"],
        } as typeof request.actor;
        next();
      });
      app.use("/api/v1", createFinancialEntryRouter());
      app.use("/api/v1", createFinancialTitleRouter());
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const call = async (
        as: { userId: string; tenantId: string },
        method: string,
        path: string,
        body?: unknown,
      ): Promise<{ status: number; json: any }> => {
        currentUser = as.userId;
        currentTenant = as.tenantId;
        const response = await fetch(`${base}${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, json: (await response.json().catch(() => undefined)) as any };
      };
      const asA = { userId: users.adminA, tenantId: tenantA };
      const asB = { userId: users.adminB, tenantId: tenantB };

      // ---------------------------------------------------------------- (1) A sobre B, camada HTTP
      await t.test("(1) A tenta estornar/excluir lançamento e editar/excluir título de B: 404 igual ao inexistente; B intacto", async () => {
        const ghost = randomUUID();
        const attempts: Array<[string, string, string, string, unknown]> = [
          ["estornar lançamento", "POST", `/financial-entries/${ids.entryB1}/reverse`, `/financial-entries/${ghost}/reverse`, {}],
          ["excluir lançamento", "DELETE", `/financial-entries/${ids.entryB2}`, `/financial-entries/${ghost}`, undefined],
          ["editar título", "PATCH", `/financial-titles/${ids.titleB}`, `/financial-titles/${ghost}`, { description: "invasao j4iso" }],
          ["excluir título", "DELETE", `/financial-titles/${ids.titleB}`, `/financial-titles/${ghost}`, undefined],
        ];
        for (const [label, method, path, ghostPath, body] of attempts) {
          const real = await call(asA, method, path, body);
          const none = await call(asA, method, ghostPath, body);
          assert.equal(real.status, 404, `${label}: A sobre B -> ${real.status} ${JSON.stringify(real.json)}`);
          assert.equal(none.status, 404, `${label}: id inexistente -> ${none.status} ${JSON.stringify(none.json)}`);
          // Sem vazar existência: corpo idêntico ao de um id que não existe em lugar nenhum.
          assert.equal(JSON.stringify(real.json), JSON.stringify(none.json), `${label}: 404 distinguível do inexistente`);
          assert.deepEqual(await snapshotB(), before, `${label}: B mudou`);
        }
        assert.equal(await contraEmQualquerLugar(), 0, "nenhum contra-lançamento nasceu em lugar nenhum");
        assert.equal(await countA(), 0, "nada foi gravado na organização A");
      });

      // ---------------------------------------------------------------- (2) camada do repositório, conexão com bypass
      await t.test("(2) repositórios Prisma sob conexão que contorna o RLS: o filtro tenant_id impede A de ler/alterar B", async () => {
        const [{ PrismaFinancialEntryRepository }, { PrismaFinancialTitleRepository }] = await Promise.all([
          import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
          import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
        ]);
        const entries = new PrismaFinancialEntryRepository(admin);
        const titles = new PrismaFinancialTitleRepository(admin);
        // Controle: o mesmo repositório, com a organização certa, enxerga o dado (a camada não é vácua).
        assert.ok(await entries.findById(tenantB, ids.entryB1), "controle: B lê o próprio lançamento");
        assert.ok(await titles.findById(tenantB, ids.titleB), "controle: B lê o próprio título");

        assert.equal(await entries.findById(tenantA, ids.entryB1), undefined, "VAZAMENTO: findById(A, lançamento de B)");
        assert.equal(await entries.findByIdForUpdate(tenantA, ids.entryB1), undefined, "VAZAMENTO: findByIdForUpdate(A, lançamento de B)");
        assert.equal(
          await entries.update({ tenantId: tenantA, financialEntryId: ids.entryB1, description: "invasao j4iso" }),
          undefined,
          "VAZAMENTO: update(A) alterou lançamento de B",
        );
        assert.equal(await entries.softDelete(tenantA, ids.entryB2, users.adminA), undefined, "VAZAMENTO: softDelete(A) excluiu lançamento de B");
        assert.equal(await titles.findById(tenantA, ids.titleB), undefined, "VAZAMENTO: findById(A, título de B)");
        assert.equal(await titles.findByIdForUpdate(tenantA, ids.titleB), undefined, "VAZAMENTO: findByIdForUpdate(A, título de B)");
        assert.deepEqual(
          await titles.update({ tenantId: tenantA, financialTitleId: ids.titleB, description: "invasao j4iso" }),
          { outcome: "not_found" },
          "VAZAMENTO: update(A) alterou título de B",
        );
        assert.deepEqual(await titles.softDelete(tenantA, ids.titleB, users.adminA), { outcome: "not_found" }, "VAZAMENTO: softDelete(A) excluiu título de B");
        assert.deepEqual(await snapshotB(), before, "B mudou pela camada do repositório");
        assert.equal(await contraEmQualquerLugar(), 0);
      });

      // ---------------------------------------------------------------- (3) controle positivo em B
      await t.test("(3) controle positivo: o administrador de B faz as quatro operações no próprio dado", async () => {
        const rev = await call(asB, "POST", `/financial-entries/${ids.entryB1}/reverse`, {});
        assert.equal(rev.status, 201, `B estorna o próprio -> ${JSON.stringify(rev.json)}`);
        assert.equal(await contraEmQualquerLugar(), 1);
        const del = await call(asB, "DELETE", `/financial-entries/${ids.entryB2}`);
        assert.equal(del.status, 200, `B exclui o próprio lançamento -> ${JSON.stringify(del.json)}`);
        const patch = await call(asB, "PATCH", `/financial-titles/${ids.titleB}`, { description: "editado por B" });
        assert.equal(patch.status, 200, `B edita o próprio título -> ${JSON.stringify(patch.json)}`);
        const delTitle = await call(asB, "DELETE", `/financial-titles/${ids.titleB}`);
        assert.equal(delTitle.status, 200, `B exclui o próprio título -> ${JSON.stringify(delTitle.json)}`);
        const after = await snapshotB();
        assert.notEqual(after.e, before.e);
        assert.notEqual(after.ti, before.ti);
        assert.equal(await countA(), 0, "o controle de B não gravou nada em A");
      });

      // ---------------------------------------------------------------- (4) guarda do estorno
      await t.test("(4) estorno: super_admin e platform_admin sozinhos (mesmo com allow individual) -> 403, nada muda; misto, tenant_admin e finance -> 201 (D-DONO-2012-ESTORNO-PAPEL-MISTO (b))", async () => {
        const entryFor = async (label: string) => {
          const id = randomUUID();
          await insertEntry(id, tenantA, ids.accountA, "100.00");
          return { id, label };
        };
        const rowOf = async (id: string) =>
          (await admin.$queryRawUnsafe<Array<{ h: string }>>("SELECT md5(x::text) AS h FROM financial_entries x WHERE x.id = $1::uuid", id))[0]?.h;
        const contraOf = async (id: string) =>
          Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM financial_entries WHERE reversal_of = $1::uuid", id))[0]?.n);

        const denied: Array<[string, string]> = [
          ["super_admin (com a linha de reverse envenenada)", users.superA],
          ["platform_admin (com a linha de reverse envenenada)", users.platformA],
          // Plataforma SEM papel da organização, só com o allow individual: a pergunta (b) do dono tratou de quem
          // "também é Admin da organização ou Financeiro"; este caso fica fechado (fail-closed) até resposta.
          ["super_admin só com allow individual do estorno", users.superGrantA],
        ];
        for (const [label, userId] of denied) {
          const entry = await entryFor(label);
          const hash = await rowOf(entry.id);
          const response = await call({ userId, tenantId: tenantA }, "POST", `/financial-entries/${entry.id}/reverse`, {});
          assert.equal(response.status, 403, `${label} -> ${response.status} ${JSON.stringify(response.json)}`);
          assert.equal(await contraOf(entry.id), 0, `${label}: contra-lançamento nasceu`);
          assert.equal(await rowOf(entry.id), hash, `${label}: o lançamento mudou`);
        }

        // decisoes-dono "Só Admin da org mantém": tenant_admin segue; finance/legacy_finance "seguem como estão".
        // D-DONO-2012-ESTORNO-PAPEL-MISTO (b): plataforma junto de papel da organização, ou com a permissão
        // individual, PODE estornar; plataforma sozinha não (acima).
        const allowed: Array<[string, string]> = [
          ["misto super_admin + tenant_admin", users.mixedA],
          ["tenant_admin", users.adminA],
          ["finance", users.financeA],
        ];
        for (const [label, userId] of allowed) {
          const entry = await entryFor(label);
          const response = await call({ userId, tenantId: tenantA }, "POST", `/financial-entries/${entry.id}/reverse`, {});
          assert.equal(response.status, 201, `${label} -> ${response.status} ${JSON.stringify(response.json)}`);
          assert.equal(await contraOf(entry.id), 1, `${label}: exatamente um contra-lançamento`);
          const contra = (await admin.$queryRawUnsafe<Array<{ tenant_id: string; created_by: string }>>(
            "SELECT tenant_id::text, created_by::text FROM financial_entries WHERE reversal_of = $1::uuid",
            entry.id,
          ))[0];
          assert.equal(contra?.tenant_id, tenantA, `${label}: o contra-lançamento nasceu na própria organização`);
          assert.equal(contra?.created_by, userId, `${label}: o contra-lançamento é do próprio ator`);
        }
        assert.equal(await contraEmQualquerLugar(), 1, "a guarda em A não tocou B");
      });
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      const tenants = [tenantA, tenantB];
      const quiet = (sql: string, ...params: unknown[]) => admin.$executeRawUnsafe(sql, ...params).catch(() => undefined);
      await quiet("DELETE FROM user_permission_grants WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      await quiet("DELETE FROM financial_entries WHERE tenant_id IN ($1::uuid, $2::uuid) AND reversal_of IS NOT NULL", ...tenants);
      await quiet("DELETE FROM financial_entries WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      for (const tenantId of tenants) await limparMontagem(admin, tenantId).catch(() => undefined);
      await quiet("DELETE FROM financial_titles WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      await quiet("DELETE FROM financial_accounts WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      await quiet("DELETE FROM user_role_assignments WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      await quiet(
        "DELETE FROM role_permissions WHERE role_id IN ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid)",
        ...Object.values(roleIds),
      );
      await quiet("DELETE FROM roles WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      await quiet("DELETE FROM users WHERE tenant_id IN ($1::uuid, $2::uuid)", ...tenants);
      await quiet("DELETE FROM tenants WHERE id IN ($1::uuid, $2::uuid)", ...tenants);
      await role.drop();
      await admin.$disconnect();
    }
  });
}
