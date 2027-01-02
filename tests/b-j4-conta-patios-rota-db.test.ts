import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — PUT /api/v1/financial-accounts/:id/yards no PostgreSQL, pela rota HTTP,
// sob papel NOSUPERUSER NOBYPASSRLS. Prova o que a memória não alcança: o recorte pelo alcance EFETIVO do ator,
// a recusa de pátio de outra organização, o caixa aberto e a conta cadastrada do pátio que travam a retirada,
// a trava FOR UPDATE contra duas edições ao mesmo tempo e o caso da segunda conta do mandato: recebimento em
// conta não vinculada segue 422 account_not_linked_to_yard e passa depois do vínculo.
// Harness espelho de tests/b-j4-baixa-agrupada-caixa-db.test.ts (sem seed: organizações, papéis e concessões próprios).
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("b-j4-conta-patios");
const FULL = [
  "financial_entries:read",
  "financial_entries:create",
  "financial_entries:update",
  "financial_accounts:read",
  "screen:finance.accounts",
  "financial_accounts:update",
];

if (!connectionString) {
  test("B-J4 rota conta-pátios no PostgreSQL", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  type Db = ReturnType<typeof createPrismaClient>;
  type Reply = { status: number; body: any };
  type Actor = { tenantId: string; userId: string };
  const admin: Db = createPrismaClient(connectionString);
  let role: EphemeralRole;
  let server: Server;
  let base = "";
  const tenants: string[] = [];

  before(async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(withApplicationName(url, APP)));
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const posture = await admin.$queryRawUnsafe<unknown[]>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const [{ default: express }, entries, cash, cashOut, accounts] = await Promise.all([
      import("express"),
      import("../src/modules/financial-entries/index.js"),
      import("../src/modules/financial-cash-sessions/index.js"),
      import("../src/modules/financial-cash-sessions/cash-out.routes.js"),
      import("../src/modules/financial-accounts/index.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      const actor = JSON.parse(request.header("x-test-actor")!) as Actor;
      request.actor = { ...actor, email: "cp@example.invalid", authType: "jwt", roles: [], permissions: [] } as typeof request.actor;
      next();
    });
    app.use("/api/v1", entries.createFinancialEntryRouter());
    app.use("/api/v1", cash.createFinancialCashSessionRouter());
    app.use("/api/v1", cashOut.createCashOutRouter()); // T-CP-DB-10: correção do Financeiro (finance-reverse)
    app.use("/api/v1", accounts.createFinancialAccountRouter());
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    // Limpeza das organizações criadas: toda tabela com tenant_id, em modo réplica (há tabelas só-inserção), e a organização.
    const tables = await admin.$queryRaw<Array<{ name: string }>>`
      SELECT c.table_name AS name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
       WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid'`;
    await admin.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = ANY($1::uuid[]))", tenants);
        for (const { name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${name}" WHERE tenant_id = ANY($1::uuid[])`, tenants);
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])", tenants);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
      },
      { timeout: 60_000 },
    );
    await admin.$disconnect();
  });

  async function call(actor: Actor, method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", "x-test-actor": JSON.stringify(actor) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }
  const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason ?? reply.body?.reason];

  async function organization() {
    const slug = `cp-${randomUUID()}`;
    const tenantId = (await admin.tenant.create({ data: { name: slug, slug, modules: ["finance"] } })).id;
    tenants.push(tenantId);
    const user = async (scopes: "org" | string[], permissions = FULL, roleKey = "auditor"): Promise<Actor> => {
      const userId = (await admin.user.create({ data: { tenant_id: tenantId, name: "C", email: `${randomUUID()}@example.invalid` } })).id;
      // Papel só para o portão reconhecer um perfil: as permissões vêm por concessão individual (chave canônica —
      // fora da lista canônica cairia em role_required, lição iso997; T-CP-DB-10 usa "finance", o perfil da correção).
      const roleRow = await admin.role.create({ data: { tenant_id: tenantId, key: roleKey, name: `C ${userId}`, scope: "tenant" } }).catch(async () =>
        admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: roleKey } }),
      );
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleRow.id } });
      for (const key of permissions) {
        const permission = await ensurePermission(admin, key);
        await admin.$executeRawUnsafe(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'cp', $2::uuid, $2::uuid)`,
          tenantId, userId, permission.id,
        );
      }
      for (const yardId of scopes === "org" ? [null] : scopes) {
        await admin.userAccessScope.create({
          data: { tenant_id: tenantId, user_id: userId, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId, created_by: userId, updated_by: userId },
        });
      }
      return { tenantId, userId };
    };
    const yard = async () => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: `P ${randomUUID().slice(0, 6)}`, address: "x" } })).id;
    const account = async (yards: string[]) => {
      const { id } = await admin.financialAccount.create({
        data: { tenant_id: tenantId, name: `C ${randomUUID()}`, kind: "cash", currency: "BRL", opening_balance: 0, is_active: true },
      });
      for (const yardId of yards) await admin.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: id, yard_id: yardId } });
      return id;
    };
    const putYards = (actor: Actor, accountId: string, yardIds: readonly string[]) =>
      call(actor, "PUT", `/financial-accounts/${accountId}/yards`, { yard_ids: yardIds });
    const links = async (accountId: string): Promise<string[]> => {
      const rows = await admin.$queryRawUnsafe<Array<{ yard_id: string }>>(
        `SELECT yard_id FROM financial_account_yards WHERE tenant_id = $1::uuid AND account_id = $2::uuid ORDER BY yard_id`,
        tenantId, accountId,
      );
      return rows.map((row) => row.yard_id);
    };
    const entry = (actor: Actor, yardId: string, accountId: string) =>
      call(actor, "POST", "/financial-entries", { account_id: accountId, direction: "in", amount: 10, payment_method: "pix", yard_id: yardId });
    return { tenantId, user, yard, account, putYards, links, entry };
  }

  /** Segura uma trava numa conexão externa enquanto `body` roda, e solta no fim (ou quando `release` é chamado). */
  async function holding(lock: (tx: any) => Promise<unknown>, body: (release: () => Promise<void>) => Promise<void>): Promise<void> {
    let open!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const ready = new Promise<void>((resolve) => (locked = resolve));
    const transaction = admin.$transaction(
      async (tx) => {
        await lock(tx);
        locked();
        await gate;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    await Promise.race([ready, transaction]);
    const release = async () => {
      open();
      await transaction;
    };
    try {
      await body(release);
    } finally {
      await release();
    }
  }
  const blockedOn = (fragment: string, label: string) => waitForOwnBlockedStatement(admin, { applicationName: APP, fragment, label });

  test("T-CP-DB-01 segunda conta: recebimento em conta não vinculada dá 422 e passa depois do vínculo (mandato item 4)", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const y1 = await o.yard();
    const primeira = await o.account([y1]);
    const segunda = await o.account([]);

    // A conta cadastrada do pátio já vale como vínculo (linkedYardIdsTx); a segunda conta não tem vínculo nenhum.
    assert.deepEqual(reason(await o.entry(wide, y1, segunda)), [422, "account_not_linked_to_yard"]);
    assert.equal((await o.entry(wide, y1, primeira)).status, 201, "a conta vinculada recebe antes de qualquer edição");

    const put = await o.putYards(wide, segunda, [y1]);
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body.data.yardIds, [y1]);
    assert.equal(put.body.data.hasMoreYards, false);

    const after = await o.entry(wide, y1, segunda);
    assert.equal(after.status, 201, JSON.stringify(after.body));
    assert.deepEqual(await o.links(segunda), [y1], "o vínculo ficou gravado");
  });

  test("T-CP-DB-02 restrito só mexe nos pátios dele: fora do alcance dá 404 e o vínculo alheio sobrevive", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const [y1, y2] = [await o.yard(), await o.yard()];
    const conta = await o.account([]);
    const restrito = await o.user([y1]);

    assert.equal((await o.putYards(wide, conta, [y1, y2])).status, 200);

    // Leitura recortada com a conta servindo os dois pátios: restrito vê [y1] com sinal; wide vê os dois.
    const detailAntes = await call(restrito, "GET", `/financial-accounts/${conta}`);
    assert.equal(detailAntes.status, 200, JSON.stringify(detailAntes.body));
    assert.deepEqual([detailAntes.body.data.yardIds, detailAntes.body.data.hasMoreYards], [[y1], true]);
    const listAntes = await call(restrito, "GET", "/financial-accounts");
    assert.equal(listAntes.status, 200, JSON.stringify(listAntes.body));
    const item = listAntes.body.items.find((row: { id: string }) => row.id === conta);
    assert.deepEqual([item.yardIds, item.hasMoreYards], [[y1], true]);

    // Pedir pátio fora do alcance: o mesmo 404 do inexistente (convenção do assertUsable), sem gravar nada.
    assert.deepEqual(reason(await o.putYards(restrito, conta, [y2])), [404, "yard_not_found"]);
    assert.deepEqual(reason(await o.putYards(restrito, conta, [randomUUID()])), [404, "yard_not_found"]);
    assert.deepEqual(await o.links(conta), [y1, y2].sort());

    // Substituição restrita: [] tira só o pátio dele; o vínculo de y2 (fora do alcance) fica intacto.
    const limpou = await o.putYards(restrito, conta.toUpperCase(), []);
    assert.equal(limpou.status, 200, JSON.stringify(limpou.body));
    assert.equal(limpou.body.data.id, conta);
    assert.deepEqual(limpou.body.data.yardIds, [], "o recorte da resposta mostra só o que ele alcança");
    assert.equal(limpou.body.data.hasMoreYards, true, "y2 segue vinculado fora do alcance dele");
    assert.deepEqual(await o.links(conta), [y2], "o vínculo fora do alcance sobreviveu");

    // Depois da retirada a conta já não serve a y1: para o restrito ela volta a ser 404 (§4.5-1); wide vê [y2].
    assert.deepEqual(reason(await call(restrito, "GET", `/financial-accounts/${conta}`)), [404, "account_not_found"]);
    const detailWide = await call(wide, "GET", `/financial-accounts/${conta}`);
    assert.equal(detailWide.status, 200, JSON.stringify(detailWide.body));
    assert.deepEqual([detailWide.body.data.yardIds, detailWide.body.data.hasMoreYards], [[y2], false]);
  });

  test("T-CP-DB-03 [isolamento] conta de outra organização → 404 account_not_found; pátio de outra organização → 404 yard_not_found, nada grava", async () => {
    const [a, b] = [await organization(), await organization()];
    const wideA = await a.user("org");
    const wideB = await b.user("org");
    const yA = await a.yard();
    const yB = await b.yard();
    const contaA = await a.account([]);
    const contaB = await b.account([]);

    assert.deepEqual(reason(await b.putYards(wideB, contaA, [yB])), [404, "account_not_found"]);
    assert.deepEqual(await a.links(contaA), [], "a tentativa de B não gravou nada em A");
    assert.deepEqual(reason(await call(wideB, "GET", `/financial-accounts/${contaA}`)), [404, "account_not_found"]);

    assert.deepEqual(reason(await b.putYards(wideB, contaB, [yA])), [404, "yard_not_found"]);
    assert.deepEqual(await b.links(contaB), [], "pátio alheio não entra");
    // O ator de A segue dono da própria conta: o vínculo pedido por ele entra.
    assert.equal((await a.putYards(wideA, contaA, [yA])).status, 200);
    assert.deepEqual(await a.links(contaA), [yA]);
  });

  test("T-CP-DB-04 retirar pátio com caixa aberto naquela conta → 409 cash_session_open; depois do fechamento, sai", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const y1 = await o.yard();
    const conta = await o.account([y1]);

    const caixa = await call(wide, "POST", "/financial-cash-sessions/open", { yard_id: y1, account_id: conta, opening_amount: 0 });
    assert.equal(caixa.status, 201, JSON.stringify(caixa.body));

    const recusado = await o.putYards(wide, conta, []);
    assert.deepEqual(reason(recusado), [409, "cash_session_open"]);
    assert.deepEqual(await o.links(conta), [y1], "a recusa não gravou nada");

    // Fecha o caixa por SQL (espelho de b-j4-baixa-agrupada-caixa-db.test.ts:510) e a retirada passa.
    await admin.$executeRawUnsafe(
      `UPDATE financial_cash_sessions SET status = 'closed', closed_by = $2::uuid, closed_at = now(), expected_amount = 0, counted_amount = 0, difference_amount = 0 WHERE tenant_id = $1::uuid AND id = $3::uuid`,
      o.tenantId, wide.userId, caixa.body.data.id,
    );
    const liberado = await o.putYards(wide, conta, []);
    assert.equal(liberado.status, 200, JSON.stringify(liberado.body));
    assert.deepEqual(await o.links(conta), []);
  });

  test("T-CP-DB-05 retirar pátio cuja conta cadastrada é a própria conta → 409 yard_receiving_account_linked", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const y1 = await o.yard();
    const conta = await o.account([y1]);
    await admin.yard.update({ where: { id: y1 }, data: { financial_account_id: conta } });

    // O cadastro mantém o vínculo mesmo sem a linha N:N: retirar por aqui não desvincularia (plano cala → recusa clara).
    const recusado = await o.putYards(wide, conta, []);
    assert.deepEqual(reason(recusado), [409, "yard_receiving_account_linked"]);
    assert.deepEqual(await o.links(conta), [y1], "a recusa não gravou nada");

    // Trocando a conta cadastrada do pátio, a linha N:N sai normalmente.
    await admin.yard.update({ where: { id: y1 }, data: { financial_account_id: null } });
    const liberado = await o.putYards(wide, conta, []);
    assert.equal(liberado.status, 200, JSON.stringify(liberado.body));
    assert.deepEqual(await o.links(conta), []);
  });

  test("T-CP-DB-06 leitura traz os vínculos efetivos (N:N ∪ cadastro) recortados pelo alcance, com sinal de que há outros", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const [y1, y2] = [await o.yard(), await o.yard()];
    const conta = await o.account([]);
    await admin.yard.update({ where: { id: y1 }, data: { financial_account_id: conta } }); // cadastro = vínculo efetivo
    assert.equal((await o.putYards(wide, conta, [y2])).status, 200); // N:N = {y2}

    const detailWide = await call(wide, "GET", `/financial-accounts/${conta}`);
    assert.deepEqual(detailWide.body.data.yardIds, [y1, y2].sort(), "cadastro ∪ N:N para quem vê a organização");
    assert.equal(detailWide.body.data.hasMoreYards, false);

    const restrito = await o.user([y2]);
    const detailRestrito = await call(restrito, "GET", `/financial-accounts/${conta}`);
    assert.equal(detailRestrito.status, 200, JSON.stringify(detailRestrito.body));
    assert.deepEqual([detailRestrito.body.data.yardIds, detailRestrito.body.data.hasMoreYards], [[y2], true]);
  });

  test("T-CP-DB-08 [escalada] restrito NÃO vincula conta que não alcança ao próprio pátio (404, nada grava)", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const [y1, y2] = [await o.yard(), await o.yard()];
    const alheia = await o.account([y2]); // só serve a y2
    const restrito = await o.user([y1]);

    // Sem a guarda de alcançabilidade, o PUT ligaria a conta a y1 e o restrito passaria a lê-la (§4.5-1).
    assert.deepEqual(reason(await o.putYards(restrito, alheia, [y1, y2])), [404, "account_not_found"]);
    assert.deepEqual(reason(await o.putYards(restrito, alheia, [y1])), [404, "account_not_found"]);
    assert.deepEqual(reason(await o.putYards(restrito, alheia, [])), [404, "account_not_found"]);
    assert.deepEqual(await o.links(alheia), [y2], "a tentativa de escalada não gravou nada");
    assert.deepEqual(reason(await call(restrito, "GET", `/financial-accounts/${alheia}`)), [404, "account_not_found"]);

    // Conta sem vínculo nenhum também não é alcançável pelo restrito: só a organização inteira a vincula.
    const zerada = await o.account([]);
    assert.deepEqual(reason(await o.putYards(restrito, zerada, [y1])), [404, "account_not_found"]);
    assert.equal((await o.putYards(wide, zerada, [y1])).status, 200);
    // Agora ela serve a y1: o restrito a alcança e passa a gerir só o pátio dele.
    assert.equal((await o.putYards(restrito, zerada, [y1])).status, 200);
    assert.deepEqual(await o.links(zerada), [y1]);
  });

  test("T-CP-DB-09 G-01: recebimento espera a retirada do vínculo e volta 422 sem lançar", async () => {
    const { PrismaFinancialAccountRepository } = await import("../src/modules/financial-accounts/financial-account-prisma.repository.js");
    const o = await organization();
    const wide = await o.user("org");
    const yardId = await o.yard();
    const accountId = await o.account([yardId]);
    await holding(
      async (tx) => {
        const result = await new PrismaFinancialAccountRepository(tx).replaceLinkedYards({
          tenantId: o.tenantId, financialAccountId: accountId, yardIds: [], actor: wide, updatedBy: wide.userId,
        });
        assert.deepEqual(result?.effectiveYardIds, []);
      },
      async (release) => {
        const pending = o.entry(wide, yardId, accountId);
        await blockedOn("FOR SHARE", "reserva da conta após a leitura do vínculo anterior");
        await release();
        assert.deepEqual(reason(await pending), [422, "account_not_linked_to_yard"]);
      },
    );
    assert.deepEqual(await o.links(accountId), []);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: o.tenantId, account_id: accountId } }), 0);
  });

  test("T-CP-DB-07 trava: segunda edição espera o FOR UPDATE da conta e revalida tudo ao destravar", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const y1 = await o.yard();
    const conta = await o.account([]);

    await holding(
      (tx) => tx.$queryRawUnsafe(`SELECT id FROM financial_accounts WHERE id = $1::uuid FOR UPDATE`, conta),
      async (release) => {
        const esperando = o.putYards(wide, conta, [y1]);
        await blockedOn("financial_accounts", "PUT na trava da linha da conta");
        assert.deepEqual(await o.links(conta), [], "nada gravado enquanto espera a trava");
        await release();
        const reply = await esperando;
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(reply.body.data.yardIds, [y1]);
        assert.deepEqual(await o.links(conta), [y1], "a edição entrou depois do destrave");
      },
    );

    // Duas edições seguidas do mesmo ator: a segunda substitui a primeira (serializadas na mesma trava).
    assert.equal((await o.putYards(wide, conta, [])).status, 200);
    assert.deepEqual(await o.links(conta), []);
  });

  test("T-CP-DB-10 G-03: gaveta fechada e conta desvinculada — a correção do Financeiro grava a contrapartida; lançamento novo segue recusado", async () => {
    // D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA: a correção de lançamento existente usa a conta e o pátio
    // do ORIGINAL e não exige vínculo atual (isenção `undo` da guarda do G-01); dinheiro novo segue exigindo.
    const o = await organization();
    // Papel canônico "finance" para o portão de perfil da rota de correção; as chaves vêm por concessão individual.
    const fin = await o.user("org", [...FULL, "charging:settle", "screen:impound_settlement", "charging:cash_out", "financial_entries:reverse"], "finance");
    const y1 = await o.yard();
    const conta = await o.account([y1]);

    // Gaveta aberta com R$100; saída de R$10 em dinheiro paga direto (limite padrão R$50 por destino/dia).
    const caixa = await call(fin, "POST", "/financial-cash-sessions/open", { yard_id: y1, account_id: conta, opening_amount: 100 });
    assert.equal(caixa.status, 201, JSON.stringify(caixa.body));
    const saida = await call(fin, "POST", `/yard-cash-sessions/${caixa.body.data.id}/cash-outs`, {
      kind: "withdrawal", amount: "10.00", destination: "Banco", responsible_name: "Responsavel", client_action_id: randomUUID(),
    });
    assert.equal(saida.status, 201, JSON.stringify(saida.body));
    assert.equal(saida.body.data.status, "paid");
    const entryId = saida.body.data.entry.id as string;

    // Fecha a gaveta (mesmas colunas reais do espelho de T-CP-DB-04) e DESVINCULA o pátio da conta.
    await admin.$executeRawUnsafe(
      `UPDATE financial_cash_sessions SET status = 'closed', closed_by = $2::uuid, closed_at = now(), expected_amount = 0, counted_amount = 0, difference_amount = 0 WHERE tenant_id = $1::uuid AND id = $3::uuid`,
      o.tenantId, fin.userId, caixa.body.data.id,
    );
    assert.equal((await o.putYards(fin, conta, [])).status, 200);
    assert.deepEqual(await o.links(conta), []);

    // A correção da saída errada passa: contrapartida SEM sessão (o fechamento congelado não muda),
    // com a conta e o pátio do original, direção invertida e mesmo valor.
    const correcao = await call(fin, "POST", `/yard-cash-sessions/cash-outs/${saida.body.data.id}/finance-reverse`, { reason: "Saída errada" });
    assert.equal(correcao.status, 200, JSON.stringify(correcao.body));
    const counterId = correcao.body.data.counterEntryId as string;
    assert.ok(counterId, "a correção devolve o lançamento contraparte");
    const [original, counter] = await Promise.all([
      admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } }),
      admin.financialEntry.findUniqueOrThrow({ where: { id: counterId } }),
    ]);
    assert.equal(counter.account_id, original.account_id, "a contrapartida usa a conta do original");
    assert.equal(counter.yard_id, y1, "a contrapartida mantém o pátio do original");
    assert.equal(counter.direction, "in");
    assert.equal(Number(counter.amount), Number(original.amount));
    assert.equal(counter.cash_session_id, null, "a contrapartida nasce sem sessão");
    assert.equal(counter.reversal_of, original.id);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: o.tenantId, account_id: conta } }), 2);

    // Dinheiro NOVO segue exigindo o vínculo: avulso na conta desvinculada → 422 e nada grava (G-01 intacto).
    assert.deepEqual(reason(await o.entry(fin, y1, conta)), [422, "account_not_linked_to_yard"]);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: o.tenantId, account_id: conta } }), 2);
  });
}
