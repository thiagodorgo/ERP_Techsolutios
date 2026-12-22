import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { deriveCompetencia } from "../src/config/business-time.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  dropHarnessObjects,
  runHarnessDdl,
  waitForOwnAdvisoryWaiters,
  waitForOwnBlockedOrSettled,
  withApplicationName,
} from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-GRV-FIN-DEADLOCK-BAIXA-ESTORNO · F1 — baixa e estorno param de travar um ao outro, PELA ROTA, sob Postgres REAL e
// papel NOSUPERUSER NOBYPASSRLS.
//
// Ordem única das travas de quem grava lançamento: período → (processo → pátio → usuário) → título → cheque →
// lançamento original → conta → INSERT. A conta é reservada com FOR SHARE: dois lançamentos não esperam um pelo
// outro; quem edita ou inativa a conta (FOR UPDATE) espera os dois.
//
// Barreira determinística (nunca relógio): um gatilho de TESTE, só da organização do caso, prende o escritor num
// advisory lock; ou uma sessão externa segura a linha. Quem espera e por quem se lê no grafo do próprio Postgres
// (`pg_blocking_pids`). A repetição automática esconderia um deadlock: por isso T-01 e T-02 cobram ONDE a baixa
// espera, não só o sucesso das duas.
//
// O conflito das T-09 e T-10 é injetado por gatilho que conta tentativas numa sequência (ela não volta no rollback).
// -----------------------------------------------------------------------------------------------

const adminUrl = process.env.DATABASE_URL;
const applicationName = buildApplicationName("fin-deadlock");
const CONFLITO = "Outra pessoa movimentou este título ou esta conta ao mesmo tempo. Nada foi gravado; tente de novo.";

type Resposta = { readonly status: number; readonly reason: string | null; readonly message: string | null; readonly data: any };

if (!adminUrl) {
  test("deadlock baixa × estorno exige DATABASE_URL e PostgreSQL migrado", {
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
        "impound_manual_settlement_lines", "impound_manual_settlements", "cheques", "financial_entries", "financial_titles", "process_charges",
        "impound_outbox_events", "custody_events", "impound_processes", "yards", "branches", "jurisdiction_profiles", "financial_accounts",
        "user_access_scopes", "audit_logs", "cloud_usage_events", "users",
      ]) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
      }
    }, { timeout: 30_000 });
    await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
  }

  async function um<T = any>(sql: string, ...values: unknown[]): Promise<T> {
    const rows = await admin.$queryRawUnsafe(sql, ...values);
    assert.equal(rows.length, 1, `uma linha esperada: ${sql}`);
    return rows[0] as T;
  }

  async function semear() {
    const marca = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: `Organização ${marca}`, slug: `fin-deadlock-${marca}`, modules: ["dashboard", "finance", "impound"] } });
    const tenantId = tenant.id as string;
    tenantIds.push(tenantId);
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Financeiro", email: `fin-deadlock-${marca}@example.com` } });

    async function chamar(method: string, path: string, body?: unknown): Promise<Resposta> {
      const response = await fetch(runtime.base + path, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": "tenant_admin" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json: any = await response.json().catch(() => null);
      return { status: response.status, reason: json?.error?.reason ?? null, message: json?.error?.message ?? null, data: json?.data };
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
    const baixaFeita = async (titleId: string, accountId: string, amount: number): Promise<string> =>
      (await preparar(`/financial-titles/${titleId}/pay`, { account_id: accountId, amount, payment_method: "pix" })).id;
    const avulsoFeito = async (accountId: string): Promise<string> =>
      (await preparar("/financial-entries", { account_id: accountId, direction: "in", amount: 5, payment_method: "pix" })).id;
    async function chequeDepositado(accountId: string, titleId: string, amount = 100): Promise<string> {
      const criado = await preparar("/cheques", {
        account_id: accountId, title_id: titleId, direction: "received", amount, cheque_number: "123456", bank: "Banco", due_date: "2026-12-20",
      });
      await preparar(`/cheques/${criado.id}/deposit`, {});
      return criado.id;
    }
    async function chequeCompensado(accountId: string, titleId: string, amount = 100): Promise<string> {
      const id = await chequeDepositado(accountId, titleId, amount);
      await preparar(`/cheques/${id}/clear`, {});
      return id;
    }
    /** Processo em custódia com um débito de R$ 150,00 e o pátio com a conta cadastrada (modelo: b-leg-m03-04a-settlement-db). */
    async function processoComDebito(accountId: string): Promise<string> {
      return admin.$transaction(async (tx: any) => {
        const nova = async (sql: string, ...values: unknown[]): Promise<string> => (await tx.$queryRawUnsafe(`${sql} RETURNING id`, ...values))[0].id;
        const profileId = await nova("INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS')", tenantId, `Perfil ${randomUUID()}`);
        const branchId = await nova("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2)", tenantId, randomUUID().slice(0, 6));
        const yardId = await nova("INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, 'Pátio', 'Rua 1', $3::uuid)", tenantId, branchId, accountId);
        const processId = await nova(
          `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', now() - interval '1 hour', 1, repeat('a', 64))`,
          tenantId, profileId, yardId,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
           VALUES ($1::uuid, $2::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"IN_REMOVAL"}'::jsonb, now(), repeat('b', 64), repeat('a', 64))`,
          tenantId, processId,
        );
        await tx.$executeRawUnsafe("INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 150.00, 150.00)", tenantId, processId);
        await tx.$executeRawUnsafe(
          "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) SELECT $1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid WHERE NOT EXISTS (SELECT 1 FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid)",
          tenantId, user.id,
        );
        return processId;
      });
    }
    return { tenantId, chamar, preparar, conta, titulo, baixa, baixaFeita, avulsoFeito, chequeDepositado, chequeCompensado, processoComDebito };
  }
  type Organizacao = Awaited<ReturnType<typeof semear>>;

  /** Pago no título e o líquido da conta: num título só, com uma conta só, têm de ser iguais. */
  async function dinheiro(titleId: string, accountId: string) {
    return um<{ pago: number; liquido: number }>(
      `SELECT (SELECT paid_amount::float FROM financial_titles WHERE id = $1::uuid) AS pago,
              (SELECT coalesce(sum(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::float
               FROM financial_entries WHERE account_id = $2::uuid AND deleted_at IS NULL) AS liquido`,
      titleId, accountId,
    );
  }
  const lancamentos = async (accountId: string): Promise<number> =>
    (await um<{ n: number }>("SELECT count(*)::int AS n FROM financial_entries WHERE account_id = $1::uuid AND deleted_at IS NULL", accountId)).n;
  const cheque = (id: string) => um<{ status: string; title_id: string | null }>("SELECT status, title_id FROM cheques WHERE id = $1::uuid", id);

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

  /** A sessão DA SUÍTE presa atrás de `pid`. */
  async function presoAtrasDe(pid: number): Promise<number> {
    return (await um<{ pid: number }>("SELECT pid::int AS pid FROM pg_stat_activity WHERE application_name = $1 AND $2::int = ANY(pg_blocking_pids(pid))", applicationName, pid)).pid;
  }

  /**
   * Portão: gatilho de TESTE que prende o escritor em `pg_advisory_xact_lock(K)`. No INSERT ele é AFTER e o nome vem
   * depois do gatilho da chave estrangeira: quem para ali já prendeu a conta pela chave (KEY SHARE).
   */
  async function comPortao(
    tenantId: string,
    alvo: { readonly quando: "AFTER INSERT" | "BEFORE UPDATE"; readonly tabela: "financial_entries" | "financial_accounts"; readonly condicao?: string },
    corpo: (key: string, soltar: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const { Client } = await import("pg");
    const nome = `zz_fin_deadlock_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const key = `fin-deadlock-${tenantId}-${nome}`;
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
      await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM pg_advisory_xact_lock(hashtext('${key}')); RETURN NEW; END $f$`);
      await runHarnessDdl(admin, `CREATE TRIGGER ${nome} ${alvo.quando} ON ${alvo.tabela} FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid${alvo.condicao ? ` AND ${alvo.condicao}` : ""}) EXECUTE FUNCTION ${nome}()`);
      await corpo(key, soltar);
    } catch (error) {
      erro = error;
    } finally {
      await soltar();
      await portao.end();
      await dropHarnessObjects(admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON ${alvo.tabela}`, `DROP FUNCTION IF EXISTS ${nome}()`]);
    }
    if (erro !== undefined) throw erro;
  }

  /** Sessão externa que segura a linha até `soltar`; se o corpo falhar, solta do mesmo jeito. */
  async function segurando(sql: string, id: string, corpo: (pid: number, soltar: () => Promise<void>) => Promise<void>): Promise<void> {
    const { Client } = await import("pg");
    const externa = new Client({ connectionString: withApplicationName(adminUrl!, `${applicationName}-externa`) });
    await externa.connect();
    let aberta = true;
    const soltar = async () => {
      if (!aberta) return;
      aberta = false;
      await externa.query("ROLLBACK");
    };
    try {
      await externa.query("BEGIN");
      const { rows } = await externa.query(sql, [id]);
      assert.equal(rows.length, 1, "a linha segurada existe");
      const pid = (await externa.query("SELECT pg_backend_pid()::int AS pid")).rows[0].pid as number;
      await corpo(pid, soltar);
    } finally {
      await soltar();
      await externa.end();
    }
  }

  /** `livre` se ninguém segura a linha, ou o SQLSTATE da recusa imediata (55P03). */
  async function linhaLivre(tabela: "financial_accounts" | "financial_entries" | "financial_titles" | "cheques", id: string): Promise<string> {
    const { Client } = await import("pg");
    const sonda = new Client({ connectionString: withApplicationName(adminUrl!, `${applicationName}-sonda`) });
    await sonda.connect();
    try {
      await sonda.query("BEGIN");
      await sonda.query(`SELECT id FROM ${tabela} WHERE id = $1::uuid FOR UPDATE NOWAIT`, [id]);
      return "livre";
    } catch (error) {
      return String((error as { code?: unknown }).code);
    } finally {
      await sonda.query("ROLLBACK");
      await sonda.end();
    }
  }

  /** Conflito injetado: as `vezes` primeiras gravações da organização falham com `codigo`. Devolve quantas tentativas houve. */
  async function comConflito(
    tenantId: string,
    evento: "INSERT" | "UPDATE",
    codigo: string,
    vezes: number,
    corpo: () => Promise<void>,
  ): Promise<number> {
    const nome = `zz_fin_conflito_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    let erro: unknown;
    let tentativas = 0;
    try {
      await runHarnessDdl(admin, `CREATE SEQUENCE ${nome}_s`);
      // SECURITY DEFINER: a sequência é do dono do arnês; o papel efêmero só conta por dentro do gatilho.
      await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN IF nextval('${nome}_s') <= ${vezes} THEN RAISE EXCEPTION 'conflito injetado' USING ERRCODE = '${codigo}'; END IF; RETURN NEW; END $f$`);
      await runHarnessDdl(admin, `CREATE TRIGGER ${nome} AFTER ${evento} ON financial_entries FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION ${nome}()`);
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

  type Caso = {
    readonly accountId: string;
    readonly executar: () => Promise<Resposta>;
    /** Dinheiro no título que a porta tem de deixar. */
    readonly pago?: () => Promise<number>;
    readonly pagoEsperado?: number;
  };
  type Porta = { readonly nome: string; readonly evento: "INSERT" | "UPDATE"; readonly novos: number; readonly status: number; readonly montar: (o: Organizacao) => Promise<Caso> };

  const pagoDoTitulo = (titleId: string) => async () => (await um<{ p: number }>("SELECT paid_amount::float AS p FROM financial_titles WHERE id = $1::uuid", titleId)).p;

  /** As 7 portas de escrita de `financial_entries` (inventário do §2 do plano). */
  const PORTAS: readonly Porta[] = [
    {
      nome: "avulso", evento: "INSERT", novos: 1, status: 201,
      montar: async (o) => {
        const accountId = await o.conta();
        return { accountId, executar: () => o.chamar("POST", "/financial-entries", { account_id: accountId, direction: "in", amount: 5, payment_method: "pix" }) };
      },
    },
    {
      nome: "baixa", evento: "INSERT", novos: 1, status: 201,
      montar: async (o) => {
        const accountId = await o.conta();
        const titleId = await o.titulo(300);
        const chave = randomUUID();
        return { accountId, executar: () => o.baixa(titleId, accountId, 100, chave), pago: pagoDoTitulo(titleId), pagoEsperado: 100 };
      },
    },
    {
      nome: "estorno", evento: "INSERT", novos: 1, status: 201,
      montar: async (o) => {
        const accountId = await o.conta();
        const titleId = await o.titulo(300);
        const entryId = await o.baixaFeita(titleId, accountId, 100);
        return { accountId, executar: () => o.chamar("POST", `/financial-entries/${entryId}/reverse`, {}), pago: pagoDoTitulo(titleId), pagoEsperado: 0 };
      },
    },
    {
      nome: "compensar cheque", evento: "INSERT", novos: 1, status: 200,
      montar: async (o) => {
        const accountId = await o.conta();
        const titleId = await o.titulo(100);
        const chequeId = await o.chequeDepositado(accountId, titleId);
        return { accountId, executar: () => o.chamar("POST", `/cheques/${chequeId}/clear`, {}), pago: pagoDoTitulo(titleId), pagoEsperado: 100 };
      },
    },
    {
      nome: "devolver cheque", evento: "INSERT", novos: 1, status: 200,
      montar: async (o) => {
        const accountId = await o.conta();
        const titleId = await o.titulo(100);
        const chequeId = await o.chequeCompensado(accountId, titleId);
        return { accountId, executar: () => o.chamar("POST", `/cheques/${chequeId}/bounce`, { reason: "sem fundos" }), pago: pagoDoTitulo(titleId), pagoEsperado: 0 };
      },
    },
    {
      nome: "quitação do pátio", evento: "INSERT", novos: 1, status: 200,
      montar: async (o) => {
        const accountId = await o.conta();
        const processId = await o.processoComDebito(accountId);
        const chave = randomUUID();
        return {
          accountId,
          executar: () => o.chamar("POST", `/impound-processes/${processId}/charges/settle`, { account_id: accountId, payment_method: "cash", amount: "150.00", client_action_id: chave }),
          pago: async () => (await um<{ p: number }>(
            "SELECT coalesce(sum(t.paid_amount), 0)::float AS p FROM impound_manual_settlements s JOIN financial_titles t ON t.id = s.title_id WHERE s.process_id = $1::uuid", processId,
          )).p,
          pagoEsperado: 150,
        };
      },
    },
    {
      nome: "excluir", evento: "UPDATE", novos: -1, status: 200,
      montar: async (o) => {
        const accountId = await o.conta();
        const entryId = await o.avulsoFeito(accountId);
        return { accountId, executar: () => o.chamar("DELETE", `/financial-entries/${entryId}`) };
      },
    },
  ];

  test("setup: a aplicação roda sob papel NOSUPERUSER NOBYPASSRLS", async () => {
    const [atual] = await runtime.prisma.$queryRawUnsafe("SELECT current_user AS u");
    assert.equal(atual.u, ephemeral.roleName);
    assert.deepEqual(await um("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", ephemeral.roleName), { rolsuper: false, rolbypassrls: false });
  });

  /** O rival para no portão depois do INSERT da saída; a baixa chega e tem de esperar NO TÍTULO; solta; as duas concluem. */
  async function corridaComBaixa(o: Organizacao, titleId: string, accountId: string, rival: () => Promise<Resposta>, statusRival: number): Promise<void> {
    await comPortao(o.tenantId, { quando: "AFTER INSERT", tabela: "financial_entries", condicao: "NEW.direction = 'out'" }, async (key, soltar) => {
      const primeiro = captureSettled(rival());
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "rival no portão, depois do INSERT" });
      const pid = await pidNoPortao(key);
      const segundo = captureSettled(o.baixa(titleId, accountId, 100));
      const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: segundo, label: "baixa atrás do rival" });
      await soltar();
      const [r, b] = await Promise.all([primeiro, segundo]);
      const status = (x: typeof r) => (x.status === "fulfilled" ? `${x.value.status} ${x.value.reason ?? "ok"}` : String(x.reason));
      assert.deepEqual(
        { espera: /financial_(titles|accounts|entries)/.exec(espera)?.[0] ?? espera, rival: status(r), baixa: status(b) },
        { espera: "financial_titles", rival: `${statusRival} ok`, baixa: "201 ok" },
      );
    });
    assert.deepEqual(await dinheiro(titleId, accountId), { pago: 100, liquido: 100 });
  }

  test("T-01 baixa e estorno do mesmo título e conta terminam os dois", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const titleId = await o.titulo(300);
    const entryId = await o.baixaFeita(titleId, accountId, 100);
    await corridaComBaixa(o, titleId, accountId, () => o.chamar("POST", `/financial-entries/${entryId}/reverse`, {}), 201);
  });

  test("T-02 baixa e devolução de cheque do mesmo título e conta terminam as duas", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const titleId = await o.titulo(300);
    // O cheque só se vincula pelo saldo exato: paga 200, compensa o cheque de 100 e estorna os 200 para reabrir saldo.
    const entryId = await o.baixaFeita(titleId, accountId, 200);
    const chequeId = await o.chequeCompensado(accountId, titleId);
    await o.preparar(`/financial-entries/${entryId}/reverse`, {});
    await corridaComBaixa(o, titleId, accountId, () => o.chamar("POST", `/cheques/${chequeId}/bounce`, { reason: "sem fundos" }), 200);
    assert.equal((await cheque(chequeId)).status, "bounced");
  });

  test("T-03 parado no título, a porta não segura cheque, lançamento nem conta", async (t) => {
    const o = await semear();
    const casos = {
      estorno: async (accountId: string, titleId: string) => {
        const entryId = await o.baixaFeita(titleId, accountId, 100);
        return { outra: ["financial_entries", entryId] as const, executar: () => o.chamar("POST", `/financial-entries/${entryId}/reverse`, {}) };
      },
      compensar: async (accountId: string, titleId: string) => {
        const id = await o.chequeDepositado(accountId, titleId);
        return { outra: ["cheques", id] as const, executar: () => o.chamar("POST", `/cheques/${id}/clear`, {}) };
      },
      devolver: async (accountId: string, titleId: string) => {
        const id = await o.chequeCompensado(accountId, titleId);
        return { outra: ["cheques", id] as const, executar: () => o.chamar("POST", `/cheques/${id}/bounce`, { reason: "sem fundos" }) };
      },
    };
    for (const [nome, montar] of Object.entries(casos)) {
      await t.test(nome, async () => {
        const accountId = await o.conta();
        const titleId = await o.titulo(100);
        const caso = await montar(accountId, titleId);
        await segurando("SELECT id FROM financial_titles WHERE id = $1::uuid FOR UPDATE", titleId, async (pid, soltar) => {
          const porta = captureSettled(caso.executar());
          const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: porta, label: `${nome} parado no título` });
          assert.match(espera, /^bloqueado: /);
          const seguradas = { [caso.outra[0]]: await linhaLivre(...caso.outra), financial_accounts: await linhaLivre("financial_accounts", accountId) };
          await soltar();
          const fim = await porta;
          assert.deepEqual(seguradas, { [caso.outra[0]]: "livre", financial_accounts: "livre" });
          assert.equal(fim.status === "fulfilled" && fim.value.reason, null, JSON.stringify(fim));
        });
      });
    }
  });

  test("T-13 o estorno espera a trava de período antes de travar o título", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const titleId = await o.titulo(100);
    const entryId = await o.baixaFeita(titleId, accountId, 100);
    // A sessão externa faz o papel do fechamento do mês: segura a trava EXCLUSIVA da competência.
    const periodo = `${o.tenantId}:${deriveCompetencia(new Date())}`;
    await segurando("SELECT pg_advisory_xact_lock(hashtext($1))", periodo, async (_pid, soltar) => {
      const estorno = captureSettled(o.chamar("POST", `/financial-entries/${entryId}/reverse`, {}));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: periodo, minWaiters: 1, label: "estorno parado na trava de período" });
      const titulo = await linhaLivre("financial_titles", titleId);
      await soltar();
      const fim = await estorno;
      assert.deepEqual({ titulo, status: fim.status === "fulfilled" ? fim.value.status : fim.reason }, { titulo: "livre", status: 201 });
    });
  });

  test("T-04 dois lançamentos na mesma conta não esperam; editar e inativar esperam", async (t) => {
    const o = await semear();
    // Quem lança reserva a conta com FOR SHARE; a sessão externa faz o papel do outro lançamento em curso.
    const emCurso = "SELECT id FROM financial_accounts WHERE id = $1::uuid FOR SHARE";
    const casos: ReadonlyArray<readonly [string, string, number, (accountId: string) => Promise<Resposta>]> = [
      ["avulso conclui", "resolvido", 201, (id) => o.chamar("POST", "/financial-entries", { account_id: id, direction: "in", amount: 5, payment_method: "pix" })],
      ["editar a conta espera", "bloqueado", 200, (id) => o.chamar("PATCH", `/financial-accounts/${id}`, { name: `Conta ${randomUUID()}` })],
      ["inativar a conta espera", "bloqueado", 200, (id) => o.chamar("DELETE", `/financial-accounts/${id}`)],
    ];
    for (const [nome, esperado, status, executar] of casos) {
      await t.test(nome, async () => {
        const accountId = await o.conta();
        await segurando(emCurso, accountId, async (pid, soltar) => {
          const porta = captureSettled(executar(accountId));
          const fase = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: porta, label: nome });
          await soltar();
          const fim = await porta;
          assert.deepEqual(
            { fase: fase.split(":")[0], status: fim.status === "fulfilled" ? fim.value.status : fim.reason },
            { fase: esperado, status },
          );
        });
      });
    }
  });

  test("T-05 conta inativada na corrida recusa compensar e devolver", async (t) => {
    const o = await semear();
    for (const [nome, antes, rota] of [["compensar", "deposited", "clear"], ["devolver", "cleared", "bounce"]] as const) {
      await t.test(nome, async () => {
        const accountId = await o.conta();
        const titleId = await o.titulo(100);
        const chequeId = antes === "deposited" ? await o.chequeDepositado(accountId, titleId) : await o.chequeCompensado(accountId, titleId);
        const previo = { n: await lancamentos(accountId), dinheiro: await dinheiro(titleId, accountId) };
        await comPortao(o.tenantId, { quando: "BEFORE UPDATE", tabela: "financial_accounts" }, async (key, soltar) => {
          const inativar = captureSettled(o.chamar("DELETE", `/financial-accounts/${accountId}`));
          await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "inativação no portão do UPDATE" });
          const pid = await pidNoPortao(key);
          const porta = captureSettled(o.chamar("POST", `/cheques/${chequeId}/${rota}`, { reason: "sem fundos" }));
          await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: porta, label: `${nome} atrás da inativação` });
          await soltar();
          const [i, p] = await Promise.all([inativar, porta]);
          assert.equal(i.status === "fulfilled" && i.value.status, 200);
          assert.ok(p.status === "fulfilled");
          assert.deepEqual(
            { status: p.value.status, reason: p.value.reason, cheque: (await cheque(chequeId)).status, novos: (await lancamentos(accountId)) - previo.n },
            { status: 422, reason: "account_inactive", cheque: antes, novos: 0 },
          );
        });
        assert.deepEqual(await dinheiro(titleId, accountId), previo.dinheiro);
      });
    }
  });

  test("T-06 cheque desvinculado na corrida não compensa sem título", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const titleId = await o.titulo(100);
    const chequeId = await o.chequeDepositado(accountId, titleId);
    await segurando("SELECT id FROM financial_titles WHERE id = $1::uuid FOR UPDATE", titleId, async (pid, soltar) => {
      const compensar = captureSettled(o.chamar("POST", `/cheques/${chequeId}/clear`, {}));
      const espera = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: compensar, label: "compensar parado no título" });
      assert.match(espera, /^bloqueado: /);
      const pidCompensar = await presoAtrasDe(pid);
      const desvincular = captureSettled(o.chamar("POST", `/cheques/${chequeId}/unlink-title`, { justification: "Trocar o meio de pagamento" }));
      const fase = await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pidCompensar, loser: desvincular, label: "desvincular durante a espera" });
      await soltar();
      const [c, d] = await Promise.all([compensar, desvincular]);
      assert.ok(c.status === "fulfilled" && d.status === "fulfilled");
      assert.deepEqual(
        { fase: fase.split(":")[0], desvincular: d.value.status, compensar: c.value.status, reason: c.value.reason, lancamentos: await lancamentos(accountId), cheque: await cheque(chequeId) },
        { fase: "resolvido", desvincular: 200, compensar: 409, reason: "transition_conflict", lancamentos: 0, cheque: { status: "deposited", title_id: null } },
      );
    });
    assert.deepEqual(await dinheiro(titleId, accountId), { pago: 0, liquido: 0 });
  });

  test("T-08 estorno em conta inativa continua como hoje", async () => {
    const o = await semear();
    const accountId = await o.conta();
    const titleId = await o.titulo(100);
    const entryId = await o.baixaFeita(titleId, accountId, 100);
    assert.equal((await o.chamar("DELETE", `/financial-accounts/${accountId}`)).status, 200);
    const r = await o.chamar("POST", `/financial-entries/${entryId}/reverse`, {});
    assert.equal(r.status, 201, JSON.stringify(r));
    assert.equal(await lancamentos(accountId), 2, "a baixa e UM contra-lançamento");
    assert.deepEqual(await dinheiro(titleId, accountId), { pago: 0, liquido: 0 });
  });

  test("T-09 conflito nas 2 primeiras tentativas: cada porta conclui uma vez só", async (t) => {
    const o = await semear();
    for (const codigo of ["40P01", "40001"]) {
      for (const porta of PORTAS) {
        await t.test(`${porta.nome} · ${codigo}`, async () => {
          const caso = await porta.montar(o);
          const antes = await lancamentos(caso.accountId);
          let r: Resposta | undefined;
          const tentativas = await comConflito(o.tenantId, porta.evento, codigo, 2, async () => {
            r = await caso.executar();
          });
          assert.deepEqual(
            { status: r!.status, reason: r!.reason, tentativas, novos: (await lancamentos(caso.accountId)) - antes, pago: await caso.pago?.() },
            { status: porta.status, reason: null, tentativas: 3, novos: porta.novos, pago: caso.pagoEsperado },
          );
        });
      }
    }
  });

  test("T-10 conflito sem fim responde 409 em português e nada grava", async (t) => {
    const o = await semear();
    for (const porta of PORTAS) {
      await t.test(porta.nome, async () => {
        const caso = await porta.montar(o);
        const antes = { n: await lancamentos(caso.accountId), pago: await caso.pago?.() };
        let r: Resposta | undefined;
        const tentativas = await comConflito(o.tenantId, porta.evento, "40P01", 1_000_000, async () => {
          r = await caso.executar();
        });
        assert.deepEqual(
          { status: r!.status, reason: r!.reason, message: r!.message, tentativas, n: await lancamentos(caso.accountId), pago: await caso.pago?.() },
          { status: 409, reason: "ledger_conflict_retry", message: CONFLITO, tentativas: 3, ...antes },
        );
        // Passado o conflito, a MESMA ação (mesma chave) conclui e grava uma vez só.
        const depois = await caso.executar();
        assert.deepEqual(
          { status: depois.status, novos: (await lancamentos(caso.accountId)) - antes.n, pago: await caso.pago?.() },
          { status: porta.status, novos: porta.novos, pago: caso.pagoEsperado },
          JSON.stringify(depois),
        );
      });
    }
  });
}
