import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  desmontarSessaoReal,
  montarSessaoReal,
  novaOrganizacao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01p (parte `access.tow`) — as provas de BANCO sob o papel efêmero NOSUPERUSER NOBYPASSRLS.
//
//   PT-0    postura do papel do runtime (rolsuper=false, rolbypassrls=false) e o singleton Prisma
//           é o mesmo cliente efêmero que o app usa (mesmo dublê de PT-0 da suíte 01a);
//   T-P2db  o índice é a AUTORIDADE ([EM2-A3]): (a) `pg_get_indexdef` normalizado PELO NOME EXATO
//           é igual à definição integral; (b) 2º INSERT ativo do mesmo `(tenant_id,user_id)` falha
//           23505; (c) vínculo INATIVO adicional é aceito. NÃO se tenta persistir ambigüidade ativa;
//   T-P3db  vínculo de OUTRA organização nunca vaza sob FORCE RLS + papel sem bypass: o leitor
//           `findActiveDrivers(tenantA, userB)` — sendo userB motorista ativo em B — devolve vazio.
//
// Arnês: `tests/helpers/users-seg-desativado-sessao.ts` (mesmo da 01a): admin no cluster para fixture,
// papel efêmero NOSUPERUSER NOBYPASSRLS para o produto, RLS de `tow_drivers` FORCE (migração
// 20261203120000_add_m09_removal_foundation). Nada depende de seed.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const NOME_DO_INDICE = "tow_drivers_user_active_key";
// Definição integral do índice criado em 20261205140000_m09_03_provider_registry/migration.sql:4.
// pg_get_indexdef normaliza o literal para o texto canônico abaixo (como nos moldes b-leg-m03-04a).
const INDEXDEF_ESPERADO =
  "CREATE UNIQUE INDEX tow_drivers_user_active_key ON public.tow_drivers USING btree (tenant_id, user_id) WHERE ((user_id IS NOT NULL) AND (is_active = true))";

type Postura = { readonly rolsuper: boolean; readonly rolbypassrls: boolean };

if (!connectionString) {
  test("B-LEG-M10-01p · T-P2db/T-P3db exigem DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let harnessPromise: Promise<SessaoRealHarness> | undefined;

  const harness = (): Promise<SessaoRealHarness> =>
    (harnessPromise ??= (async () => {
      const h = await montarSessaoReal(connectionString);

      try {
        const { env } = await import("../src/config/env.js");

        assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "PT-0: a suíte roda em prisma, nunca em memória");
        assert.equal((await import("../src/database/prisma.js")).prisma, h.client, "PT-0: o portão e o app usam o papel efêmero");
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

  async function inserirVinculo(
    h: SessaoRealHarness,
    tenantId: string,
    userId: string,
    isActive: boolean,
  ): Promise<void> {
    await h.admin.$executeRaw`
      INSERT INTO tow_drivers (tenant_id, user_id, is_active)
      VALUES (${tenantId}::uuid, ${userId}::uuid, ${isActive})
    `;
  }

  // Violação de unicidade do PostgreSQL (23505) como o Prisma a reporta ($executeRaw → P2010 + meta).
  async function esperarViolacaoUnica(promessa: Promise<unknown>): Promise<void> {
    await assert.rejects(promessa, (error: unknown) => {
      const e = error as { readonly code?: string; readonly message?: string; readonly meta?: { readonly code?: string; readonly message?: string } };
      const texto = `${e.meta?.message ?? ""} ${e.message ?? ""}`;
      assert.ok(e.meta?.code === "23505" || /23505/.test(texto), `esperava 23505, veio ${e.meta?.code ?? e.code}: ${texto.slice(0, 200)}`);
      assert.ok(texto.includes(NOME_DO_INDICE), `esperava menção ao índice ${NOME_DO_INDICE}: ${texto.slice(0, 200)}`);
      return true;
    });
  }

  test("PT-0 — postura do papel do app: NOSUPERUSER e NOBYPASSRLS, asseridos por execução", async () => {
    const h = await harness();
    const postura = await h.client.$queryRaw<Array<Postura>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;

    assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }], "o papel do app não pode ser superusuário nem atravessar a RLS");
  });

  test("T-P2db — o índice é a autoridade: definição integral, 23505 no 2º ativo e inativo adicional aceito ([EM2-A3])", async () => {
    const h = await harness();
    const org = await novaOrganizacao(h, "m10-01p-p2db");

    // (a) `pg_get_indexdef` pelo NOME EXATO, normalizado (espaços colapsados), igual à definição integral.
    const indices = await h.admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'tow_drivers' AND indexname = ${NOME_DO_INDICE}
    `;

    assert.equal(indices.length, 1, `um único índice chamado ${NOME_DO_INDICE}`);
    assert.equal(
      indices[0]!.indexdef.replace(/\s+/g, " ").trim(),
      INDEXDEF_ESPERADO,
      `indexdef integral de ${NOME_DO_INDICE}`,
    );

    // (b) o 1º vínculo ativo entra; o 2º ativo do mesmo (tenant_id,user_id) falha por unicidade.
    await inserirVinculo(h, org.tenantId, org.userId, true);
    await esperarViolacaoUnica(inserirVinculo(h, org.tenantId, org.userId, true));

    // (c) vínculo INATIVO adicional é aceito (o predicado do índice exclui inativos).
    await inserirVinculo(h, org.tenantId, org.userId, false);

    const ativos = await h.admin.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM tow_drivers
      WHERE tenant_id = ${org.tenantId}::uuid AND user_id = ${org.userId}::uuid AND is_active = true
    `;

    assert.equal(Number(ativos[0]?.n ?? -1), 1, "exatamente UM vínculo ATIVO depois das três escritas");
  });

  test("T-P3db — vínculo de outra organização nunca vaza sob FORCE RLS + papel sem bypass", async () => {
    const h = await harness();
    const a = await novaOrganizacao(h, "m10-01p-p3db-a");
    const b = await novaOrganizacao(h, "m10-01p-p3db-b");

    await inserirVinculo(h, a.tenantId, a.userId, true);
    await inserirVinculo(h, b.tenantId, b.userId, true);

    // O leitor PRODUTO do bootstrap (mesma fábrica de `mobile.routes`), que em prisma usa o singleton
    // efêmero e passa pelo `withTenantRls` — nunca a conexão privilegiada da fixture.
    const { createTowAccessReaderDeps } = await import("../src/modules/tow-drivers/tow-driver.service.js");
    const deps = await createTowAccessReaderDeps();

    const deA = await deps.findActiveDrivers(a.tenantId, a.userId);
    const deB = await deps.findActiveDrivers(b.tenantId, b.userId);

    assert.equal(deA.length, 1, "o guincheiro de A lê o próprio vínculo ativo");
    assert.equal(deA[0]!.tenantId, a.tenantId, "o vínculo lido por A pertence a A");
    assert.equal(deB.length, 1, "o guincheiro de B lê o próprio vínculo ativo");

    // A prova do vazamento: userB é motorista ATIVO em B, mas a leitura escopada a A nunca o devolve;
    // e vice-versa. Com o `tenant_id` do ator no filtro E o RLS FORCE, o dado estrangeiro não atravessa.
    const cruzadoAB = await deps.findActiveDrivers(a.tenantId, b.userId);
    const cruzadoBA = await deps.findActiveDrivers(b.tenantId, a.userId);

    assert.deepEqual(cruzadoAB, [], "vínculo de B nunca aparece na leitura escopada a A");
    assert.deepEqual(cruzadoBA, [], "vínculo de A nunca aparece na leitura escopada a B");
  });
}