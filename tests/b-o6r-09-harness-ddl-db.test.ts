import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { buildApplicationName, HARNESS_DDL_LOCK_TIMEOUT_MS, runHarnessDdl, withApplicationName } from "./helpers/pg-barrier.js";

// B-O6R-09 · Emenda 4 (R-ARN-4, requisito C09-02; Emenda 4.1, C4E-04) — o teste do MECANISMO de `runHarnessDdl`: o DDL do
// arnês nunca fica na fila na frente de quem precisa da tabela. Cada caso usa um SCHEMA descartável
// `b_o6r_09_arnes_<uuid sem hífen>` (a tabela `t`, a função `fn` e o gatilho `tg` dentro dele), criado e apagado por
// ele, e confere o catálogo limpo no fim. O schema é próprio, e não `public`, porque a concessão em todas as tabelas de
// `public` que o `createEphemeralRole` de outra suíte faz disputava a tupla de `pg_class` da tabela nova (XX000 `tuple
// concurrently updated`, medido na rodada 3 do R-ARN-5). Os detentores e o 3º acesso são conexões `pg` próprias (o `pg`
// já é usado por 12 arquivos de `tests/`, C4E-02).
//
// Mutações: M-ARN (sem a instrução `SET LOCAL lock_timeout` do helper) deixa (i) e (ii) vermelhos pelo limite da 3ª
// conexão e (iii) vermelho porque o DDL espera o detentor (que um temporizador próprio solta, para o processo terminar);
// M-ARN2 (a leitura de 55P03 pelo adapter trocada por `false`) deixa (i) e (ii) vermelhos, porque a 1ª espera vira falha.

const connectionString = process.env.DATABASE_URL;
const APP = buildApplicationName("b-o6r-09-harness-ddl");
const LIMITE_3A_MS = 1_500;
const PREFIXO = "b_o6r_09_arnes_";

type PgClient = { connect(): Promise<void>; query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>; end(): Promise<void> };

if (!connectionString) {
  test("o arnês do B-O6R-09 exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrações para executar este teste.",
  });
} else {
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: withApplicationName(connectionString, `${APP}-adm`) }) });
  const abertos: PgClient[] = [];
  const esquemas: string[] = [];

  const pgClient = async (sufixo: string): Promise<PgClient> => {
    const { Client } = (await import("pg")) as unknown as { Client: new (o: { connectionString: string }) => PgClient };
    const c = new Client({ connectionString: withApplicationName(connectionString, `${APP}-${sufixo}`) });
    await c.connect();
    abertos.push(c);
    return c;
  };

  after(async () => {
    for (const c of abertos) await c.end().catch(() => undefined);
    for (const s of esquemas) await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
    const [r] = (await admin.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname = ANY($1::text[])) AS esquemas,
              (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY($1::text[])) AS tabelas`,
      esquemas,
    )) as Array<Record<string, number>>;
    await admin.$disconnect();
    assert.deepEqual(r, { esquemas: 0, tabelas: 0 }, "o arnês deixou catálogo para trás");
  });

  // O objeto do caso: o schema `s`, com a tabela `s.t`, a função `s.fn()` e (se pedido) o gatilho `tg` em `s.t`.
  type Caso = { readonly s: string; readonly t: string; readonly fn: string };

  async function montarTabela(comGatilho: boolean): Promise<Caso> {
    const s = `${PREFIXO}${randomUUID().replaceAll("-", "")}`;
    esquemas.push(s);
    const c = { s, t: `${s}.t`, fn: `${s}.fn` };
    await admin.$executeRawUnsafe(`CREATE SCHEMA ${s}`);
    await admin.$executeRawUnsafe(`CREATE TABLE ${c.t} (id serial PRIMARY KEY, v int)`);
    await admin.$executeRawUnsafe(`CREATE FUNCTION ${c.fn}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$`);
    if (comGatilho) await admin.$executeRawUnsafe(`CREATE TRIGGER tg BEFORE INSERT ON ${c.t} FOR EACH ROW EXECUTE FUNCTION ${c.fn}()`);
    return c;
  }

  async function desmontar(c: Caso): Promise<void> {
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${c.s} CASCADE`);
    const [r] = (await admin.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM pg_namespace WHERE nspname = $1) AS esquema,
              (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1) AS tabelas,
              (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1) AS funcoes`,
      c.s,
    )) as Array<Record<string, number>>;
    assert.deepEqual(r, { esquema: 0, tabelas: 0, funcoes: 0 }, `o caso deixou ${c.s} no catálogo`);
  }

  // O DDL do arnês já tentou (e saiu da fila) ao menos uma vez: há um pedido do `admin` esperando trava, ou já houve.
  async function esperarDdlNaFila(limiteMs = 5_000): Promise<void> {
    const inicio = Date.now();
    for (;;) {
      const [{ n }] = (await admin.$queryRawUnsafe(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
        `${APP}-adm`,
      )) as Array<{ n: number }>;
      if (n >= 1) return;
      if (Date.now() - inicio > limiteMs) assert.fail(`arnês: o DDL não entrou na fila em ${limiteMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const corrida = async (passo: Promise<unknown>, limiteMs: number): Promise<number | "PRESO"> => {
    const inicio = Date.now();
    let relogio: NodeJS.Timeout | undefined;
    const limite = new Promise<"PRESO">((resolve) => {
      relogio = setTimeout(() => resolve("PRESO"), limiteMs);
    });
    try {
      const r = await Promise.race([passo.then(() => Date.now() - inicio), limite]);
      return r;
    } finally {
      clearTimeout(relogio);
    }
  };

  test("[arnês · DROP × ACCESS SHARE] com um leitor segurando ACCESS SHARE noutra conexão, um 3º LÊ a tabela em < 1 500 ms (Promise.race); depois de soltar, o DROP TRIGGER conclui com attempts >= 2", { timeout: 20_000 }, async () => {
    const c = await montarTabela(true);
    const leitor = await pgClient("i-leitor");
    const terceiro = await pgClient("i-3o");
    try {
      await leitor.query("BEGIN");
      await leitor.query(`SELECT count(*) FROM ${c.t}`);
      const ddl = runHarnessDdl(admin, `DROP TRIGGER tg ON ${c.t}`);
      ddl.catch(() => undefined);
      await esperarDdlNaFila();
      const ms = await corrida(terceiro.query(`SELECT count(*) FROM ${c.t}`), LIMITE_3A_MS);
      console.log(`[arnês (i)] a 3ª conexão leu em ${ms === "PRESO" ? `PRESO > ${LIMITE_3A_MS}` : `${ms}`} ms`);
      await leitor.query("COMMIT");
      const { attempts } = await ddl;
      console.log(`[arnês (i)] DROP TRIGGER concluiu em ${attempts} tentativas`);
      assert.notEqual(ms, "PRESO", `a 3ª conexão ficou presa atrás do DDL do arnês mais de ${LIMITE_3A_MS} ms`);
      assert.ok(attempts >= 2, `o DROP concluiu em ${attempts} tentativa(s): não esperou o leitor`);
    } finally {
      await leitor.query("ROLLBACK").catch(() => undefined);
      await desmontar(c);
    }
  });

  test("[arnês · CREATE × ROW EXCLUSIVE] com um escritor de transação aberta (ROW EXCLUSIVE), um 3º ESCREVE em < 1 500 ms; depois de soltar, o CREATE TRIGGER conclui com attempts >= 2", { timeout: 20_000 }, async () => {
    const c = await montarTabela(false);
    const escritor = await pgClient("ii-escritor");
    const terceiro = await pgClient("ii-3o");
    try {
      await escritor.query("BEGIN");
      await escritor.query(`INSERT INTO ${c.t} (v) VALUES (1)`);
      const ddl = runHarnessDdl(admin, `CREATE TRIGGER tg BEFORE INSERT ON ${c.t} FOR EACH ROW EXECUTE FUNCTION ${c.fn}()`);
      ddl.catch(() => undefined);
      await esperarDdlNaFila();
      const ms = await corrida(terceiro.query(`INSERT INTO ${c.t} (v) VALUES (2)`), LIMITE_3A_MS);
      console.log(`[arnês (ii)] a 3ª conexão escreveu em ${ms === "PRESO" ? `PRESO > ${LIMITE_3A_MS}` : `${ms}`} ms`);
      await escritor.query("COMMIT");
      const { attempts } = await ddl;
      console.log(`[arnês (ii)] CREATE TRIGGER concluiu em ${attempts} tentativas`);
      assert.notEqual(ms, "PRESO", `a 3ª conexão ficou presa atrás do DDL do arnês mais de ${LIMITE_3A_MS} ms`);
      assert.ok(attempts >= 2, `o CREATE concluiu em ${attempts} tentativa(s): não esperou o escritor`);
    } finally {
      await escritor.query("ROLLBACK").catch(() => undefined);
      await desmontar(c);
    }
  });

  test("[arnês · teto] detentor que nunca solta → falha com a mensagem 'DDL do arnês não obteve a trava' dentro de maxTotalMs = 2_000", { timeout: 20_000 }, async () => {
    const MAX_TOTAL_MS = 2_000;
    const c = await montarTabela(true);
    const detentor = await pgClient("iii-detentor");
    let solto = false;
    const soltar = async () => {
      if (solto) return;
      solto = true;
      await detentor.query("ROLLBACK").catch(() => undefined);
      await detentor.end().catch(() => undefined);
    };
    // C4E-04 — o detentor é solto por um temporizador PRÓPRIO, que não depende do retorno do arnês: sob M-ARN o DDL fica
    // na fila do servidor (o prazo do Prisma não o cancela), e só soltar o detentor deixa o processo terminar.
    const relogio = setTimeout(() => void soltar(), MAX_TOTAL_MS + 3_000);
    try {
      await detentor.query("BEGIN");
      await detentor.query(`LOCK TABLE ${c.t} IN ACCESS SHARE MODE`);
      const inicio = Date.now();
      await assert.rejects(
        () => runHarnessDdl(admin, `DROP TRIGGER tg ON ${c.t}`, { maxTotalMs: MAX_TOTAL_MS }),
        (error: unknown) => {
          assert.match(String((error as Error)?.message ?? error), /^DDL do arnês não obteve a trava/);
          return true;
        },
      );
      const ms = Date.now() - inicio;
      console.log(`[arnês (iii)] esgotou em ${ms} ms (teto ${MAX_TOTAL_MS} ms)`);
      assert.ok(ms <= MAX_TOTAL_MS + HARNESS_DDL_LOCK_TIMEOUT_MS + 250, `o esgotamento levou ${ms} ms`);
    } finally {
      clearTimeout(relogio);
      await soltar();
      await desmontar(c);
    }
  });

  // Emenda 4.2 (E42.3) — o deadlock REAL entre dois DROP TRIGGER na mesma tabela. Cada DROP pede ACCESS SHARE
  // (resolução do nome) e sobe para ACCESS EXCLUSIVE; quando duas transações cruzam esse upgrade, o Postgres mata uma
  // delas com 40P01. Aqui o arnês é a vítima: ele segura ACCESS SHARE e espera NUM advisory lock (o portão) que o teste
  // só solta DEPOIS de ver o DROP do outro na fila por ACCESS EXCLUSIVE. O SQLSTATE de cada tentativa é exposto e a 1ª é
  // afirmada como 40P01.
  //
  // B-ARNES-O6R09-40P01 — três janelas fechadas por construção:
  // - a TABELA é própria do caso (schema descartável, como os casos 1 a 3), e não `work_order_events`: um DROP TRIGGER de
  //   outra suíte na mesma tabela, entre a barreira 1 e o DROP do outro, fazia o Postgres matar o OUTRO no lugar do
  //   arnês, e a barreira 2 falhava ("o DROP do outro não entrou na fila");
  // - o PORTÃO não tem relógio: o `SET LOCAL lock_timeout` do arnês vale para toda espera da transação, e com 300 ms a 1ª
  //   tentativa saía por 55P03, soltava o ACCESS SHARE (o DROP do outro concluía sem fila) ou registrava 55P03 em vez de
  //   40P01. O SQL do caso põe `lock_timeout = 0` só antes do portão, que o teste abre por COMMIT (ou o `finally` por
  //   ROLLBACK), e devolve o valor do arnês antes do DROP;
  // - a barreira 1b prova, a cada execução, que o portão sobreviveu a 2 × HARNESS_DDL_LOCK_TIMEOUT_MS.
  test("[arnês · deadlock 40P01] duas transações cruzam DROP TRIGGER numa tabela própria do caso; o arnês repete e termina; o catálogo fica limpo", { timeout: 20_000 }, async () => {
    const c = await montarTabela(false);
    await admin.$executeRawUnsafe(`CREATE TRIGGER tg1 BEFORE INSERT ON ${c.t} FOR EACH ROW EXECUTE FUNCTION ${c.fn}()`);
    await admin.$executeRawUnsafe(`CREATE TRIGGER tg2 BEFORE INSERT ON ${c.t} FOR EACH ROW EXECUTE FUNCTION ${c.fn}()`);
    const outro = await pgClient("iv-outro");
    const sinal = await pgClient("iv-sinal");
    let ddl: Promise<unknown> | undefined;
    try {
      await outro.query("BEGIN");
      await outro.query(`LOCK TABLE ${c.t} IN ACCESS SHARE MODE`);

      // O portão: um advisory lock (xact) que o teste segura e só solta depois da barreira 2.
      const kGo = 7_000_000_000 + Math.floor(Math.random() * 999_000_000);
      await sinal.query("BEGIN");
      await sinal.query("SELECT pg_advisory_xact_lock($1)", [kGo]);

      const corrente = runHarnessDdl(
        admin,
        `LOCK TABLE ${c.t} IN ACCESS SHARE MODE; SET LOCAL lock_timeout = 0; SELECT pg_advisory_xact_lock(${kGo}); SET LOCAL lock_timeout = '${HARNESS_DDL_LOCK_TIMEOUT_MS}ms'; DROP TRIGGER IF EXISTS tg1 ON ${c.t}`,
      );
      ddl = corrente;
      corrente.catch(() => undefined);

      // Barreira determinística 1: o arnês já segura ACCESS SHARE na tabela do caso.
      const inicio1 = Date.now();
      for (;;) {
        const [{ n }] = (await admin.$queryRawUnsafe(
          `SELECT count(*)::int AS n
             FROM pg_locks l
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.granted AND l.mode = 'AccessShareLock' AND l.relation = $2::regclass AND a.application_name = $1`,
          `${APP}-adm`,
          c.t,
        )) as Array<{ n: number }>;
        if (n >= 1) break;
        if (Date.now() - inicio1 > 5_000) assert.fail("arnês: o DDL não segurou ACCESS SHARE em 5 000 ms");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      // Barreira determinística 1b: o portão da 1ª tentativa segue na fila há mais de 2 × HARNESS_DDL_LOCK_TIMEOUT_MS
      // (`pg_locks.waitstart`); logo o `lock_timeout` não a derrubou e o ACCESS SHARE dela continua preso.
      const inicio1b = Date.now();
      for (;;) {
        const [{ n }] = (await admin.$queryRawUnsafe(
          `SELECT count(*)::int AS n
             FROM pg_locks l
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'advisory' AND NOT l.granted AND a.application_name = $1
              AND clock_timestamp() - l.waitstart > make_interval(secs => $2::double precision / 1000)`,
          `${APP}-adm`,
          2 * HARNESS_DDL_LOCK_TIMEOUT_MS,
        )) as Array<{ n: number }>;
        if (n >= 1) break;
        if (Date.now() - inicio1b > 5_000) assert.fail("arnês: o portão da 1ª tentativa não sobreviveu ao lock_timeout do arnês em 5 000 ms");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      // A outra transação pede ACCESS EXCLUSIVE e fica presa atrás do ACCESS SHARE do arnês.
      const outroDrop = outro.query(`DROP TRIGGER IF EXISTS tg2 ON ${c.t}`).then(() => outro.query("COMMIT"));
      outroDrop.catch(() => outro.query("ROLLBACK").catch(() => undefined));

      // Barreira determinística 2: o DROP do outro JÁ ESTÁ na fila por ACCESS EXCLUSIVE.
      const inicio2 = Date.now();
      for (;;) {
        const [{ n }] = (await admin.$queryRawUnsafe(
          `SELECT count(*)::int AS n
             FROM pg_locks l
             JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted AND l.mode = 'AccessExclusiveLock' AND l.relation = $2::regclass AND a.application_name = $1`,
          `${APP}-iv-outro`,
          c.t,
        )) as Array<{ n: number }>;
        if (n >= 1) break;
        if (Date.now() - inicio2 > 5_000) assert.fail("arnês: o DROP do outro não entrou na fila por ACCESS EXCLUSIVE em 5 000 ms");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      // Abre o portão: o arnês emite o seu DROP (upgrade ACCESS SHARE → ACCESS EXCLUSIVE), cruza com o DROP do outro e é a vítima do 40P01.
      await sinal.query("COMMIT");

      const { attempts, sqlstates } = await corrente;
      console.log(`[arnês (iv)] DROP TRIGGER concluiu em ${attempts} tentativa(s) depois do 40P01 (sqlstates=${JSON.stringify(sqlstates)})`);
      assert.ok(attempts >= 2, `o arnês não repetiu o DROP depois do deadlock (attempts=${attempts})`);
      assert.equal(sqlstates[0], "40P01", `a 1ª tentativa deveria morrer de deadlock 40P01, mas foi ${String(sqlstates[0])}`);
      await outroDrop;
      const [{ gatilhos }] = (await admin.$queryRawUnsafe(
        "SELECT count(*)::int AS gatilhos FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal",
        c.t,
      )) as Array<{ gatilhos: number }>;
      assert.equal(gatilhos, 0, "os dois DROP TRIGGER não deixaram a tabela do caso sem gatilho");
    } finally {
      await sinal.query("ROLLBACK").catch(() => undefined);
      await outro.query("ROLLBACK").catch(() => undefined);
      await ddl?.catch(() => undefined);
      await desmontar(c);
    }
  });
}
