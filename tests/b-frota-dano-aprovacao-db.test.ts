import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { DamageError } from "../src/modules/damages/damage.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  buildApplicationName,
  captureSettled,
  dropHarnessObjects,
  expectRejected,
  runHarnessDdl,
  waitForOwnBlockedOrSettled,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";

// B-FROTA-DANO-APROVACAO (plano §C4: T-04, T-05, T-11) — a decisão do desconto de dano roda ATOMICAMENTE e
// ISOLADA por organização, no POSTGRES REAL:
//   (CA-04) cobrar lança o débito parcelado NO MESMO `tx` do CAS `pending`→`approved`; uma falha forçada no
//           INSERT do extrato volta a transação INTEIRA e o dano segue `pending` (0 parcelas, 0 decisão);
//   (CA-05) o replay do MESMO `client_action_id` é idempotente (1 grupo, Σ=valor) e duas decisões concorrentes
//           da MESMA organização têm UM vencedor (a barreira vê o `FOR UPDATE` da corrida), sob papel
//           NOSUPERUSER NOBYPASSRLS;
//   (CA-11) a decisão sobre um dano de OUTRA organização é 404 `not_found` SEM escrita, sob papel sem bypass:
//           o `FORCE ROW LEVEL SECURITY` de `damages` filtra a leitura para o tenant do ator.
//
// Organizações descartáveis por caso; teardown escopado pelo id delas, em uma instrução `DO` por organização.
// Gatilho TEMPORÁRIO escopado pela organização (nome único, DROP no finally, catálogo limpo provado), sempre
// pelo `runHarnessDdl`. Sem DATABASE_URL, o arquivo se declara pulado.

const connection = process.env.DATABASE_URL;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

if (!connection) {
  test("o B-FROTA-DANO-APROVACAO (atomicidade/isolamento do desconto de dano) no Postgres exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrações para executar este teste.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "prisma";

  test("[CA-04] cobrar lança um débito na mesma transação e falha do extrato mantém aguardando", async () => {
    const c = await montarCenario(connection);
    const orgs: string[] = [];
    try {
      const org = await c.criarOrganizacao("t04");
      orgs.push(org.tenantId);
      const servico = c.servicoSobre(c.admin, org);
      const danoId = await c.criarDanoPendente(org);
      const acao = randomUUID();

      // (1) Um gatilho derruba o INSERT do extrato → a decisão rejeita e o dano segue `pending` sem débito.
      await c.comGatilhoNoExtrato(org.tenantId, "B_DANO_ATOM_INJ", async () => {
        await assert.rejects(
          servico.decideDiscount(c.ator(org, org.aprovadorId), danoId, c.cobrar(acao)),
          injetado("B_DANO_ATOM_INJ"),
        );
      });
      const pendente = await c.dano(org, danoId);
      assert.deepEqual(
        { status: pendente.discountStatus, decididoPor: pendente.discountDecidedBy, acao: pendente.discountDecisionActionId },
        { status: "pending", decididoPor: null, acao: null },
        "(1) a decisão falhou e o dano não seguiu `pending` sem decisão",
      );
      assert.equal((await c.entradasDoExtrato(org, danoId)).length, 0, "(1) sobrou parcela do extrato depois do rollback");

      // (2) Sem o gatilho, a MESMA ação termina a decisão: `approved` + 3 parcelas, Σ = valor decidido.
      const resultado = await servico.decideDiscount(c.ator(org, org.aprovadorId), danoId, c.cobrar(acao));
      assert.equal(resultado.damage.discountStatus, "approved");
      const entradas = await c.entradasDoExtrato(org, danoId);
      assert.equal(entradas.length, 3, "(2) o cobrar não lançou as 3 parcelas");
      assert.equal(
        Math.round(entradas.reduce((soma: number, entrada: any) => soma + entrada.amount, 0) * 100) / 100,
        250,
        "(2) as parcelas não somam o valor decidido (250.00)",
      );
      assert.deepEqual(
        { total: resultado.statementDebit?.totalAmount, parcelas: resultado.statementDebit?.installmentTotal, liquidado: resultado.statementDebit?.hasSettled },
        { total: 250, parcelas: 3, liquidado: false },
        "(2) o resumo do débito ativo não bate",
      );
    } finally {
      await c.limpar(orgs);
      await c.admin.$disconnect();
    }
  });

  test("[CA-05] decisão reenviada é idempotente e decisões concorrentes têm um vencedor", async (t) => {
    const c = await montarCenario(connection);
    const orgs: string[] = [];
    let rajada: Awaited<ReturnType<Cenario["papelDaRajada"]>> | undefined;
    try {
      const org = await c.criarOrganizacao("t05");
      orgs.push(org.tenantId);
      rajada = await c.papelDaRajada(org);
      const [papel] = (await rajada.role.client.$queryRawUnsafe(
        "SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      )) as Array<{ super: boolean; bypass: boolean }>;
      assert.deepEqual(papel, { super: false, bypass: false }, "o papel da rajada não é NOSUPERUSER NOBYPASSRLS");

      // (1) replay idempotente: a MESMA ação devolve o estado e não cria grupo novo.
      const dano1 = await c.criarDanoPendente(org);
      const acao1 = randomUUID();
      const primeiro = await rajada.servico.decideDiscount(c.ator(org, org.aprovadorId), dano1, c.cobrar(acao1));
      assert.equal(primeiro.damage.discountStatus, "approved");
      assert.equal((await c.entradasDoExtrato(org, dano1)).length, 3);
      const replay = await rajada.servico.decideDiscount(c.ator(org, org.aprovadorId), dano1, c.cobrar(acao1));
      assert.equal(replay.damage.discountStatus, "approved");
      assert.equal((await c.entradasDoExtrato(org, dano1)).length, 3, "o replay criou outro grupo no extrato");

      // (2) corrida: duas decisões (ações distintas) atrás da trava da linha do dano → 1 vencedor.
      const dano2 = await c.criarDanoPendente(org);
      const segurador = await c.segurarDano(org, dano2);
      const envios = [
        captureSettled(rajada.servico.decideDiscount(c.ator(org, org.aprovadorId), dano2, c.cobrar())),
        captureSettled(rajada.servico.decideDiscount(c.ator(org, org.aprovadorId), dano2, c.cobrar())),
      ];
      let barreira = "";
      try {
        barreira = await waitForOwnBlockedOrSettled(c.admin, {
          applicationName: rajada.applicationName,
          minBlocked: 1,
          loser: Promise.all(envios),
          queryFragment: "damages",
          label: "T-05 corrida da decisão de desconto",
          timeoutMs: 20_000,
        });
      } finally {
        segurador.release();
      }
      assert.equal((await segurador.done).status, "fulfilled", "o segurador da linha do dano falhou");
      const resultados = await Promise.all(envios);
      const vencedores = resultados.filter((r) => r.status === "fulfilled");
      const perdedores = resultados.filter((r) => r.status === "rejected");
      assert.equal(vencedores.length, 1, `(2) esperava 1 vencedor, vieram ${vencedores.length}`);
      assert.equal(perdedores.length, 1, `(2) esperava 1 perdedor, vieram ${perdedores.length}`);
      const motivo = expectRejected(perdedores[0]!, "T-05 perdedor da corrida");
      assert.deepEqual(
        { code: (motivo as any)?.statusCode, reason: (motivo as any)?.reason },
        { code: 409, reason: "damage_discount_not_pending" },
        "(2) o perdedor não saiu 409 damage_discount_not_pending",
      );
      assert.equal((vencedores[0] as any).value.damage.discountStatus, "approved");
      assert.equal((await c.entradasDoExtrato(org, dano2)).length, 3, "(2) a corrida gravou mais de um grupo de parcelas");
      assert.match(barreira, /^bloqueado: /, `(2) a barreira não viu as decisões bloqueadas na linha do dano (${barreira})`);
      t.diagnostic(`T-05 barreira=${barreira.slice(0, 160)}`);
    } finally {
      if (rajada) await rajada.role.drop();
      await c.limpar(orgs);
      await c.admin.$disconnect();
    }
  });

  test("teto do desconto: redução de um centavo vence a decisão e deixa o dano pendente", async (t) => {
    const c = await montarCenario(connection);
    const orgs: string[] = [];
    const applicationName = buildApplicationName("dano-teto-custo");
    const cliente = c.clienteIdentificado(applicationName);
    try {
      const org = await c.criarOrganizacao("teto-custo");
      orgs.push(org.tenantId);
      const danoId = await c.criarDanoPendente(org);
      const servico = c.servicoSobre(cliente, org);
      const segurador = await c.segurarDano(org, danoId, 249.99);
      const decisao = captureSettled(servico.decideDiscount(c.ator(org, org.aprovadorId), danoId, c.cobrar()));
      let barreira: string;
      try {
        barreira = await waitForOwnBlockedOrSettled(c.admin, {
          applicationName,
          minBlocked: 1,
          loser: decisao,
          queryFragment: "damages",
          label: "a decisão espera a gravação do custo",
        });
      } finally {
        segurador.release();
        assert.equal((await segurador.done).status, "fulfilled");
        await decisao;
      }
      assert.match(barreira, /^bloqueado: /);
      const resultado = await decisao;
      const gravado = await c.dano(org, danoId);
      const parcelas = await c.entradasDoExtrato(org, danoId);
      t.diagnostic(`custo=${gravado.custoReal}, status=${gravado.discountStatus}, parcelas=${parcelas.length}`);
      const erro = expectRejected(resultado, "desconto de 250,00 após redução para 249,99");
      assert.ok(erro instanceof DamageError);
      assert.match(String(erro), /não pode exceder/);
      assert.deepEqual(
        [erro.statusCode, erro.code, erro.reason],
        [422, "DAMAGE_UNPROCESSABLE", "responsible_amount_exceeds_total"],
      );
      assert.deepEqual(
        [gravado.custoReal, gravado.discountStatus, gravado.discountDecisionActionId, parcelas.length],
        [249.99, "pending", null, 0],
      );
    } finally {
      await cliente.$disconnect();
      await c.limpar(orgs);
      await c.admin.$disconnect();
    }
  });

  test("teto do desconto: decisão no custo exato vence e a edição recebe a trava do extrato", async (t) => {
    const c = await montarCenario(connection);
    const orgs: string[] = [];
    const cliente = c.clienteIdentificado(buildApplicationName("dano-teto-decisao"));
    try {
      const org = await c.criarOrganizacao("teto-decisao");
      orgs.push(org.tenantId);
      const danoId = await c.criarDanoPendente(org, 250);
      const leuExtrato = criarPortao();
      const podeGravar = criarPortao();
      const editor = c.servicoSobre(cliente, org, async () => {
        leuExtrato.abrir();
        await podeGravar.aberto;
      });
      const edicao = captureSettled(editor.update(c.ator(org, org.aprovadorId), danoId, { custoReal: 249.99 }));
      try {
        await Promise.race([
          leuExtrato.aberto,
          edicao.then((resultado) => assert.fail(`a edição terminou antes da barreira: ${JSON.stringify(resultado)}`)),
        ]);
        const aprovador = c.servicoSobre(c.admin, org);
        const decisao = await aprovador.decideDiscount(c.ator(org, org.aprovadorId), danoId, c.cobrar());
        assert.equal(decisao.damage.discountStatus, "approved");
        assert.equal(decisao.statementDebit?.totalAmount, 250);
      } finally {
        podeGravar.abrir();
        await edicao;
      }
      const resultado = await edicao;
      const gravado = await c.dano(org, danoId);
      const parcelas = await c.entradasDoExtrato(org, danoId);
      t.diagnostic(`custo=${gravado.custoReal}, status=${gravado.discountStatus}, parcelas=${parcelas.length}`);
      const erro = expectRejected(resultado, "redução para 249,99 depois de aprovar 250,00");
      assert.ok(erro instanceof DamageError);
      assert.deepEqual(
        [erro.statusCode, erro.code, erro.reason],
        [409, "DAMAGE_CONFLICT", "damage_statement_locked"],
      );
      assert.deepEqual([gravado.custoReal, gravado.discountStatus, parcelas.length], [250, "approved", 3]);
    } finally {
      await cliente.$disconnect();
      await c.limpar(orgs);
      await c.admin.$disconnect();
    }
  });

  test("[CA-11] decisão de outra organização é 404 sem escrita sob papel sem bypass", async () => {
    const c = await montarCenario(connection);
    const orgs: string[] = [];
    let rajada: Awaited<ReturnType<Cenario["papelDaRajada"]>> | undefined;
    try {
      const orgA = await c.criarOrganizacao("t11-a");
      const orgB = await c.criarOrganizacao("t11-b");
      orgs.push(orgA.tenantId, orgB.tenantId);
      const danoB = await c.criarDanoPendente(orgB);

      rajada = await c.papelDaRajada(orgA);
      const [papel] = (await rajada.role.client.$queryRawUnsafe(
        "SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      )) as Array<{ super: boolean; bypass: boolean }>;
      assert.deepEqual(papel, { super: false, bypass: false }, "o papel da rajada não é NOSUPERUSER NOBYPASSRLS");

      const desfecho = await captureSettled(rajada.servico.decideDiscount(c.ator(orgA, orgA.aprovadorId), danoB, c.cobrar()));
      const erro = expectRejected(desfecho, "T-11 decisão cross-tenant") as any;
      assert.deepEqual(
        { code: erro?.statusCode, reason: erro?.reason, app: erro?.code },
        { code: 404, reason: "not_found", app: "DAMAGE_NOT_FOUND" },
        "a decisão cross-tenant não saiu 404 not_found",
      );

      const dano = await c.dano(orgB, danoB);
      assert.deepEqual(
        { status: dano.discountStatus, acao: dano.discountDecisionActionId },
        { status: "pending", acao: null },
        "a tentativa cross-tenant escreveu na organização alheia",
      );
      assert.equal((await c.entradasDoExtrato(orgB, danoB)).length, 0, "a tentativa cross-tenant lançou parcela alheia");
    } finally {
      if (rajada) await rajada.role.drop();
      await c.limpar(orgs);
      await c.admin.$disconnect();
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------

function injetado(marca: string) {
  return (erro: unknown) => {
    const texto = String((erro as { message?: unknown })?.message ?? erro);
    assert.ok(texto.includes(marca), `a recusa não veio da falha injetada (${marca}): ${texto.slice(0, 300)}`);
    return true;
  };
}

type Organizacao = {
  readonly tenantId: string;
  readonly registradorId: string;
  readonly motoristaId: string;
  readonly aprovadorId: string;
  readonly veiculoId: string;
  readonly perfilId: string;
};

function criarPortao() {
  let abrir!: () => void;
  const aberto = new Promise<void>((resolve) => {
    abrir = resolve;
  });
  return { aberto, abrir };
}

async function montarCenario(conexao: string) {
  const [{ createPrismaClient }, { DamageService, deriveStatementDebit }, { RlsPrismaDamageRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/modules/damages/damage.service.js"),
    import("../src/modules/damages/damage-prisma.repository.js"),
  ]);
  const admin: any = createPrismaClient(conexao);
  const sufixo = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const sql = async (texto: string, params: readonly unknown[] = []): Promise<any[]> => admin.$queryRawUnsafe(texto, ...params);

  async function criarOrganizacao(nome: string): Promise<Organizacao> {
    assert.match(nome, /^[a-z0-9-]+$/, "nome de organização inesperado no arnês");
    const tenant = await admin.tenant.create({ data: { name: `B-DANOAPROV ${nome} ${sufixo}`, slug: `b-danoaprov-${nome}-${sufixo}` } });
    const usuario = (papel: string) =>
      admin.user.create({ data: { tenant_id: tenant.id, name: `${papel} ${nome} ${sufixo}`, email: `b-danoaprov-${papel}-${nome}-${sufixo}@example.com` } });
    const [registrador, motorista, aprovador] = [await usuario("registrador"), await usuario("motorista"), await usuario("aprovador")];
    await admin.userAccessScope.create({
      data: {
        tenant_id: tenant.id, user_id: aprovador.id, scope_type: "ORGANIZATION",
        created_by: aprovador.id, updated_by: aprovador.id,
      },
    });
    const veiculo = await admin.vehicle.create({ data: { tenant_id: tenant.id, plate: `DANO-${nome}-${sufixo}`.slice(0, 20), model: "Fiorino" } });
    const perfil = await admin.operatorProfile.create({ data: { tenant_id: tenant.id, user_id: motorista.id, full_name: `Motorista ${nome} ${sufixo}` } });
    return {
      tenantId: tenant.id as string,
      registradorId: registrador.id as string,
      motoristaId: motorista.id as string,
      aprovadorId: aprovador.id as string,
      veiculoId: veiculo.id as string,
      perfilId: perfil.id as string,
    };
  }

  function ator(org: Organizacao, userId: string) {
    return { tenantId: org.tenantId, userId, roles: ["tenant_admin"], permissions: ["damages:approve_discount"] } as never;
  }

  function cobrar(actionId: string = randomUUID()) {
    return { client_action_id: actionId, decision: "charge", amount: 250, installment_total: 3, first_due_date: "2027-01-10" } as never;
  }

  function clienteIdentificado(applicationName: string) {
    return createPrismaClient(withApplicationName(conexao, applicationName));
  }

  function servicoSobre(cliente: any, org: Organizacao, aposLerExtrato?: () => Promise<void>) {
    return new DamageService(new RlsPrismaDamageRepository(cliente as never), {
      resolveResponsibleUser: async (_actor: never, operatorProfileId: string) => {
        const rows = await sql("SELECT user_id::text AS user_id FROM operator_profiles WHERE tenant_id = $1::uuid AND id = $2::uuid", [org.tenantId, operatorProfileId]);
        return (rows[0]?.user_id as string | undefined) ?? undefined;
      },
      getActiveStatementDebit: async (_actor: never, damageId: string) => {
        const entries = await sql(
          'SELECT amount::float8 AS amount, installment_total::int AS "installmentTotal", due_date AS "dueDate", status FROM professional_statement_entries WHERE tenant_id = $1::uuid AND source_type = $2 AND source_id = $3::uuid AND deleted_at IS NULL',
          [org.tenantId, "damage", damageId],
        );
        await aposLerExtrato?.();
        return deriveStatementDebit(entries as never);
      },
    } as never);
  }

  async function papelDaRajada(org: Organizacao) {
    const applicationName = buildApplicationName("danoaprov-db");
    const role = await createEphemeralRole(admin, withApplicationName(conexao, applicationName), (url) => createPrismaClient(url, { max: 16 }) as never);
    return { role, applicationName, servico: servicoSobre(role.client, org) };
  }

  async function criarDanoPendente(org: Organizacao, custoReal = 300): Promise<string> {
    const dano = await admin.damage.create({
      data: {
        tenant_id: org.tenantId,
        vehicle_id: org.veiculoId,
        responsible_operator_profile_id: org.perfilId,
        data: new Date("2026-11-01T00:00:00.000Z"),
        gravidade: "moderada",
        descricao: "Amassado na porta traseira",
        status: "registrado",
        discount_status: "pending",
        custo_real: custoReal,
        discount_proposed_amount: 250,
        discount_proposed_installments: 3,
        discount_proposed_first_due_date: new Date("2027-01-10T00:00:00.000Z"),
        created_by: org.registradorId,
      },
    });
    return dano.id;
  }

  async function dano(org: Organizacao, damageId: string): Promise<Record<string, any>> {
    const [linha] = await sql(
      'SELECT discount_status AS "discountStatus", discount_decided_by::text AS "discountDecidedBy", discount_decision_action_id::text AS "discountDecisionActionId", is_active AS "isActive", custo_real::float8 AS "custoReal" FROM damages WHERE tenant_id = $1::uuid AND id = $2::uuid',
      [org.tenantId, damageId],
    );
    return linha as Record<string, any>;
  }

  async function entradasDoExtrato(org: Organizacao, damageId: string): Promise<Array<Record<string, any>>> {
    return sql(
      'SELECT id::text AS id, amount::float8 AS amount, installment_number::int AS "installmentNumber", installment_total::int AS "installmentTotal", due_date AS "dueDate", status FROM professional_statement_entries WHERE tenant_id = $1::uuid AND source_type = $2 AND source_id = $3::uuid AND deleted_at IS NULL ORDER BY installment_number',
      [org.tenantId, "damage", damageId],
    );
  }

  // T-04 — derruba o INSERT do extrato da organização descartável (o efeito), no molde do modelo de aprovações:
  // escopado pela organização, nome único, DROP no finally, catálogo limpo provado.
  async function comGatilhoNoExtrato(tenantId: string, marca: string, corpo: () => Promise<void>): Promise<void> {
    assert.match(tenantId, UUID);
    const nome = `b_dano_inj_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION '${marca}'; END $f$`);
    let erroDoCorpo: unknown;
    try {
      await runHarnessDdl(
        admin,
        `CREATE TRIGGER ${nome} BEFORE INSERT ON professional_statement_entries FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION ${nome}()`,
      );
      await corpo();
    } catch (error) {
      erroDoCorpo = error;
    } finally {
      await dropHarnessObjects(admin, erroDoCorpo, [
        `DROP TRIGGER IF EXISTS ${nome} ON professional_statement_entries`,
        `DROP FUNCTION IF EXISTS ${nome}()`,
      ]);
    }
    if (erroDoCorpo !== undefined) throw erroDoCorpo;
    const [{ gatilhos }] = await sql("SELECT count(*)::int AS gatilhos FROM pg_trigger WHERE tgname = $1", [nome]);
    const [{ funcoes }] = await sql("SELECT count(*)::int AS funcoes FROM pg_proc WHERE proname = $1", [nome]);
    assert.deepEqual([gatilhos, funcoes], [0, 0], `o gatilho ${nome} sobrou no catálogo`);
  }

  // T-05 — o segurador da linha do dano: SQL próprio do admin numa transação aberta toma a trava e espera um portão.
  async function segurarDano(org: Organizacao, damageId: string, custoReal?: number): Promise<{ release: () => void; done: Promise<SettledOutcome<unknown>> }> {
    let release!: () => void;
    const mayGo = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready!: () => void;
    const isReady = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const done = captureSettled(
      admin.$transaction(
        async (tx: any) => {
          await tx.$queryRawUnsafe("SELECT id FROM damages WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE", org.tenantId, damageId);
          if (custoReal !== undefined) {
            await tx.damage.update({ where: { tenant_id: org.tenantId, id: damageId }, data: { custo_real: custoReal } });
          }
          ready();
          await mayGo;
        },
        { maxWait: 10_000, timeout: 60_000 },
      ),
    );
    await Promise.race([
      isReady,
      done.then((outcome) => {
        throw new Error(`o segurador da linha do dano terminou antes da barreira: ${JSON.stringify(outcome)}`);
      }),
    ]);
    return { release, done };
  }

  // Teardown ESCOPADO às organizações descartáveis: toda tabela com `tenant_id` uuid, pelo id que o caso semeou,
  // com gatilhos de FK em modo réplica; depois, zero linha residual (a limpeza repete até zerar).
  async function limpar(tenantIds: readonly string[]): Promise<void> {
    const tabelas: Array<{ table_name: string }> = await admin.$queryRawUnsafe(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name`,
    );
    const residuo = async (tenantId: string): Promise<string[]> => {
      const sobras: string[] = [];
      for (const { table_name } of tabelas) {
        const [{ n }]: Array<{ n: number }> = await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
        if (n > 0) sobras.push(`${table_name}=${n}`);
      }
      return sobras;
    };
    for (const tenantId of tenantIds) {
      assert.match(tenantId, UUID);
      let sobras: string[] = [];
      for (let volta = 0; volta < 20; volta += 1) {
        await admin.$executeRawUnsafe(limpezaEmUmaInstrucao(tabelas, tenantId));
        await new Promise((resolve) => setTimeout(resolve, 100));
        sobras = await residuo(tenantId);
        if (sobras.length === 0) break;
      }
      assert.deepEqual(sobras, [], `teardown deixou linha(s) da organização descartável: ${sobras.join(", ")}`);
    }
  }

  return {
    admin,
    criarOrganizacao,
    ator,
    cobrar,
    clienteIdentificado,
    servicoSobre,
    papelDaRajada,
    criarDanoPendente,
    dano,
    entradasDoExtrato,
    comGatilhoNoExtrato,
    segurarDano,
    limpar,
  };
}

type Cenario = Awaited<ReturnType<typeof montarCenario>>;

// A limpeza de uma volta é UMA instrução (`DO`) executada no servidor (atômica, sem o relógio de transação
// interativa do Prisma). O id da organização e o nome de cada tabela são conferidos antes de entrar no texto.
function limpezaEmUmaInstrucao(tabelas: ReadonlyArray<{ table_name: string }>, tenantId: string): string {
  assert.match(tenantId, UUID);
  const deletes = tabelas.map(({ table_name }) => {
    assert.match(table_name, /^[a-z_][a-z0-9_]*$/, `nome de tabela inesperado no teardown: ${table_name}`);
    return `DELETE FROM "${table_name}" WHERE tenant_id = '${tenantId}'::uuid;`;
  });
  return [
    "DO $limpa$ BEGIN",
    "PERFORM set_config('session_replication_role', 'replica', true);",
    ...deletes,
    `DELETE FROM tenants WHERE id = '${tenantId}'::uuid;`,
    "END $limpa$",
  ].join("\n");
}
