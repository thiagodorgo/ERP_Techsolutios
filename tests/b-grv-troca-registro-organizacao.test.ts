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
// B-GRV-TELA-TROCA-DE-REGISTRO (F1b) — a gravação pedida por uma tela da organização 1 com a sessão da 2 é
// recusada, e nada muda. App real, login real, papel de conexão NOSUPERUSER NOBYPASSRLS, PostgreSQL migrado.
// O cabeçalho `X-Screen-Organization` SÓ recusa: não concede acesso sem sessão, não escolhe a organização da
// leitura nem da gravação, e quem não o manda (aplicativo, portais, integrações) segue igual.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRV-TELA-TROCA-DE-REGISTRO · T-20 exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;
  const harness = (): Promise<SessaoRealHarness> => (harnessPromise ??= montarSessaoReal(connectionString));

  after(async () => {
    const h = await harnessPromise?.catch(() => undefined);
    if (h) await desmontarSessaoReal(h);
  });

  type Headers = Record<string, string>;
  type Organization = { readonly tenantId: string; readonly session: Headers };

  /** Uma organização com um administrador (permissões do catálogo, gravadas no banco) e a sessão real dele, com o segundo fator que o papel exige. */
  const newOrganization = async (h: SessaoRealHarness, tag: string): Promise<Organization> => {
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const org = await novaOrganizacao(h, tag, { roleKey: "tenant_admin" });
    await h.admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org.tenantId);
    for (const key of new Set(ROLE_PERMISSIONS.tenant_admin)) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    }
    const session = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    return { tenantId: org.tenantId, session: portador(session.accessToken) };
  };

  test("T-20 gravação de tela de outra organização é recusada e nada muda", async (t) => {
    const h = await harness();
    const first = await newOrganization(h, "troca-um");
    const second = await newOrganization(h, "troca-dois");
    const call = (method: string, path: string, headers: Headers, body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, `/api/v1${path}`, { method, headers, ...(body ? { body } : {}) });
    const screen = (organization: string): Headers => ({ "X-Screen-Organization": organization });
    const everything = async () => {
      const where = { tenant_id: { in: [first.tenantId, second.tenantId] } };
      return JSON.stringify([
        await h.admin.tag.findMany({ where, orderBy: { id: "asc" } }),
        await h.admin.tenantSetting.findMany({ where, orderBy: { id: "asc" } }),
        await h.admin.financialAccount.findMany({ where, orderBy: { id: "asc" } }),
      ], (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
    };

    const tag = await call("POST", "/tags", second.session, { name: "Etiqueta da 2" });
    assert.equal(tag.status, 201, JSON.stringify(tag.body));
    const account = await call("POST", "/financial-accounts", second.session, { name: "Caixa da 2", kind: "cash" });
    assert.equal(account.status, 201, JSON.stringify(account.body));
    const idOf = (response: { body: { data?: unknown } }) => (response.body.data as { id: string }).id;
    const writes = [
      ["POST", "/tags", { name: "Digitado na tela da 1" }, 201],
      ["PUT", "/tenant-settings/aviso_da_tela", { value: "Digitado na tela da 1" }, 200],
      ["PATCH", `/tags/${idOf(tag)}`, { name: "Digitado na tela da 1" }, 200],
      ["DELETE", `/financial-accounts/${idOf(account)}`, undefined, 200],
    ] as const;

    for (const [method, path, body] of writes) {
      await t.test(`${method} com a tela da 1 e a sessão da 2 → 409, nada muda`, async () => {
        const before = await everything();
        const refused = await call(method, path, { ...second.session, ...screen(first.tenantId) }, body);
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.error?.code, "ORGANIZATION_CHANGED");
        assert.equal(refused.body.error?.reason, "screen_organization_mismatch");
        assert.doesNotMatch(JSON.stringify(refused.body), new RegExp(`${first.tenantId}|${second.tenantId}`), "a resposta não diz de quem é");
        assert.equal(await everything(), before);
      });
    }

    await t.test("leitura passa, e lê a organização da sessão, nunca a do cabeçalho", async () => {
      await call("POST", "/tags", first.session, { name: "Etiqueta da 1" });
      const list = await call("GET", "/tags", { ...second.session, ...screen(first.tenantId) });
      assert.equal(list.status, 200);
      assert.match(JSON.stringify(list.body), /Etiqueta da 2/);
      assert.doesNotMatch(JSON.stringify(list.body), /Etiqueta da 1/);
    });

    await t.test("o cabeçalho não concede nada: sem sessão é recusado; com sessão, alvo de outra organização não existe", async () => {
      const before = await everything();
      const anonymous = await call("POST", "/tags", {}, { name: "Sem sessão" });
      assert.ok([401, 403].includes(anonymous.status), "sem sessão não grava");
      const withHeader = await call("POST", "/tags", screen(second.tenantId), { name: "Sem sessão" });
      assert.deepEqual([withHeader.status, withHeader.body], [anonymous.status, anonymous.body], "com o cabeçalho, a mesma recusa");
      const alien = await call("PATCH", `/tags/${idOf(tag)}`, { ...first.session, ...screen(first.tenantId) }, { name: "Alheia" });
      assert.equal(alien.status, 404, JSON.stringify(alien.body));
      assert.equal(await everything(), before);
    });

    for (const [name, headers] of [["igual à sessão", screen(second.tenantId)], ["sem o cabeçalho", {}]] as const) {
      await t.test(`${name}: as quatro gravações passam e ficam na organização da sessão`, async () => {
        const { id } = await h.admin.financialAccount.create({ data: { tenant_id: second.tenantId, name: `Conta ${name}`, kind: "cash" }, select: { id: true } });
        for (const [method, path, body, status] of writes) {
          const target = method === "DELETE" ? `/financial-accounts/${id}` : path;
          const done = await call(method, target, { ...second.session, ...headers }, path.startsWith("/tags") ? { name: `${method}, ${name}` } : body);
          assert.equal(done.status, status, `${method}: ${JSON.stringify(done.body)}`);
        }
        const created = await h.admin.tag.findFirstOrThrow({ where: { name: `POST, ${name}` }, select: { tenant_id: true } });
        assert.equal(created.tenant_id, second.tenantId);
        assert.equal(await h.admin.tenantSetting.count({ where: { tenant_id: first.tenantId } }), 0, "nada foi para a organização 1");
      });
    }
  });
}
