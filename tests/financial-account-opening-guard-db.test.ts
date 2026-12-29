import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  dropHarnessObjects,
  expectRejected,
  runHarnessDdl,
  waitForOwnAdvisoryWaiters,
  waitForOwnBlockedOrSettled,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-04 · F2 — guarda do saldo de abertura (R3), sob Postgres REAL e papel NOSUPERUSER NOBYPASSRLS.
//
// Regra (decisão do dono D-DONO-2112-PERGUNTAS-FINANCEIRO, itens 1 e 2): depois de QUALQUER lançamento já
// gravado na conta (ativo, estornado, estorno ou apagado logicamente), o PATCH de `opening_balance`/`currency`
// responde 422 `account_has_movements` e nada grava; a correção é por lançamento de ajuste avulso, que segue
// aceito. A serialização PATCH×create é o ROW LOCK da conta, tomado pelos dois lados (EM-M0404-A1A2-R2).
//
// Barreira determinística (nunca relógio): uma sessão-portão segura `pg_advisory_lock(K)`; um gatilho de TESTE,
// escopado à organização descartável do caso, chama `pg_advisory_xact_lock(K)` no INSERT de lançamento (T14a/b)
// ou no UPDATE da conta (T14c/d). `waitForOwnAdvisoryWaiters` prova que o primeiro escritor chegou ao portão já
// segurando a linha da conta; `waitForOwnBlockedOrSettled` com `blockedBy` = pid dele prova, pelo grafo de espera
// do próprio Postgres, que o segundo escritor está preso NA conta POR ele. O prazo das esperas só transforma
// espera sem fim em falha com diagnóstico.
// -----------------------------------------------------------------------------------------------

const adminUrl = process.env.DATABASE_URL;
const applicationName = buildApplicationName("m0404f2-opening");

function isDomainError(error: unknown, statusCode: number, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { statusCode?: unknown }).statusCode === statusCode &&
    (error as { reason?: unknown }).reason === reason
  );
}

if (!adminUrl) {
  test("guarda do saldo de abertura exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const admin: any = createPrismaClient(withApplicationName(adminUrl, `${applicationName}-adm`));
  let ephemeral: Awaited<ReturnType<typeof createEphemeralRole>>;
  let runtimeRole = "";
  let h: Awaited<ReturnType<typeof loadRuntime>>;
  const tenantIds: string[] = [];

  async function loadRuntime() {
    const [{ env }, { prisma }, accountModule, accountRepo, entryModule] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/database/prisma.js"),
      import("../src/modules/financial-accounts/financial-account.service.js"),
      import("../src/modules/financial-accounts/financial-account-prisma.repository.js"),
      import("../src/modules/financial-entries/financial-entry.service.js"),
    ]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte fixa prisma; rodar em memória seria verde-cego");
    await assertApplicationNamePropagated(prisma, applicationName);
    return {
      prisma,
      accounts: new accountModule.FinancialAccountService(new accountRepo.RlsPrismaFinancialAccountRepository(prisma)),
      entries: await entryModule.createDefaultFinancialEntryService(),
    };
  }

  test.before(async () => {
    ephemeral = await createEphemeralRole(admin, adminUrl, (url) => {
      // O runtime da aplicação (o `prisma` de src/database/prisma.ts, lido no import) passa a conectar com o
      // papel efêmero, carimbado com o application_name da suíte — é ele que as barreiras escopadas enxergam.
      process.env.DATABASE_URL = withApplicationName(url, applicationName);
      return createPrismaClient(withApplicationName(url, `${applicationName}-efemero`));
    });
    runtimeRole = ephemeral.roleName;
    h = await loadRuntime();
  });

  test.after(async () => {
    try {
      for (const tenantId of [...tenantIds]) await teardownTenant(tenantId);
    } finally {
      await h?.prisma.$disconnect();
      await ephemeral?.drop();
      await admin.$disconnect();
    }
  });

  async function teardownTenant(tenantId: string): Promise<void> {
    for (const table of ["financial_entries", "financial_titles", "financial_accounts", "audit_logs", "cloud_usage_events", "user_access_scopes", "users"]) {
      await admin.$executeRawUnsafe(`delete from ${table} where tenant_id = $1::uuid`, tenantId);
    }
    await admin.$executeRawUnsafe("delete from tenants where id = $1::uuid", tenantId);
    tenantIds.splice(tenantIds.indexOf(tenantId), 1);
  }

  async function seedTenant(tag: string) {
    const marca = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tenant = await admin.tenant.create({ data: { name: `Organização ${marca}`, slug: `m0404f2-${marca}`, modules: ["finance"] } });
    tenantIds.push(tenant.id);
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Financeiro F2", email: `m0404f2-${marca}@example.com` } });
    await concederOrganizacao(admin, tenant.id, user.id); // B-J4: dinheiro sem pátio só para quem vê a organização inteira
    const actor = {
      tenantId: tenant.id as string,
      userId: user.id as string,
      roles: ["finance"],
      permissions: ["financial_accounts:update", "financial_entries:create", "financial_receivables:read"] as never[],
    };
    async function account(name: string, openingBalance = 100): Promise<string> {
      const created = await admin.financialAccount.create({
        data: { tenant_id: tenant.id, name, kind: "cash", currency: "BRL", opening_balance: openingBalance, is_active: true },
      });
      return created.id as string;
    }
    async function title(): Promise<string> {
      const created = await admin.financialTitle.create({
        data: {
          tenant_id: tenant.id,
          direction: "receivable",
          party_type: "customer",
          party_name: `Cliente ${marca}`,
          amount: 100,
          currency: "BRL",
          issue_date: new Date(),
          due_date: new Date(),
          paid_amount: 0,
          status: "open",
          competencia: new Date().toISOString().slice(0, 7),
        },
      });
      return created.id as string;
    }
    return { tenantId: tenant.id as string, actor, account, title };
  }

  async function accountRow(accountId: string) {
    const [row] = await admin.$queryRawUnsafe(
      "select opening_balance::text as opening, currency, is_active, updated_at from financial_accounts where id = $1::uuid",
      accountId,
    );
    return row as { opening: string; currency: string; is_active: boolean; updated_at: Date };
  }

  async function entryCount(accountId: string): Promise<number> {
    const [row] = await admin.$queryRawUnsafe("select count(*)::int as n from financial_entries where account_id = $1::uuid", accountId);
    return (row as { n: number }).n;
  }

  /** O pid da sessão DA SUÍTE que espera no portão `key` — o "quem" do grafo de espera. */
  async function pidAtGate(key: string): Promise<number> {
    const rows = (await admin.$queryRaw`
      SELECT a.pid::int AS pid
      FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted = false AND l.objsubid = 1
        AND l.classid::bigint = ((hashtext(${key})::bigint >> 32) & 4294967295)
        AND l.objid::bigint = (hashtext(${key})::bigint & 4294967295)
        AND a.application_name = ${applicationName}
    `) as Array<{ pid: number }>;
    assert.equal(rows.length, 1, `exatamente uma sessão da suíte no portão ${key}`);
    return rows[0].pid;
  }

  /** Prova que o pid segura a linha da conta (row lock concedido em financial_accounts). */
  async function holdsAccountRow(pid: number): Promise<boolean> {
    const rows = (await admin.$queryRaw`
      SELECT count(*)::int AS n FROM pg_locks
      WHERE pid = ${pid}::int AND granted AND locktype = 'relation' AND relation = 'financial_accounts'::regclass AND mode = 'RowShareLock'
    `) as Array<{ n: number }>;
    return (rows[0]?.n ?? 0) > 0;
  }

  /**
   * Portão: gatilho de TESTE (só para a organização do caso) que prende o escritor em `pg_advisory_xact_lock(K)`
   * enquanto a sessão-portão segura `pg_advisory_lock(K)`. O portão é solto ANTES de o gatilho cair.
   */
  async function withGate(
    tenantId: string,
    target: "INSERT ON financial_entries" | "UPDATE ON financial_accounts",
    body: (key: string, release: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const { Client } = await import("pg");
    const name = `m0404f2_gate_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const key = `m0404f2-gate-${tenantId}-${name}`;
    const gate = new Client({ connectionString: withApplicationName(adminUrl!, `${applicationName}-portao`) });
    await gate.connect();
    await gate.query("SELECT pg_advisory_lock(hashtext($1))", [key]);
    let held = true;
    const release = async () => {
      if (!held) return;
      held = false;
      await gate.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
    };
    const table = target.split(" ON ")[1];
    await runHarnessDdl(admin, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM pg_advisory_xact_lock(hashtext('${key}')); RETURN NEW; END $f$`);
    let bodyError: unknown;
    try {
      await runHarnessDdl(admin, `CREATE TRIGGER ${name} BEFORE ${target} FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION ${name}()`);
      await body(key, release);
    } catch (error) {
      bodyError = error;
    } finally {
      await release();
      await gate.end();
      await dropHarnessObjects(admin, bodyError, [`DROP TRIGGER IF EXISTS ${name} ON ${table}`, `DROP FUNCTION IF EXISTS ${name}()`]);
    }
    if (bodyError !== undefined) throw bodyError;
    const [{ n }] = await admin.$queryRawUnsafe("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = $1", name);
    assert.equal(n, 0, `o gatilho ${name} sobrou no catálogo`);
  }

  test("setup: o runtime roda sob papel NOSUPERUSER NOBYPASSRLS", async () => {
    const posture = await admin.$queryRawUnsafe("select rolsuper, rolbypassrls from pg_roles where rolname = $1", runtimeRole);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const [current] = await h.prisma.$queryRawUnsafe<Array<{ u: string }>>("select current_user as u");
    assert.equal(current.u, runtimeRole, "o prisma da aplicação conecta com o papel efêmero");
  });

  test("T15-db erro não grava: lançamento ativo → PATCH de abertura 422 e nada muda", async () => {
    const s = await seedTenant("t15");
    const accountId = await s.account("Ativa T15");
    await h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" });
    const before = await accountRow(accountId);
    for (const body of [{ opening_balance: 200 }, { currency: "BRL" }]) {
      await assert.rejects(
        () => h.accounts.update(s.actor, accountId, body),
        (error: unknown) => isDomainError(error, 422, "account_has_movements"),
      );
    }
    const after = await accountRow(accountId);
    assert.deepEqual(after, before);
    await teardownTenant(s.tenantId);
  });

  test("T15b-db lançamento apagado trava PATCH e erro não grava; outra organização não interfere", async () => {
    const s = await seedTenant("t15b");
    const accountId = await s.account("Histórico DB");
    const entry = await h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" });
    await h.entries.delete(s.actor, entry.id);
    const [row] = await admin.$queryRawUnsafe("select deleted_at from financial_entries where id = $1::uuid", entry.id);
    assert.ok((row as { deleted_at: Date | null }).deleted_at, "a linha do lançamento continua gravada, com deleted_at");
    const before = await accountRow(accountId);
    for (const body of [{ opening_balance: 200 }, { currency: "BRL" }]) {
      await assert.rejects(
        () => h.accounts.update(s.actor, accountId, body),
        (error: unknown) => isDomainError(error, 422, "account_has_movements"),
      );
    }
    assert.deepEqual(await accountRow(accountId), before);

    // Outra organização com lançamento apagado; a conta própria nunca teve lançamento → 200 (o EXISTS filtra tenant).
    const other = await seedTenant("t15b-outra");
    const otherAccount = await other.account("Outra org");
    const otherEntry = await h.entries.create(other.actor, { account_id: otherAccount, direction: "in", amount: 10, payment_method: "pix" });
    await h.entries.delete(other.actor, otherEntry.id);
    const clean = await s.account("Própria limpa");
    const updated = await h.accounts.update(s.actor, clean, { opening_balance: 300 });
    assert.equal(updated.openingBalance, 300);
    await teardownTenant(other.tenantId);
    await teardownTenant(s.tenantId);
  });

  test("T15c-db caso 1: 422 aponta o ajuste e o ajuste avulso grava 1 linha sem mexer na abertura", async () => {
    const s = await seedTenant("t15c1");
    const accountId = await s.account("Com histórico DB");
    const entry = await h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" });
    await h.entries.delete(s.actor, entry.id);
    await assert.rejects(
      () => h.accounts.update(s.actor, accountId, { opening_balance: 200 }),
      (error: unknown) =>
        isDomainError(error, 422, "account_has_movements") &&
        (error as Error).message === "Account has movements: correct the opening balance with an adjustment entry.",
    );
    const countBefore = await entryCount(accountId);
    const balanceBefore = (await h.entries.balance(s.actor, accountId)).balance;
    const adjustment = await h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 50, payment_method: "pix" });
    assert.equal(adjustment.amount, 50);
    assert.equal(await entryCount(accountId), countBefore + 1);
    assert.equal((await accountRow(accountId)).opening, "100.00");
    assert.equal((await h.entries.balance(s.actor, accountId)).balance, balanceBefore + 50);
    await teardownTenant(s.tenantId);
  });

  test("T15c-db caso 2: conta X com lançamento apagado não trava a conta Y da mesma organização", async () => {
    const s = await seedTenant("t15c2");
    const x = await s.account("X com histórico");
    const y = await s.account("Y sem histórico");
    const entry = await h.entries.create(s.actor, { account_id: x, direction: "in", amount: 10, payment_method: "pix" });
    await h.entries.delete(s.actor, entry.id);
    const updated = await h.accounts.update(s.actor, y, { opening_balance: 200 });
    assert.equal(updated.openingBalance, 200);
    assert.equal((await accountRow(y)).opening, "200.00");
    await teardownTenant(s.tenantId);
  });

  test("T14a-db create ganha a conta; PATCH perde (422, abertura intacta, 1 lançamento)", async () => {
    const s = await seedTenant("t14a");
    const accountId = await s.account("Corrida A");
    await withGate(s.tenantId, "INSERT ON financial_entries", async (key, release) => {
      const create = captureSettled(h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" }));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "create no portão do INSERT" });
      const createPid = await pidAtGate(key);
      assert.equal(await holdsAccountRow(createPid), true, "o create chega ao INSERT já com a linha da conta reservada");
      const patch = captureSettled(h.accounts.update(s.actor, accountId, { opening_balance: 200 }));
      const phase = await waitForOwnBlockedOrSettled(admin, {
        applicationName,
        blockedBy: createPid,
        loser: patch,
        queryFragment: "financial_accounts",
        label: "PATCH preso na linha da conta pelo create",
      });
      assert.match(phase, /^bloqueado: /, `o PATCH tinha de esperar a conta; veio ${phase}`);
      await release();
      assert.equal((await create).status, "fulfilled");
      const reason = expectRejected(await patch, "PATCH que perdeu a conta");
      assert.equal(isDomainError(reason, 422, "account_has_movements"), true, `perdedor: ${String((reason as Error)?.message ?? reason)}`);
    });
    assert.equal((await accountRow(accountId)).opening, "100.00");
    assert.equal(await entryCount(accountId), 1);
    await teardownTenant(s.tenantId);
  });

  test("T14b-db payTitle ganha a conta (caminho da liquidação); PATCH perde e o título fica inteiro", async () => {
    const s = await seedTenant("t14b");
    const accountId = await s.account("Corrida B");
    const titleId = await s.title();
    await withGate(s.tenantId, "INSERT ON financial_entries", async (key, release) => {
      const pay = captureSettled(h.entries.payTitle(s.actor, titleId, { account_id: accountId, amount: 100, payment_method: "pix" }));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "payTitle no portão do INSERT" });
      const payPid = await pidAtGate(key);
      assert.equal(await holdsAccountRow(payPid), true, "o payTitle chega ao INSERT já com a linha da conta reservada");
      const patch = captureSettled(h.accounts.update(s.actor, accountId, { opening_balance: 200 }));
      const phase = await waitForOwnBlockedOrSettled(admin, {
        applicationName,
        blockedBy: payPid,
        loser: patch,
        queryFragment: "financial_accounts",
        label: "PATCH preso na linha da conta pelo payTitle",
      });
      assert.match(phase, /^bloqueado: /, `o PATCH tinha de esperar a conta; veio ${phase}`);
      await release();
      assert.equal((await pay).status, "fulfilled");
      const reason = expectRejected(await patch, "PATCH que perdeu a conta para o payTitle");
      assert.equal(isDomainError(reason, 422, "account_has_movements"), true, `perdedor: ${String((reason as Error)?.message ?? reason)}`);
    });
    assert.equal((await accountRow(accountId)).opening, "100.00");
    assert.equal(await entryCount(accountId), 1);
    const [titleRow] = await admin.$queryRawUnsafe("select paid_amount::text as paid, status from financial_titles where id = $1::uuid", titleId);
    assert.deepEqual(titleRow, { paid: "100.00", status: "paid" }, "pagamento inteiro, nunca pela metade");
    await teardownTenant(s.tenantId);
  });

  test("T14c-db DELETE×create: a inativação ganha a conta; o create re-checa sob o lock e recebe 422, zero insert", async () => {
    const s = await seedTenant("t14c");
    const accountId = await s.account("Corrida C");
    await withGate(s.tenantId, "UPDATE ON financial_accounts", async (key, release) => {
      const del = captureSettled(h.accounts.delete(s.actor, accountId));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "softDelete no portão do UPDATE" });
      const delPid = await pidAtGate(key);
      const create = captureSettled(h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" }));
      const phase = await waitForOwnBlockedOrSettled(admin, {
        applicationName,
        blockedBy: delPid,
        loser: create,
        queryFragment: "financial_accounts",
        label: "create preso na linha da conta pela inativação",
      });
      assert.match(phase, /^bloqueado: /, `o create tinha de esperar a conta; veio ${phase}`);
      await release();
      assert.equal((await del).status, "fulfilled");
      const reason = expectRejected(await create, "create que perdeu a conta para a inativação");
      assert.equal(isDomainError(reason, 422, "account_inactive"), true, `perdedor: ${String((reason as Error)?.message ?? reason)}`);
    });
    assert.equal((await accountRow(accountId)).is_active, false);
    assert.equal(await entryCount(accountId), 0);
    await teardownTenant(s.tenantId);
  });

  test("T14d-db PATCH×create na ordem inversa: o PATCH ganha a conta e grava; o create espera e entra depois", async () => {
    const s = await seedTenant("t14d");
    const accountId = await s.account("Corrida D");
    await withGate(s.tenantId, "UPDATE ON financial_accounts", async (key, release) => {
      const patch = captureSettled(h.accounts.update(s.actor, accountId, { opening_balance: 200 }));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "PATCH no portão do UPDATE" });
      const patchPid = await pidAtGate(key);
      const create = captureSettled(h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" }));
      const phase = await waitForOwnBlockedOrSettled(admin, {
        applicationName,
        blockedBy: patchPid,
        loser: create,
        queryFragment: "financial_accounts",
        label: "create preso na linha da conta pelo PATCH",
      });
      assert.match(phase, /^bloqueado: /, `o create tinha de esperar a conta; veio ${phase}`);
      await release();
      assert.equal((await patch).status, "fulfilled");
      assert.equal((await create).status, "fulfilled");
    });
    assert.equal((await accountRow(accountId)).opening, "200.00");
    assert.equal(await entryCount(accountId), 1);
    assert.equal((await h.entries.balance(s.actor, accountId)).balance, 210, "saldo = abertura nova + lançamento");
    await teardownTenant(s.tenantId);
  });

  test("T14e-db create×create na mesma conta: dois lançamentos serializam no row lock e ambos entram; saldo confere", async () => {
    // Corrida de DOIS lançamentos avulsos na MESMA conta (R1/R2/R8). Cada create avulso passa
    // `reserveAccount: true` e segura o `SELECT ... FOR UPDATE` da linha da conta no create cru
    // (financial-entry-prisma.repository.ts:158). O 2º create fica preso NA CONTA até o 1º commitar;
    // os dois entram e o saldo fecha (nenhum lançamento perdido, nenhuma escrita parcial).
    const s = await seedTenant("t14e");
    const accountId = await s.account("Corrida E");
    await withGate(s.tenantId, "INSERT ON financial_entries", async (key, release) => {
      const first = captureSettled(h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 10, payment_method: "pix" }));
      await waitForOwnAdvisoryWaiters(admin, { applicationName, lockKey: key, minWaiters: 1, label: "1º create no portão do INSERT" });
      const firstPid = await pidAtGate(key);
      assert.equal(await holdsAccountRow(firstPid), true, "o 1º create chega ao INSERT já com a linha da conta reservada");
      const second = captureSettled(h.entries.create(s.actor, { account_id: accountId, direction: "in", amount: 20, payment_method: "pix" }));
      const phase = await waitForOwnBlockedOrSettled(admin, {
        applicationName,
        blockedBy: firstPid,
        loser: second,
        queryFragment: "financial_accounts",
        label: "2º create preso na linha da conta pelo 1º create",
      });
      assert.match(phase, /^bloqueado: /, `o 2º create tinha de esperar a conta; veio ${phase}`);
      await release();
      assert.equal((await first).status, "fulfilled");
      assert.equal((await second).status, "fulfilled");
    });
    assert.equal((await accountRow(accountId)).opening, "100.00");
    assert.equal(await entryCount(accountId), 2);
    assert.equal((await h.entries.balance(s.actor, accountId)).balance, 130, "saldo = abertura + 10 + 20 (nenhum lançamento perdido)");
    await teardownTenant(s.tenantId);
  });
}
