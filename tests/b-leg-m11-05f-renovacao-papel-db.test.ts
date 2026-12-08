import assert from "node:assert/strict";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M11-05F (Emenda 4, E4-1) — as DUAS pontas da mesma regra de papel na renovação.
//
// O login já filtrava chave de papel fora do catálogo; a porta da renovação não, e o spread de
// `ROLE_PERMISSIONS[role]` lançava TypeError, que o catch fail-closed virava "verify" — revogando a
// sessão de quem NÃO é obrigado ao 2º fator. O conserto é o filtro na origem (helper único).
//   (i)  papel fora do catálogo e não obrigado -> a renovação segue 200;
//   (ii) papel obrigado continua exigindo o 2º fator (o filtro NÃO alcança `roles`).
// Mutação M-E4-1 (tirar o filtro do runtime) deixa (i) vermelho.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-05F · renovação e papel exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;

  const harness = (): Promise<SessaoRealHarness> =>
    (harnessPromise ??= (async () => {
      const h = await montarSessaoReal(connectionString);

      try {
        const { env } = await import("../src/config/env.js");

        assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a regra da renovação só vale no modo prisma");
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

  test("E4-1 (i) — papel fora do catálogo e não obrigado: a renovação segue 200", async () => {
    const h = await harness();
    const org = await novaOrganizacao(h, "e41i");
    const sessao = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });

    const chave = await h.admin.role.findUniqueOrThrow({ where: { id: org.roleId }, select: { key: true } });
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");

    assert.equal(chave.key in ROLE_PERMISSIONS, false, "o caso precisa de um papel FORA do catálogo");

    const refresh = await requestJson(h.baseUrl, "/api/v1/auth/refresh", {
      method: "POST",
      body: { refreshToken: sessao.refreshToken },
    });

    assert.equal(refresh.status, 200, `a renovação de quem não é obrigado: ${JSON.stringify(refresh.body).slice(0, 200)}`);
  });

  test("E4-1 (ii) — papel obrigado continua exigindo o 2º fator na renovação", async () => {
    const h = await harness();
    const org = await novaOrganizacao(h, "e41ii", { roleKey: "manager" });
    const { getAuthSessionService } = await import("../src/modules/auth/auth-runtime.js");
    const service = await getAuthSessionService();

    const sessao = await service.createSession({ tenant_id: org.tenantId, user_id: org.userId });
    const renovacao = await service.refreshSession(sessao.refreshToken);

    assert.equal(renovacao.ok, false, "papel obrigado sem 2º fator não pode renovar");
    assert.equal(renovacao.ok === false ? renovacao.reason : "", "second_factor_required");
  });
}
