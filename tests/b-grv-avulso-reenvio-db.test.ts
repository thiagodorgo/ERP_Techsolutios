import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  dropHarnessObjects,
  runHarnessDdl,
  waitForOwnAdvisoryWaiters,
  waitForOwnBlockedOrSettled,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-GRV-AVULSO-REENVIO — o reenvio do lançamento AVULSO é idempotente, PELA ROTA, sob Postgres REAL
// e papel NOSUPERUSER NOBYPASSRLS.
//
// T-01 primeiro envio 201 / reenvio 200 replayed com UMA auditoria · T-02 a chave é relida em
// QUALQUER recusa do domínio (conta inativa, mês fechado — E-02), não só na colisão · T-03 corrida
// no índice único parcial · T-04 o primeiro desfez, o segundo grava · T-05 mesma chave com
// dado diferente → 409 client_action_conflict opaco · T-06 a chave é por ator e por organização; o
// título tem o próprio índice · T-07 caracterização: excluir libera a chave, estornar não; envio sem chave nunca
// é replay · T-08 deadlock (40P01) repete sozinho e o reenvio devolve o vencedor · T-13 corrida com
// sessão externa: conta inativada (A) e período fechado (B) ENTRE o r1 e o r2 terminam em replay
// (M-16), com as caracterizações A2 e B2.
//
// Barreira determinística (nunca relógio): um gatilho de TESTE (zz_avulso_*), só da organização do
// caso, prende o escritor num advisory lock DEPOIS do INSERT; a sessão externa entra na fila de
// lock da tabela e o grafo do próprio Postgres (pg_locks/pg_blocking_pids) diz quem espera de quem.
// -----------------------------------------------------------------------------------------------

const adminUrl = process.env.DATABASE_URL;
const applicationName = buildApplicationName("avulso-reenvio");

type Resposta = {
  readonly status: number;
  readonly reason: string | null;
  readonly message: string | null;
  readonly details: unknown;
  readonly replayed: boolean | null;
  readonly data: any;
};

if (!adminUrl) {
  test("reenvio de avulso exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const admin: any = createPrismaClient(withApplicationName(adminUrl, `${applicationName}-adm`));
  let ephemeral: Awaited<ReturnType<typeof createEphemeralRole>>;
  let runtime: { readonly prisma: any; readonly server: Server; readonly base: string };
  const tenantIds: string[] = [];

  test.before(async () => {
    ephemeral = await createEphemeralRole(admin, adminUrl, (url) => {
      process.env.DATABASE_URL = withApplicationName(url, applicationName);
      return createPrismaClient(withApplicationName(url, `${applicationName}-efemero`));
    });
    const [{ env }, { prisma }, { createApp }, adapter, service, store] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/database/prisma.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte fixa prisma; rodar em memória seria verde-cego");
    await assertApplicationNamePropagated(prisma, applicationName);
    const app = createApp(new adapter.MemoryCoreSaasAdapter(new service.CoreSaasRegistry(new store.InMemoryCoreSaasStore())));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    runtime = { prisma, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1` };
  });

  test.after(async () => {
    try {
      if (runtime) {
        runtime.server.closeAllConnections();
        await new Promise<void>((resolve) => runtime.server.close(() => resolve()));
        await runtime.prisma.$disconnect();
      }
      for (const tenantId of tenantIds) await teardownTenant(tenantId);
    } finally {
      await ephemeral?.drop();
      await admin.$disconnect();
    }
  });

  async function teardownTenant(tenantId: string): Promise<void> {
    await admin.$transaction(async (tx: any) => {
      // Recibo e cadeia de custódia são append-only por gatilho: só a limpeza do arnês passa por cima.
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const table of [
        "impound_manual_settlement_lines", "impound_manual_settlements", "cheques", "financial_entries", "financial_period_closes",
        "financial_titles", "process_charges", "impound_outbox_events", "custody_events", "impound_processes", "financial_account_yards", "yards", "branches",
        "jurisdiction_profiles", "financial_accounts", "user_access_scopes", "audit_logs", "cloud_usage_events", "users",
      ]) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
      }
    }, { timeout: 30_000 });
    await admin.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
    await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
  }

  async function um<T = any>(sql: string, ...values: unknown[]): Promise<T> {
    const rows = await admin.$queryRawUnsafe(sql, ...values);
    assert.equal(rows.length, 1, `uma linha esperada: ${sql}`);
    return rows[0] as T;
  }

  async function semear() {
    const marca = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: `Organização ${marca}`, slug: `avulso-reenvio-${marca}`, modules: ["dashboard", "finance", "impound"] } });
    const tenantId = tenant.id as string;
    tenantIds.push(tenantId);
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Financeiro", email: `avulso-reenvio-${marca}@example.com` } });
    await concederOrganizacao(admin, tenantId, user.id as string); // B-J4: dinheiro sem pátio só para quem vê a organização inteira

    async function chamar(method: string, path: string, body?: unknown, opts?: { readonly userId?: string }): Promise<Resposta> {
      const response = await fetch(runtime.base + path, {
        method,
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenantId,
          "x-user-id": opts?.userId ?? (user.id as string),
          "x-role": "tenant_admin",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json: any = await response.json().catch(() => null);
      return {
        status: response.status,
        reason: json?.error?.reason ?? null,
        message: json?.error?.message ?? null,
        details: json?.error?.details ?? null,
        replayed: json?.replayed ?? null,
        data: json?.data ?? null,
      };
    }
    /** Passo de preparo: tem de dar certo, senão o caso não mede nada. */
    async function preparar(path: string, body: unknown): Promise<any> {
      const r = await chamar("POST", path, body);
      assert.ok(r.status === 200 || r.status === 201, `preparo ${path}: ${JSON.stringify(r)}`);
      return r.data;
    }
    async function conta(): Promise<string> {
      return (await admin.financialAccount.create({
        data: { tenant_id: tenantId, name: `Conta ${randomUUID()}`, kind: "bank", currency: "BRL", opening_balance: 1000, is_active: true },
      })).id;
    }
    async function titulo(amount: number): Promise<string> {
      return (await admin.financialTitle.create({
        data: {
          tenant_id: tenantId, direction: "receivable", party_type: "customer", party_name: "Cliente", amount, currency: "BRL",
          issue_date: new Date(), due_date: new Date(), paid_amount: 0, status: "open", competencia: new Date().toISOString().slice(0, 7),
        },
      })).id;
    }
    const baixa = (titleId: string, accountId: string, amount: number, chave?: string) =>
      chamar("POST", `/financial-titles/${titleId}/pay`, { account_id: accountId, amount, payment_method: "pix", ...(chave ? { client_action_id: chave } : {}) });
    /** Saldo que a tela mostra: abertura de 1000 mais os lançamentos ativos. */
    const saldo = async (accountId: string) => Number((await chamar("GET", `/financial-accounts/${accountId}/balance`)).data?.balance);
    /** Lançamento avulso pela rota: chave ausente (undefined) = envio sem client_action_id. */
    const avulso = (accountId: string, chave?: string, extra?: Record<string, unknown>, opts?: { readonly userId?: string }) =>
      chamar("POST", "/financial-entries", {
        account_id: accountId, direction: "in", amount: 5, payment_method: "pix",
        ...(chave !== undefined ? { client_action_id: chave } : {}),
        ...extra,
      }, opts);
    return { tenantId, userId: user.id as string, chamar, preparar, conta, titulo, baixa, avulso, saldo };
  }
  type Organizacao = Awaited<ReturnType<typeof semear>>;
  void (null as unknown as Organizacao);

  const lancamentos = async (accountId: string): Promise<number> =>
    (await um<{ n: number }>("SELECT count(*)::int AS n FROM financial_entries WHERE account_id = $1::uuid AND deleted_at IS NULL", accountId)).n;
  const auditsCriados = async (tenantId: string): Promise<number> =>
    (await um<{ n: number }>("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'financial_entry.created'", tenantId)).n;

  /** O pid da sessão DA SUÍTE que espera no portão `key`. */
  async function pidNoPortao(key: string): Promise<number> {
    const rows = (await admin.$queryRaw`
      SELECT a.pid::int AS pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted = false AND l.objsubid = 1
        AND l.classid::bigint = ((hashtext(${key})::bigint >> 32) & 4294967295)
        AND l.objid::bigint = (hashtext(${key})::bigint & 4294967295)
        AND a.application_name = ${applicationName}
    `) as Array<{ pid: number }>;
    assert.equal(rows.length, 1, `exatamente uma sessão da suíte no portão ${key}`);
    return rows[0]!.pid;
  }

  function valor(outcome: SettledOutcome<Resposta>): Resposta {
    if (outcome.status === "rejected") assert.fail(`requisição rejeitada: ${String(outcome.reason)}`);
    return outcome.value;
  }

  /** Espera a sessão externa entrar na fila de lock (o pedido dela ainda não foi atendido). */
  async function esperarFila(pidE: number): Promise<void> {
    const limite = Date.now() + 10_000;
    for (;;) {
      const { n } = await um<{ n: number }>("SELECT count(*)::int AS n FROM pg_locks WHERE pid = $1::int AND granted = false", pidE);
      if (n >= 1) return;
      if (Date.now() > limite) assert.fail(`pid ${pidE} não entrou na fila de lock em 10s`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  /**
   * Sessão externa (conexão crua, papel admin) que pede LOCK TABLE … ACCESS EXCLUSIVE e, com o
   * corpo, decide quando comete. Falhou antes de cometer: cancela o pedido por OUTRA conexão antes
   * do ROLLBACK — um ROLLBACK na mesma conexão ficaria na fila atrás do próprio LOCK bloqueado.
   */
  async function comTravaExterna<T>(
    tabela: "financial_accounts" | "financial_period_closes",
    corpo: (ctx: { readonly pid: number; readonly lock: Promise<unknown>; query(sql: string, values?: unknown[]): Promise<any> }) => Promise<T>,
  ): Promise<T> {
    const { Client } = await import("pg");
    const externa = new Client({ connectionString: withApplicationName(adminUrl!, `${applicationName}-externa`) });
    await externa.connect();
    let comprometido = false;
    let pid = 0;
    try {
      const { rows } = await externa.query("SELECT pg_backend_pid()::int AS pid");
      pid = rows[0]!.pid as number;
      await externa.query("BEGIN");
      const lock = externa.query(`LOCK TABLE ${tabela} IN ACCESS EXCLUSIVE MODE`).then(() => undefined, () => undefined);
      await esperarFila(pid);
      const resultado = await corpo({ pid, lock, query: (sql, values) => externa.query(sql, values) });
      comprometido = true;
      return resultado;
    } finally {
      if (!comprometido) {
        await admin.$queryRawUnsafe("SELECT pg_cancel_backend($1::int)", pid).catch(() => undefined);
        await externa.query("ROLLBACK").catch(() => undefined);
      }
      await externa.end();
    }
  }

  /**
   * Portão: gatilho de TESTE que prende o escritor em `pg_advisory_xact_lock(K)` no AFTER INSERT de
   * financial_entries — o INSERT já aconteceu (a linha já está no índice único, ainda não cometida)
   * e a transação segue aberta até `soltar()`. Com `derrubarOPrimeiro`, a primeira transação a passar do portão falha
   * (P0001) e o banco a desfaz; a sequência que a identifica não volta no rollback.
   */
  async function comPortao(
    tenantId: string,
    corpo: (key: string, soltar: () => Promise<void>) => Promise<void>,
    opcoes: { readonly derrubarOPrimeiro?: boolean } = {},
  ): Promise<void> {
    const { Client } = await import("pg");
    const nome = `zz_avulso_portao_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const key = `avulso-reenvio-${tenantId}-${nome}`;
    const portao = new Client({ connectionString: withApplicationName(adminUrl!, `${applicationName}-portao`) });
    await portao.connect();
    await portao.query("SELECT pg_advisory_lock(hashtext($1))", [key]);
    let preso = true;
    const soltar = async () => {
      if (!preso) return;
      preso = false;
      await portao.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
    };
    let erro: unknown;
    try {
      if (opcoes.derrubarOPrimeiro) await runHarnessDdl(admin, `CREATE SEQUENCE ${nome}_s`);
      const queda = opcoes.derrubarOPrimeiro ? `IF nextval('${nome}_s') = 1 THEN RAISE EXCEPTION 'primeiro derrubado' USING ERRCODE = 'P0001'; END IF;` : "";
      await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN PERFORM pg_advisory_xact_lock(hashtext('${key}')); ${queda} RETURN NEW; END $f$`);
      await runHarnessDdl(admin, `CREATE TRIGGER ${nome} AFTER INSERT ON financial_entries FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION ${nome}()`);
      await corpo(key, soltar);
    } catch (error) {
      erro = error;
    } finally {
      await soltar();
      await portao.end();
      await dropHarnessObjects(admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON financial_entries`, `DROP FUNCTION IF EXISTS ${nome}()`, `DROP SEQUENCE IF EXISTS ${nome}_s`]);
    }
    if (erro !== undefined) throw erro;
  }

  /**
   * Conflito injetado: gatilho de TESTE que aborta as primeiras `vezes` tentativas de INSERT com o
   * SQLSTATE `codigo`. A sequência conta tentativas e NÃO volta no rollback.
   */
  async function comConflito(tenantId: string, codigo: string, vezes: number, corpo: () => Promise<void>): Promise<number> {
    const nome = `zz_avulso_conflito_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    let erro: unknown;
    let tentativas = 0;
    try {
      await runHarnessDdl(admin, `CREATE SEQUENCE ${nome}_s`);
      await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN IF nextval('${nome}_s') <= ${vezes} THEN RAISE EXCEPTION 'conflito injetado' USING ERRCODE = '${codigo}'; END IF; RETURN NEW; END $f$`);
      await runHarnessDdl(admin, `CREATE TRIGGER ${nome} AFTER INSERT ON financial_entries FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION ${nome}()`);
      await corpo();
      tentativas = (await um<{ n: number }>(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS n FROM ${nome}_s`)).n;
    } catch (error) {
      erro = error;
    } finally {
      await dropHarnessObjects(admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON financial_entries`, `DROP FUNCTION IF EXISTS ${nome}()`, `DROP SEQUENCE IF EXISTS ${nome}_s`]);
    }
    if (erro !== undefined) throw erro;
    return tentativas;
  }

  test("papel efêmero: NOSUPERUSER e NOBYPASSRLS — a RLS vale para o runtime da suíte", async () => {
    const [atual] = await runtime.prisma.$queryRawUnsafe("SELECT current_user AS u");
    assert.equal(atual.u, ephemeral.roleName);
    assert.deepEqual(await um("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", ephemeral.roleName), { rolsuper: false, rolbypassrls: false });
  });

  test("T-01 · CA-01: primeiro envio 201; reenvio com a mesma chave 200 replayed, mesmo id, uma linha, UMA auditoria (M-11)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const r1 = await o.avulso(accountId, chave);
    assert.equal(r1.status, 201, JSON.stringify(r1));
    assert.notEqual(r1.replayed, true, "o primeiro envio não é replay");
    const r2 = await o.avulso(accountId, chave);
    assert.deepEqual(
      { status: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId), saldo: await o.saldo(accountId), auditorias: await auditsCriados(o.tenantId) },
      { status: 200, replayed: true, mesmo: true, linhas: 1, saldo: 1005, auditorias: 1 },
    );
  });

  test("T-02 · CA-01/E-02: conta inativada DEPOIS do primeiro envio → reenvio 200 replayed, não 422 (M-04)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const r1 = await o.avulso(accountId, chave);
    assert.equal(r1.status, 201, JSON.stringify(r1));
    await admin.$executeRawUnsafe("UPDATE financial_accounts SET is_active = false WHERE id = $1::uuid", accountId);
    const r2 = await o.avulso(accountId, chave);
    assert.deepEqual(
      { status: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId) },
      { status: 200, replayed: true, mesmo: true, linhas: 1 },
      "a chave é relida em QUALQUER recusa do domínio: sem isso o 422 escapa (M-04)",
    );
  });

  test("T-02 · CA-01/E-02: período fechado DEPOIS do primeiro envio → reenvio 200 replayed, não 422 (M-04)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const corpo = { occurred_at: "2026-05-15T10:00:00-03:00" };
    const r1 = await o.avulso(accountId, chave, corpo);
    assert.equal(r1.status, 201, JSON.stringify(r1));
    await admin.financialPeriodClose.create({ data: { tenant_id: o.tenantId, period: "2026-05", status: "closed", closed_at: new Date(), closed_by: o.userId } });
    const r2 = await o.avulso(accountId, chave, corpo);
    assert.deepEqual(
      { status: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId) },
      { status: 200, replayed: true, mesmo: true, linhas: 1 },
      "mês fechado entre o envio e o reenvio não pode virar 422 para quem só repete (M-04)",
    );
  });

  test("T-03 · CA-01: corrida no índice único — r2 preso atrás do r1; soltou, r1 201 e r2 200 replayed (M-01, M-05)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    await comPortao(o.tenantId, async (key, soltar) => {
      const primeiro = captureSettled(o.avulso(accountId, chave));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "r1 no portão depois do INSERT" });
      const pid = await pidNoPortao(key);
      const segundo = captureSettled(o.avulso(accountId, chave));
      const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: segundo, label: "r2 atrás do r1 no índice único" });
      assert.match(espera, /^bloqueado/, "sem o índice ÚNICO do avulso (M-01) r2 não prende no índice e duplica; sem a releitura (M-05) o 409 escapa");
      await soltar();
      const [r1, r2] = [valor(await primeiro), valor(await segundo)];
      assert.deepEqual(
        { r1: r1.status, r2: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId) },
        { r1: 201, r2: 200, replayed: true, mesmo: true, linhas: 1 },
      );
    });
  });

  test("T-04 · CA-01: o primeiro desfez, o segundo grava — r2 já esperava no índice quando r1 foi derrubado", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    await comPortao(o.tenantId, async (key, soltar) => {
      const primeiro = captureSettled(o.avulso(accountId, chave));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "r1 no portão depois do INSERT" });
      const pid = await pidNoPortao(key);
      const segundo = captureSettled(o.avulso(accountId, chave));
      const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: segundo, label: "r2 atrás do r1 no índice único" });
      assert.match(espera, /^bloqueado/, "o segundo tem de esperar o primeiro, não concluir antes");
      await soltar();
      const [r1, r2] = [valor(await primeiro), valor(await segundo)];
      const [linha] = await admin.$queryRawUnsafe("SELECT id::text FROM financial_entries WHERE account_id = $1::uuid", accountId);
      assert.deepEqual(
        { r1: r1.status, motivo: r1.reason, r2: r2.status, replayed: r2.replayed, linhas: await lancamentos(accountId), gravada: linha.id === r2.data?.id },
        // r1 não teve resposta de negócio: 500 ("não deu para confirmar"), nunca o 400 que manda recomeçar.
        { r1: 500, motivo: "unknown_error", r2: 201, replayed: null, linhas: 1, gravada: true },
      );
      const r3 = await o.avulso(accountId, chave);
      assert.deepEqual({ status: r3.status, mesmo: r3.data?.id === r2.data?.id, linhas: await lancamentos(accountId) }, { status: 200, mesmo: true, linhas: 1 });
    }, { derrubarOPrimeiro: true });
  });

  test("T-05 · CA-02: mesma chave com dado diferente → 409 client_action_conflict opaco, nada gravado (M-07, M-09)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const conta2 = await o.conta();
    const chave = randomUUID();
    const base = await o.avulso(accountId, chave);
    assert.equal(base.status, 201, JSON.stringify(base));
    const variantes: Array<[string, () => Promise<Resposta>]> = [
      ["amount", () => o.avulso(accountId, chave, { amount: 9.99 })],
      ["description", () => o.avulso(accountId, chave, { description: "outra descrição" })],
      ["occurred_at", () => o.avulso(accountId, chave, { occurred_at: "2026-05-15T10:00:00-03:00" })],
      ["payment_method", () => o.avulso(accountId, chave, { payment_method: "cash" })],
      ["account_id", () => o.avulso(conta2, chave)],
      ["direction", () => o.avulso(accountId, chave, { direction: "out" })],
      ["category", () => o.avulso(accountId, chave, { category: "outra categoria" })],
      ["financial_category_id", () => o.avulso(accountId, chave, { financial_category_id: "11111111-2222-4333-8444-555555555555" })],
    ];
    for (const [nome, enviar] of variantes) {
      const r = await enviar();
      assert.deepEqual(
        { status: r.status, reason: r.reason, details: r.details },
        { status: 409, reason: "client_action_conflict", details: null },
        `variante ${nome}: chave igual com dado diferente é conflito opaco, nunca replay nem sobrescrita`,
      );
    }
    const moeda = await o.avulso(accountId, chave, { currency: "USD" });
    assert.deepEqual({ status: moeda.status, reason: moeda.reason }, { status: 422, reason: "currency_mismatch" }, "moeda diferente é recusada como na criação");
    assert.deepEqual({ linhas: await lancamentos(accountId), outra: await lancamentos(conta2) }, { linhas: 1, outra: 0 });
  });

  test("T-05 · CA-02: corrida com dados diferentes — r2 preso no índice; soltou, r1 201 e r2 409 (nunca replay de dados alheios)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    await comPortao(o.tenantId, async (key, soltar) => {
      const primeiro = captureSettled(o.avulso(accountId, chave, { amount: 11 }));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "r1 no portão depois do INSERT" });
      const pid = await pidNoPortao(key);
      const segundo = captureSettled(o.avulso(accountId, chave, { amount: 22 }));
      const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: segundo, label: "r2 no índice único" });
      assert.match(espera, /^bloqueado/);
      await soltar();
      const [r1, r2] = [valor(await primeiro), valor(await segundo)];
      assert.deepEqual(
        { r1: r1.status, r2: r2.status, reason: r2.reason, details: r2.details },
        { r1: 201, r2: 409, reason: "client_action_conflict", details: null },
      );
    });
  });

  test("T-06 · CA-02: outro usuário com a mesma chave e os mesmos dados → 409 (o replay é do ator, M-08)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const r1 = await o.avulso(accountId, chave);
    assert.equal(r1.status, 201, JSON.stringify(r1));
    const outro = await admin.user.create({ data: { tenant_id: o.tenantId, name: "Segundo Usuário", email: `avulso-2-${randomUUID()}@example.com` } });
    const r = await o.avulso(accountId, chave, undefined, { userId: outro.id as string });
    assert.deepEqual(
      { status: r.status, reason: r.reason, details: r.details, linhas: await lancamentos(accountId) },
      { status: 409, reason: "client_action_conflict", details: null, linhas: 1 },
      "sem a comparação de autoria (M-08) o segundo usuário receberia o replay do primeiro",
    );
  });

  test("T-06 · C-06: o pátio entra na comparação, e quem perdeu o acesso a ele recebe a mesma recusa opaca", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, o.tenantId);
    const patio = async () => (await admin.yard.create({ data: { tenant_id: o.tenantId, branch_id: branchId, name: `Pátio ${randomUUID()}`, address: "Rua do teste" } })).id as string;
    const [a, b] = [await patio(), await patio()];
    for (const yardId of [a, b]) await admin.financialAccountYard.create({ data: { tenant_id: o.tenantId, account_id: accountId, yard_id: yardId } });
    const chave = randomUUID();
    const r1 = await o.avulso(accountId, chave, { yard_id: a });
    assert.equal(r1.status, 201, JSON.stringify(r1));
    const igual = await o.avulso(accountId, chave, { yard_id: a });
    assert.deepEqual([igual.status, igual.replayed, igual.data?.id], [200, true, r1.data.id]);
    const recusa = { status: 409, reason: "client_action_conflict", details: null, data: null };
    const visto = (r: Resposta) => ({ status: r.status, reason: r.reason, details: r.details, data: r.data });
    assert.deepEqual(visto(await o.avulso(accountId, chave, { yard_id: b })), recusa, "o mesmo pedido em outro pátio não é repetição");
    await admin.userAccessScope.deleteMany({ where: { tenant_id: o.tenantId, user_id: o.userId } });
    await admin.userAccessScope.create({ data: { tenant_id: o.tenantId, user_id: o.userId, scope_type: "YARD", yard_id: b, created_by: o.userId, updated_by: o.userId } });
    assert.deepEqual(visto(await o.avulso(accountId, chave, { yard_id: a })), recusa, "o lançamento do pátio que a pessoa não alcança mais não volta");
    assert.equal(await lancamentos(accountId), 1);
  });

  test("T-06 · CA-02: a chave é por organização — a mesma chave na organização B grava, e B não lê o lançamento de A", async () => {
    const a = await semear();
    const b = await semear();
    const contaA = await a.conta();
    const contaB = await b.conta();
    const chave = randomUUID();
    const ra = await a.avulso(contaA, chave);
    assert.equal(ra.status, 201, JSON.stringify(ra));
    const rb = await b.avulso(contaB, chave);
    assert.equal(rb.status, 201, `a chave é por organização: ${JSON.stringify(rb)}`);
    const leitura = await b.chamar("GET", `/financial-entries/${ra.data.id}`);
    assert.equal(leitura.status, 404, "a organização B não lê o lançamento da organização A");
  });

  test("T-06 · CA-03: a mesma chave em duas baixas de títulos e num avulso coexiste — o índice é só do avulso (M-02)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const t1 = await o.titulo(100);
    const t2 = await o.titulo(100);
    const b1 = await o.baixa(t1, accountId, 100, chave);
    const b2 = await o.baixa(t2, accountId, 100, chave);
    const av = await o.avulso(accountId, chave);
    assert.deepEqual(
      { b1: b1.status, b2: b2.status, av: av.status },
      { b1: 201, b2: 201, av: 201 },
      "o índice parcial do avulso (title_id IS NULL) não alcança a baixa, que tem o próprio índice único",
    );
  });

  test("T-07 · CA-03: caracterização — excluir libera a chave; envio sem chave nunca é replay (M-03)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const r1 = await o.avulso(accountId, chave);
    assert.equal(r1.status, 201, JSON.stringify(r1));
    const apagar = await o.chamar("DELETE", `/financial-entries/${r1.data.id}`);
    assert.equal(apagar.status, 200, JSON.stringify(apagar));
    const r2 = await o.avulso(accountId, chave);
    assert.equal(r2.status, 201, `deleted_at tira a linha do índice parcial: a chave volta a valer (M-03): ${JSON.stringify(r2)}`);
    assert.notEqual(r2.data.id, r1.data.id);
    assert.equal(await lancamentos(accountId), 1, "só o segundo lançamento está ativo");
    const s1 = await o.avulso(accountId);
    const s2 = await o.avulso(accountId);
    assert.deepEqual(
      { s1: s1.status, s2: s2.status, nenhumReplayed: s1.replayed !== true && s2.replayed !== true, linhas: await lancamentos(accountId) },
      { s1: 201, s2: 201, nenhumReplayed: true, linhas: 3 },
      "sem chave não há idempotência: dois envios, dois lançamentos",
    );
  });

  test("T-07 · CA-01: lançamento ESTORNADO entre os dois envios → reenvio devolve o original, sem dinheiro novo", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const r1 = await o.avulso(accountId, chave);
    assert.equal(r1.status, 201, JSON.stringify(r1));
    const estorno = await o.chamar("POST", `/financial-entries/${r1.data.id}/reverse`, {});
    assert.equal(estorno.status, 201, JSON.stringify(estorno));
    const r2 = await o.avulso(accountId, chave);
    assert.deepEqual(
      { status: r2.status, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId), saldo: await o.saldo(accountId) },
      { status: 200, mesmo: true, linhas: 2, saldo: 1000 },
      "o original continua ativo e com a chave; só ele e o contra-lançamento existem",
    );
  });

  test("T-08 · CA-01: deadlock (40P01) repete automaticamente; o reenvio depois devolve o vencedor em replay", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    const tentativas = await comConflito(o.tenantId, "40P01", 1, async () => {
      const r1 = await o.avulso(accountId, chave);
      assert.equal(r1.status, 201, JSON.stringify(r1));
      assert.equal(await lancamentos(accountId), 1);
      const r2 = await o.avulso(accountId, chave);
      assert.deepEqual(
        { status: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId) },
        { status: 200, replayed: true, mesmo: true, linhas: 1 },
      );
    });
    assert.equal(tentativas, 2, "a repetição automática do deadlock já existe no ramo base");
  });

  test("T-13 A · CA-01/E-02: conta inativada por sessão externa ENTRE o r1 e o r2 → r1 201 e r2 200 replayed (M-16)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    let segundo: Promise<SettledOutcome<Resposta>> | undefined;
    await comPortao(o.tenantId, async (key, soltar) => {
      const primeiro = captureSettled(o.avulso(accountId, chave));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "r1 no portão depois do INSERT" });
      await comTravaExterna("financial_accounts", async (e) => {
        // r1 preso no portão segura FOR SHARE na linha da conta; o ACCESS EXCLUSIVE da sessão
        // externa entra na fila; o FOR SHARE do r2 (reserveAccount) entra atrás da externa.
        segundo = captureSettled(o.avulso(accountId, chave));
        const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: e.pid, loser: segundo, label: "r2 atrás da sessão externa na conta" });
        assert.match(espera, /^bloqueado/, "r2 tem de estar na fila da conta ANTES de a conta mudar, senão a corrida não é a corrida");
        await soltar(); // r1 comete 201; a externa recebe o ACCESS EXCLUSIVE
        await e.lock;
        await e.query("UPDATE financial_accounts SET is_active = false WHERE id = $1::uuid", [accountId]);
        await e.query("COMMIT");
      });
      // r2 retoma por EvalPlanQual, vê is_active=false → 422 account_inactive → o domínio relê a
      // chave e devolve o lançamento do r1. Sem o E-02 (M-16: `throw error`), o 422 escapa.
      const [r1, r2] = [valor(await primeiro), valor(await segundo!)];
      assert.deepEqual(
        { r1: r1.status, r2: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId) },
        { r1: 201, r2: 200, replayed: true, mesmo: true, linhas: 1 },
      );
    });
  });

  test("T-13 A2 · caracterização: conta já inativa ANTES do envio → 422 account_inactive, nada gravado", async () => {
    const o = await semear();
    const accountId = await o.conta();
    await admin.$executeRawUnsafe("UPDATE financial_accounts SET is_active = false WHERE id = $1::uuid", accountId);
    const r = await o.avulso(accountId, randomUUID());
    assert.deepEqual(
      { status: r.status, reason: r.reason, linhas: await lancamentos(accountId) },
      { status: 422, reason: "account_inactive", linhas: 0 },
    );
  });

  test("T-13 B · CA-01/E-02: período fechado por sessão externa ENTRE o r1 e o r2 → r1 201 e r2 200 replayed (M-16)", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const chave = randomUUID();
    let segundo: Promise<SettledOutcome<Resposta>> | undefined;
    await comPortao(o.tenantId, async (key, soltar) => {
      const primeiro = captureSettled(o.avulso(accountId, chave));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "r1 no portão depois do INSERT" });
      await comTravaExterna("financial_period_closes", async (e) => {
        // r1 (ainda aberto) segura ACCESS SHARE na leitura do período; a externa entra na fila com
        // o ACCESS EXCLUSIVE; a leitura de período do r2 entra atrás da externa.
        segundo = captureSettled(o.avulso(accountId, chave));
        const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: e.pid, loser: segundo, label: "r2 atrás da sessão externa no período" });
        assert.match(espera, /^bloqueado/);
        await soltar(); // r1 comete 201; a externa recebe o ACCESS EXCLUSIVE
        await e.lock;
        await e.query(
          "INSERT INTO financial_period_closes (tenant_id, period, status, closed_at) VALUES ($1::uuid, to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM'), 'closed', now())",
          [o.tenantId],
        );
        await e.query("COMMIT");
      });
      // O motivo intermediário do r2 varia com o instantâneo (422 period_closed na releitura dentro
      // da transação, ou P2002 → duplicate_payment no INSERT): a perna cobra SÓ o estado final.
      // Sem o E-02 (M-16), qualquer um dos dois caminhos deixaria o erro escapar em vez de replay.
      const [r1, r2] = [valor(await primeiro), valor(await segundo!)];
      assert.deepEqual(
        { r1: r1.status, r2: r2.status, replayed: r2.replayed, mesmo: r2.data?.id === r1.data?.id, linhas: await lancamentos(accountId) },
        { r1: 201, r2: 200, replayed: true, mesmo: true, linhas: 1 },
      );
    });
  });

  test("T-13 B2 · caracterização: período corrente já fechado ANTES do envio → 422 period_closed, nada gravado", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const periodo = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(new Date());
    await admin.financialPeriodClose.create({ data: { tenant_id: o.tenantId, period: periodo, status: "closed", closed_at: new Date(), closed_by: o.userId } });
    const r = await o.avulso(accountId, randomUUID());
    assert.deepEqual(
      { status: r.status, reason: r.reason, linhas: await lancamentos(accountId) },
      { status: 422, reason: "period_closed", linhas: 0 },
    );
  });
}
