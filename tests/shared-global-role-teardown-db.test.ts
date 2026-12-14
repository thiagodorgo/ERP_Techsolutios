import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { desmontarSessaoReal, montarSessaoReal, papelGlobal } from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// O INCIDENTE DA MAIN VERMELHA DE 13/12, EM ORDEM FIXA (sem relógio).
//
// No job `backend` (banco migrado, SEM seed, arquivos de teste em paralelo no mesmo banco):
//   1. a suíte vizinha (`bapporg2s_barreira-isolada-db`) pede o papel global `field_technician` pelo arnês
//      (`papelGlobal`): ele não existe, o arnês o cria e anota o id para apagar no teardown;
//   2. `bapporg2s_concessao-db` (S2a) roda `scripts/provision-rbac.ts`: o provisionamento ENCONTRA a linha da
//      vizinha, a reaproveita e pendura nela as concessões do catálogo — e converge;
//   3. a vizinha termina e o teardown apaga "o papel que ela criou" (as concessões saem por CASCADE);
//   4. a S2a lê o papel que acabou de provisionar: `null` → "papel de sistema field_technician provisionado".
//
// Aqui os quatro passos acontecem nessa ordem, numa base PRÓPRIA só-migrada (o estado do job `backend`), com o
// arnês real e o script real. A propriedade: o que uma suíte provisionou NÃO some no teardown de outra.
// O 2º teste fecha a outra metade: a criação do papel global espera a trava do provisionamento (sem ela nascem
// DOIS papéis globais com a mesma chave — o UNIQUE não protege a linha de sistema, dois NULL são distintos).
//
// Este arquivo só usa a API que o arnês JÁ tinha (`montarSessaoReal`, `papelGlobal`, `desmontarSessaoReal`):
// roda sem mudança sobre o arnês antigo, e fica vermelho nele.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RBAC_PROVISION_ADVISORY_LOCK = 20260863; // scripts/provision-rbac.ts

if (!connectionString) {
  test("papel global compartilhado exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  type Kit = Awaited<ReturnType<typeof openPrismaKit>>;
  type LinhaGlobal = { readonly id: string; readonly concessoes: number };

  let kitPromise: Promise<{ kit: Kit; targetUrl: string }> | undefined;
  const base = (): Promise<{ kit: Kit; targetUrl: string }> =>
    (kitPromise ??= (async () => {
      const kit = await openPrismaKit(connectionString, "papelglobal");
      const { db } = (await kit.one("SELECT current_database() AS db")) as { db: string };
      const url = new URL(connectionString);
      url.pathname = `/${db}`;
      return { kit, targetUrl: url.toString() };
    })());

  after(async () => {
    const aberta = kitPromise ? await kitPromise.catch(() => undefined) : undefined;
    if (aberta) await aberta.kit.close();
  });

  const globais = async (kit: Kit, key: string): Promise<LinhaGlobal[]> =>
    (await kit.rows(
      `SELECT r.id::text AS id,
              (SELECT count(*)::int FROM role_permissions rp WHERE rp.role_id = r.id) AS concessoes
         FROM roles r
        WHERE r.tenant_id IS NULL AND r.key = $1
        ORDER BY r.created_at, r.id`,
      key,
    )) as LinhaGlobal[];

  function provisionarRbac(targetUrl: string): void {
    // NODE_TEST_CONTEXT sai do filho: com ele, o processo fala com o runner pai pelo canal interno.
    const { NODE_TEST_CONTEXT: _ignored, ...inherited } = process.env;
    execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "provision-rbac.ts")], {
      cwd: ROOT,
      env: { ...inherited, DATABASE_URL: targetUrl },
      stdio: "pipe",
    });
  }

  test("o papel global que uma suíte criou e OUTRA provisionou não some no teardown da primeira", async () => {
    const { kit, targetUrl } = await base();

    assert.deepEqual(
      await globais(kit, "field_technician"),
      [],
      "controle: base só-migrada (o estado do job `backend`) não tem o papel global field_technician",
    );

    // 1. A suíte vizinha: pede o papel de catálogo e um papel DESCARTÁVEL (`platform_admin`, que o
    //    provisionamento não usa e que não pode ficar com linha sobrando).
    const vizinha = await montarSessaoReal(targetUrl);
    let criado: { readonly id: string };

    try {
      criado = await papelGlobal(vizinha, "field_technician", "tenant");
      await papelGlobal(vizinha, "platform_admin");

      assert.deepEqual(
        (await globais(kit, "field_technician")).map((linha) => linha.id),
        [criado.id],
        "controle: a vizinha criou a linha global (ela não existia)",
      );
      assert.equal((await globais(kit, "platform_admin")).length, 1, "controle: o papel descartável foi criado");

      // 2. A S2a provisiona: reaproveita a linha da vizinha.
      provisionarRbac(targetUrl);

      const provisionado = await globais(kit, "field_technician");
      assert.equal(provisionado.length, 1, "o provisionamento não duplicou o papel global");
      assert.equal(provisionado[0].id, criado.id, "o provisionamento reaproveitou a linha criada pela vizinha");
      assert.ok(provisionado[0].concessoes > 0, "o provisionamento pendurou as concessões do catálogo na linha");
    } finally {
      // 3. A vizinha termina.
      await desmontarSessaoReal(vizinha);
    }

    // 4. A leitura da S2a (`admin.role.findFirst({ where: { key, tenant_id: null } })` + `assert.ok`).
    const depois = await globais(kit, "field_technician");
    assert.equal(
      depois.length,
      1,
      "papel de sistema field_technician provisionado: o teardown da suíte vizinha apagou o papel que OUTRA suíte provisionou",
    );
    assert.equal(depois[0].id, criado.id);
    assert.ok(depois[0].concessoes > 0, "as concessões do catálogo continuam na linha depois do teardown da vizinha");

    // O descartável continua saindo: `platform_admin` é pseudo-papel (claims do JWT) e não pode sobrar linha.
    assert.deepEqual(await globais(kit, "platform_admin"), [], "o papel descartável sai no teardown de quem o criou");
  });

  test("a criação do papel global espera a trava do provisionamento de RBAC (não nasce linha de sistema em dobro)", async () => {
    const { kit, targetUrl } = await base();
    const KEY = "auditor";
    const antes = (await globais(kit, KEY)).map((linha) => linha.id);
    const suite = await montarSessaoReal(targetUrl);

    try {
      // Um provisionamento "em voo": a trava consultiva dele, segurada pelo dono da base até `soltar()`.
      let soltar!: () => void;
      const solto = new Promise<void>((resolve) => (soltar = resolve));
      let travado!: () => void;
      const comATrava = new Promise<void>((resolve) => (travado = resolve));
      const provisionamentoEmVoo = kit.owner.$transaction(
        async (tx: { $executeRawUnsafe: (sql: string) => Promise<unknown> }) => {
          await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${RBAC_PROVISION_ADVISORY_LOCK}::bigint)`);
          travado();
          await solto;
        },
        { maxWait: 30_000, timeout: 120_000 },
      );
      await comATrava;

      let respondeu = false;
      const pedido = papelGlobal(suite, KEY, "system").finally(() => {
        respondeu = true;
      });

      try {
        // Espera por EVENTO: ou o pedido respondeu (criou/leu FORA da trava), ou uma sessão está esperando a trava
        // consultiva do provisionamento em pg_locks. Nenhum relógio decide; o teto é o timeout do teste.
        let esperando = 0;
        while (!respondeu && esperando === 0) {
          const [{ n }] = (await kit.rows(
            `SELECT count(*)::int AS n FROM pg_locks l
              WHERE l.locktype = 'advisory' AND NOT l.granted
                AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                AND l.classid = 0 AND l.objid = ${RBAC_PROVISION_ADVISORY_LOCK}`,
          )) as Array<{ n: number }>;
          esperando = n;
          if (esperando === 0) await new Promise((resolve) => setImmediate(resolve));
        }

        assert.equal(respondeu, false, "o arnês leu/criou o papel global SEM esperar a trava do provisionamento");
        assert.equal(esperando, 1, "o pedido do arnês espera a trava consultiva do provisionamento");
        assert.deepEqual(
          (await globais(kit, KEY)).map((linha) => linha.id),
          antes,
          "enquanto o provisionamento segura a trava, nenhuma linha global nova nasce",
        );
      } finally {
        soltar();
        await provisionamentoEmVoo;
        await pedido.catch(() => undefined);
      }

      const papel = await pedido;
      const depois = (await globais(kit, KEY)).map((linha) => linha.id);
      assert.equal(depois.length, 1, "uma única linha global por chave");
      assert.equal(depois[0], papel.id);
    } finally {
      await desmontarSessaoReal(suite);
    }
  });
}
