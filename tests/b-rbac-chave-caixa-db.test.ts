import assert from "node:assert/strict";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-RBAC-CHAVE-CAIXA (decisão do dono D-DONO-0512-CHAVE-CAIXA-A) — no modo banco, a chave de
// permissão com maiúscula concedida ao papel chega a `actor.permissions`.
//
// App real, papel de conexão efêmero NOSUPERUSER NOBYPASSRLS (asserido no D0), login real. O papel da
// organização recebe, pela conexão administrativa, as concessões EXATAS de `ROLE_PERMISSIONS[papel]`.
// Só chaves do catálogo vão ao banco: nenhuma chave inventada na tabela global `permissions`.
//   D1  /me de cada papel = catálogo do papel, com falta e sobra vazias (o operator é o controle);
//   D3  menu: tenant_admin e operator veem /cadastros/financeiras porque ambos têm a ação;
//   D4  trava de tela do perfil legacy (200 com a chave, de qualquer página) e negação individual.
// Na base, D1 (legacy_yard_operator, tenant_admin), D3 e D4 ficam vermelhos: a chave de tela some.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-RBAC-CHAVE-CAIXA · chave com maiúscula no modo banco exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;

  const harness = (): Promise<SessaoRealHarness> => (harnessPromise ??= montarSessaoReal(connectionString));

  after(async () => {
    if (harnessPromise) {
      const h = await harnessPromise.catch(() => undefined);

      if (h) {
        await desmontarSessaoReal(h);
      }
    }
  });

  type Cena = {
    readonly h: SessaoRealHarness;
    readonly tenantId: string;
    readonly userId: string;
    readonly headers: Record<string, string>;
    readonly esperado: readonly string[];
  };

  const cenas = new Map<string, Promise<Cena>>();

  // Organização com todos os módulos; papel da organização com as concessões EXATAS do catálogo do papel.
  const cena = (papel: string): Promise<Cena> => {
    let pronta = cenas.get(papel);

    if (!pronta) {
      pronta = (async () => {
        const h = await harness();
        const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
        const esperado = [...new Set((ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel]!)];
        const org = await novaOrganizacao(h, `caixa-${papel.replaceAll("_", "")}`, { roleKey: papel });

        await h.admin.$executeRawUnsafe(
          `UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`,
          [...TODOS_OS_MODULOS],
          org.tenantId,
        );

        for (const key of esperado) {
          const permission = await ensurePermission(h.admin, key);

          await h.admin.rolePermission.upsert({
            where: { role_id_permission_id: { role_id: org.roleId, permission_id: permission.id } },
            update: {},
            create: { role_id: org.roleId, permission_id: permission.id },
          });
        }

        const sessao = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });

        return { h, tenantId: org.tenantId, userId: org.userId, headers: portador(sessao.accessToken), esperado };
      })();
      cenas.set(papel, pronta);
    }

    return pronta;
  };

  const me = async (c: Cena): Promise<string[]> => {
    const response = await requestJson(c.h.baseUrl, "/api/v1/me", { headers: c.headers });

    assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 200));

    return (response.body.data as { permissions: string[] }).permissions;
  };

  const meIgualAoCatalogo = async (papel: string): Promise<void> => {
    const c = await cena(papel);
    const recebido = new Set(await me(c));
    const falta = c.esperado.filter((key) => !recebido.has(key));
    const sobra = [...recebido].filter((key) => !c.esperado.includes(key));

    assert.deepEqual({ falta, sobra }, { falta: [], sobra: [] });
  };

  test("D0 (A11) postura do papel de conexão: NOSUPERUSER e NOBYPASSRLS, modo prisma", async () => {
    const h = await harness();
    const rows = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    assert.deepEqual(rows, [{ rolsuper: false, rolbypassrls: false }]);

    const { env } = await import("../src/config/env.js");

    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  });

  test("D1 (A11) legacy_yard_operator: /me devolve exatamente o catálogo do papel", () =>
    meIgualAoCatalogo("legacy_yard_operator"));

  test("D1 (A11) tenant_admin: /me devolve exatamente o catálogo do papel", () => meIgualAoCatalogo("tenant_admin"));

  test("D1 (A11) operator (controle): /me devolve exatamente o catálogo do papel", () =>
    meIgualAoCatalogo("operator"));

  test("D3 (A12) menu: tenant_admin e operator veem /cadastros/financeiras pela ação do perfil", async () => {
    const menu = async (papel: string): Promise<string> => {
      const c = await cena(papel);
      const response = await requestJson(c.h.baseUrl, "/api/v1/navigation/menu", { headers: c.headers });

      assert.equal(response.status, 200, JSON.stringify(response.body).slice(0, 200));

      // Só os itens visíveis (`data`); `metadata.governedPaths` lista todo caminho governado, para qualquer papel.
      return JSON.stringify(response.body.data);
    };

    assert.equal((await menu("tenant_admin")).includes('"/cadastros/financeiras"'), true);
    assert.equal((await menu("operator")).includes('"/cadastros/financeiras"'), true);
  });

  test("D4 (A13) trava de tela do perfil legacy e negação individual da chave de tela", async () => {
    const c = await cena("legacy_yard_operator");
    const rota = (tela: string) =>
      requestJson(c.h.baseUrl, "/api/v1/impound-inspection-review", {
        headers: { ...c.headers, "x-screen-path": tela },
      });

    const concedida = await rota("/patios/conferencia-vistorias");

    assert.equal(concedida.status, 200, JSON.stringify(concedida.body).slice(0, 200));

    const outra = await rota("/patios/outra-tela");

    // B-GRV-TELA-OPERACAO-PATIO: a página informada não decide; a chave da tela, sim (a negação abaixo fecha as duas).
    assert.equal(outra.status, 200, JSON.stringify(outra.body).slice(0, 200));

    const chave = "screen:patios.inspectionReview";
    const permission = await ensurePermission(c.h.admin, chave);

    await c.h.admin.userPermissionGrant.create({
      data: {
        tenant_id: c.tenantId,
        user_id: c.userId,
        permission_id: permission.id,
        effect: "deny",
        starts_at: new Date(Date.now() - 60_000),
        reason: "B-RBAC-CHAVE-CAIXA D4",
        created_by: c.userId,
        updated_by: c.userId,
      },
    });

    const negada = await rota("/patios/conferencia-vistorias");

    assert.deepEqual([negada.status, negada.body.error?.reason], [403, "screen_permission_required"]);
    const negadaDeOutra = await rota("/patios/outra-tela");

    assert.deepEqual([negadaDeOutra.status, negadaDeOutra.body.error?.reason], [403, "screen_permission_required"]);
    assert.equal((await me(c)).includes(chave), false);
  });
}
