/**
 * B-GRV-AVULSO-REENVIO — memória e censo (CA-01 parcial, CA-02, CA-06).
 *
 * Banco (rota HTTP) = tests/b-grv-avulso-reenvio-db.test.ts;
 * drill da migração  = tests/b-grv-avulso-reenvio-migration-drill-db.test.ts.
 *
 * T-10: paridade do reenvio em memória, conflito de chave com outro dado, detentor sumido e sem chave.
 *   Auditoria: em memória o recordRequestAuditBestEffort retorna cedo (CORE_SAAS_PERSISTENCE !== "prisma"),
 *   então a perna de auditoria aqui é o flag `replayed` — é ele que trava o `if (!outcome.replayed)` do
 *   controlador. A contagem "1 auditoria" vive no T-01 (banco, audit_logs), que é o que M-11 mata.
 * T-12: censo estático — toda coluna de chave de repetição (client_action_id / idempotency_key) tem
 *   índice único sólido (nenhuma coluna nula fora do WHERE), ou a tabela entra na lista de exceção
 *   razoada (C-08 do plano). Índice novo furado, ou chave nova sem índice, reprova aqui.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  createMemoryFinancialAccountService,
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  createMemoryFinancialTitleService,
  getMemoryFinancialPeriodCloseRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/index.js";
import {
  FinancialEntryService,
  createMemoryFinancialEntryService,
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
  type AccountReader,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";

function isDomainError(error: unknown, statusCode: number, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { statusCode?: unknown }).statusCode === statusCode &&
    (error as { reason?: unknown }).reason === reason
  );
}

function actor(tenantId = randomUUID()): FinancialEntryActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: [
      "financial_entries:read",
      "financial_entries:create",
      "financial_entries:update",
      "financial_entries:unreconcile",
      "financial_titles:read",
      "financial_titles:create",
      "financial_titles:update",
      "financial_titles:delete",
    ],
  };
}

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
}

function setup() {
  resetAll();
  return {
    entries: createMemoryFinancialEntryService(),
    accounts: createMemoryFinancialAccountService(),
    titles: createMemoryFinancialTitleService(),
  };
}

async function activeAccount(accounts: ReturnType<typeof createMemoryFinancialAccountService>, ctx: FinancialEntryActorContext) {
  return accounts.create(ctx, { name: `Caixa ${randomUUID()}` });
}

function corpoAvulso(accountId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    account_id: accountId,
    direction: "in",
    amount: 100.5,
    payment_method: "pix",
    occurred_at: "2026-05-10T12:00:00.000Z",
    category: "servico",
    description: "avulso do teste",
    ...overrides,
  };
}

test("T-10 em memória: mesma regra, sem auditoria repetida, e detentor sumido pede nova tentativa", async () => {
  // (a) paridade com o banco: mesma chave + mesmos dados → 1 lançamento; a segunda vez devolve o
  //     MESMO id com replayed:true. O flag replayed é a perna de auditoria em memória: ele trava o
  //     `if (!outcome.replayed)` do controlador; a contagem de 1 auditoria está no T-01 (banco),
  //     que é o que M-11 mata.
  {
    const { entries, accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const body = corpoAvulso(account.id, { client_action_id: randomUUID() });
    const first = await entries.createOrReplay(ctx, body);
    assert.equal(first.replayed, false, "o primeiro envio grava (replayed:false → controlador audita)");
    const saldoDepoisDoPrimeiro = await entries.balance(ctx, account.id);
    // Chave conhecida se resolve pela leitura: o reenvio nem tenta gravar (M-04).
    const repository = getMemoryFinancialEntryRepositoryForTests();
    const create = repository.create.bind(repository);
    let writes = 0;
    repository.create = async (input) => { writes += 1; return create(input); };
    const second = await entries.createOrReplay(ctx, body).finally(() => { repository.create = create; });
    assert.equal(writes, 0, "o reenvio de chave conhecida não tenta gravar");
    assert.equal(second.replayed, true, "reenvio devolve replayed:true (e o controlador não audita de novo)");
    assert.equal(second.entry.id, first.entry.id, "o reenvio devolve o MESMO lançamento");
    assert.equal((await entries.list(ctx, {})).items.length, 1, "uma linha só");
    assert.deepEqual(await entries.balance(ctx, account.id), saldoDepoisDoPrimeiro, "o saldo não se move no reenvio");
  }

  // (b) CA-02: mesma chave com outro dado → 409 client_action_conflict SEM detalhes; nada gravado.
  {
    const { entries, accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const body = corpoAvulso(account.id, { client_action_id: randomUUID() });
    await entries.createOrReplay(ctx, body);
    await assert.rejects(
      () => entries.createOrReplay(ctx, { ...body, amount: 200 }),
      (e: unknown) => isDomainError(e, 409, "client_action_conflict") && (e as { details?: unknown }).details === undefined,
      "chave reaproveitada com outro dado é recusa opaca (sem detalhes)",
    );
    assert.equal((await entries.list(ctx, {})).items.length, 1, "o conflito não grava nada");
  }

  // (b2) C-06: o pátio do pedido entra na comparação; sem ele no pedido, vale o que o servidor carimbou; e quem perdeu o
  //      acesso ao pátio do lançamento recebe a mesma recusa opaca, nunca o lançamento.
  {
    const { accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const [yard, otherYard] = [randomUUID(), randomUUID()];
    await accounts.replaceYards(ctx, account.id, { yard_ids: [yard] });
    let reach = [yard, otherYard];
    const entries = new FinancialEntryService(
      getMemoryFinancialEntryRepositoryForTests(),
      getMemoryFinancialPeriodCloseRepositoryForTests(),
      { findAccount: async (tenantId, accountId) => getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId) },
      () => Promise.resolve(createMemoryFinancialTitleService()),
      undefined,
      undefined,
      {
        yardAccess: {
          resolveScope: async () => ({
            organizationWide: false, branchIds: new Set(), yardIds: new Set(reach), teamIds: new Set(), authorityIds: new Set(),
          }),
          assertUsable: async () => undefined,
          linkedYardIds: async () => [yard],
          involvedYardIds: async () => [yard],
        },
      },
    );
    const body = corpoAvulso(account.id, { client_action_id: randomUUID() });
    const first = await entries.createOrReplay(ctx, body);
    assert.equal(first.entry.yardId, yard, "o servidor carimbou o único pátio da conta");
    for (const same of [body, { ...body, yard_id: yard }, { ...body, yard_id: yard.toUpperCase() }]) {
      const again = await entries.createOrReplay(ctx, same);
      assert.deepEqual([again.replayed, again.entry.id], [true, first.entry.id]);
    }
    const opaque = (e: unknown) => isDomainError(e, 409, "client_action_conflict") && (e as { details?: unknown }).details === undefined;
    await assert.rejects(entries.createOrReplay(ctx, { ...body, yard_id: otherYard }), opaque, "outro pátio é outro pedido");
    reach = [otherYard];
    await assert.rejects(entries.createOrReplay(ctx, body), opaque, "sem acesso ao pátio do lançamento");
    await assert.rejects(entries.createOrReplay(ctx, { ...body, yard_id: yard }), opaque, "sem acesso, nem nomeando o pátio");
  }

  // (c) detentor sumido: o repositório colide, mas a releitura (leitor falso) não acha o vencedor →
  //     409 ledger_conflict_retry (pede nova tentativa); NUNCA client_action_conflict (M-06 mata aqui).
  {
    const { accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const accountReader: AccountReader = {
      async findAccount(tenantId, accountId) {
        const found = await getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId);
        if (!found) return undefined;
        return { id: found.id, currency: found.currency, isActive: found.isActive, openingBalance: found.openingBalance };
      },
    };
    const leitorFalso = {
      async findActiveEntryByTitleAndClientActionId() {
        return undefined;
      },
      async findActiveLooseEntryByClientActionId() {
        return undefined;
      },
    };
    const entries = new FinancialEntryService(
      getMemoryFinancialEntryRepositoryForTests(),
      getMemoryFinancialPeriodCloseRepositoryForTests(),
      accountReader,
      () => Promise.resolve(createMemoryFinancialTitleService()),
      undefined,
      undefined,
      { replayReader: leitorFalso },
    );
    const body = corpoAvulso(account.id, { client_action_id: randomUUID() });
    const first = await entries.createOrReplay(ctx, body);
    assert.equal(first.replayed, false);
    await assert.rejects(
      () => entries.createOrReplay(ctx, body),
      (e: unknown) => isDomainError(e, 409, "ledger_conflict_retry"),
      "colisão sem vencedor legível pede nova tentativa, não acusa conflito de chave",
    );
    assert.equal((await entries.list(ctx, {})).items.length, 1, "a colisão não grava a segunda linha");
  }

  // (c2) dois envios no mesmo instante, em memória: a conferência e a gravação não têm intervalo entre si.
  {
    const { entries, accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const body = corpoAvulso(account.id, { client_action_id: randomUUID() });
    const both = await Promise.all([entries.createOrReplay(ctx, body), entries.createOrReplay(ctx, body)]);
    assert.deepEqual(both.map((r) => r.replayed).sort(), [false, true]);
    assert.equal(both[0].entry.id, both[1].entry.id);
    assert.equal((await entries.list(ctx, {})).items.length, 1);
  }

  // (c3) falha sem resposta de negócio: com chave sai 500 ("não deu para confirmar"); sem chave, o erro de sempre.
  {
    const { entries, accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const repository = getMemoryFinancialEntryRepositoryForTests();
    const create = repository.create.bind(repository);
    const bruto = Object.assign(new Error("Transaction already closed"), { code: "P2028" });
    repository.create = async () => { throw bruto; };
    try {
      await assert.rejects(entries.createOrReplay(ctx, corpoAvulso(account.id, { client_action_id: randomUUID() })), (e: unknown) => isDomainError(e, 500, "unknown_error"));
      await assert.rejects(entries.createOrReplay(ctx, corpoAvulso(account.id)), (e: unknown) => e === bruto);
    } finally {
      repository.create = create;
    }
  }

  // (d) sem chave nada muda: dois avulsos seguidos sem client_action_id → 2 linhas, ambos gravados.
  {
    const { entries, accounts } = setup();
    const ctx = actor();
    const account = await activeAccount(accounts, ctx);
    const body = corpoAvulso(account.id);
    const first = await entries.createOrReplay(ctx, body);
    const second = await entries.createOrReplay(ctx, body);
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, false, "sem chave não há reenvio: cada envio grava");
    assert.equal((await entries.list(ctx, {})).items.length, 2);
  }
});

// ------------------------------------------------------------------ T-12 (CA-06): censo estático
const CHAVES = ["client_action_id", "idempotency_key"];

/**
 * Exceção razoada — C-08 do plano (verbatim) + §5 para field_dispatches e notifications.
 * `professional_statement_entries` SAIU da lista como a própria exceção previa: a migração
 * 20261222230000_professional_statement_action_key (entrada pelo merge do trem-2212c, 24dd3f001)
 * criou índice único sólido em (tenant_id, client_action_id, installment_number) com a chave
 * pinçada no WHERE — o censo passa a medi-la como protegida.
 */
const EXCECOES: Readonly<Record<string, string>> = {
  financial_entries: "por título (o avulso tem índice próprio)",
  field_dispatches: "a rota sempre tem ator; não é dinheiro",
  notifications: "a rota exige a chave; não é dinheiro",
  release_authority_reversals: "a rota exige os dois",
  financial_titles: "a trava vive em financial_title_launches",
};

type Campo = { readonly nullable: boolean };
type Tabela = { readonly campos: Map<string, Campo>; readonly pk: string[] };
type Indice = { readonly tabela: string; readonly cols: string[]; readonly where: string; readonly arquivo: string };
type Censo = { readonly protegidas: string[]; readonly furadas: string[]; readonly semIndice: string[] };

function raizDoRepo(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

/** Tira CRLF, corpos dollar-quoted (o C-03 tem `DO $avulso$`) e comentários `--` antes de casar DDL. */
function limparSql(sql: string): string {
  return sql
    .replace(/\r\n/g, "\n")
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, " ")
    .replace(/--[^\n]*/g, " ");
}

/** Schema dá a tabela (@@map), a nulabilidade (`Tipo?`) e a chave primária (@@id/@id). */
function lerSchema(texto: string): Map<string, Tabela> {
  const tabelas = new Map<string, Tabela>();
  for (const m of texto.matchAll(/model\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
    const corpo = m[2] ?? "";
    const mapa = corpo.match(/@@map\(\s*"([^"]+)"\s*\)/);
    const tabela = mapa ? (mapa[1] ?? m[1] ?? "") : (m[1] ?? "");
    if (!tabela) continue;
    const campos = new Map<string, Campo>();
    for (const linha of corpo.split("\n")) {
      if (linha.trim().startsWith("@@")) continue;
      const f = linha.match(/^\s{2}(\w+)\s+([\w.]+)(\?)?(\[\])?/);
      if (f && f[1] && !f[4]) campos.set(f[1], { nullable: Boolean(f[3]) });
    }
    const pk: string[] = [];
    const idComp = corpo.match(/@@id\(\s*\[([^\]]+)\]/);
    if (idComp && idComp[1]) {
      pk.push(
        ...idComp[1]
          .split(",")
          .map((s) => s.trim().replace(/"/g, ""))
          .filter(Boolean),
      );
    }
    for (const linha of corpo.split("\n")) {
      const f = linha.match(/^\s{2}(\w+)\s+[\w.]+\s+@id/);
      if (f && f[1]) pk.push(f[1]);
    }
    tabelas.set(tabela, { campos, pk });
  }
  return tabelas;
}

function colunasDoIndice(bruto: string): string[] {
  return bruto
    .split(",")
    .map((s) => s.trim().replace(/"/g, "").replace(/\s+(ASC|DESC)$/i, "").replace(/^lower\((\w+)\)$/i, "$1"))
    .filter(Boolean);
}

/**
 * `CONSTRAINT "…" UNIQUE (…)` DENTRO do CREATE TABLE — a forma que a sonda de 22/12 não via
 * (lição do auction_lot_dispatch_outboxes, 20261216000000:149–150). Varredura por equilíbrio de
 * parênteses, ciente de aspas simples.
 */
function capturarConstraintsInline(sqlLimpo: string, arquivo: string): Map<string, Indice> {
  const achados = new Map<string, Indice>();
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?public"?\s*\.\s*)?"?(\w+)"?\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sqlLimpo)) !== null) {
    const tabela = m[1] ?? "";
    let i = re.lastIndex;
    const inicio = i;
    let profundidade = 1;
    let emString = false;
    while (i < sqlLimpo.length && profundidade > 0) {
      const c = sqlLimpo[i];
      if (emString) {
        if (c === "'") {
          if (sqlLimpo[i + 1] === "'") i += 1;
          else emString = false;
        }
      } else if (c === "'") emString = true;
      else if (c === "(") profundidade += 1;
      else if (c === ")") profundidade -= 1;
      i += 1;
    }
    const corpo = sqlLimpo.slice(inicio, Math.max(inicio, i - 1));
    for (const c of corpo.matchAll(/CONSTRAINT\s+"?(\w+)"?\s+UNIQUE\s*\(([^)]*)\)/gi)) {
      if (c[1] && tabela) achados.set(c[1], { tabela, cols: colunasDoIndice(c[2] ?? ""), where: "", arquivo });
    }
    re.lastIndex = i;
  }
  return achados;
}

/** As migrações são a autoridade do que está VIVO (CREATE/DROP de índice e de constraint, em ordem). */
function lerMigracoes(dir: string) {
  const vivos = new Map<string, Indice>();
  const checks = new Map<string, string>();
  const pastas = readdirSync(dir)
    .filter((p) => /^\d+_/.test(p))
    .sort();
  for (const pasta of pastas) {
    let sql: string;
    try {
      sql = readFileSync(path.join(dir, pasta, "migration.sql"), "utf8");
    } catch {
      continue;
    }
    const limpo = limparSql(sql);
    for (const [, nome, predicado] of limpo.matchAll(
      /ADD\s+CONSTRAINT\s+"?(\w+)"?\s+CHECK\s*([\s\S]*?)(?=,\s*ADD\s|;)/gi,
    )) {
      if (nome && predicado) checks.set(nome, normalizarPredicado(predicado));
    }
    for (const m of limpo.matchAll(
      /CREATE\s+UNIQUE\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?([\w.]+)"?\s+ON\s+(?:"?public"?\s*\.\s*)?"?(\w+)"?\s*\(([^)]*)\)([\s\S]*?);/gi,
    )) {
      const bruto = m[1] ?? "";
      const nome = bruto.includes(".") ? (bruto.split(".").pop() ?? bruto) : bruto;
      const cauda = m[4] ?? "";
      const onde = cauda.match(/WHERE([\s\S]*)$/i);
      if (!nome || !m[2]) continue;
      vivos.set(nome, {
        tabela: m[2],
        cols: colunasDoIndice(m[3] ?? ""),
        where: onde && onde[1] ? onde[1].replace(/\s+/g, " ").trim() : "",
        arquivo: pasta,
      });
    }
    for (const [, tabela, acoes] of limpo.matchAll(
      /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:"?public"?\s*\.\s*)?"?(\w+)"?\s+([^;]+);/gi,
    )) {
      if (!tabela || !acoes) continue;
      for (const [, nome, colunas] of acoes.matchAll(/ADD\s+CONSTRAINT\s+"?([\w.]+)"?\s+UNIQUE\s*\(([^)]*)\)/gi)) {
        if (nome && colunas) vivos.set(nome, { tabela, cols: colunasDoIndice(colunas), where: "", arquivo: pasta });
      }
    }
    for (const [nome, v] of capturarConstraintsInline(limpo, pasta)) vivos.set(nome, v);
    for (const m of limpo.matchAll(/DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?"?(?:public\s*\.\s*)?"?(\w+)"?/gi)) {
      if (m[1]) vivos.delete(m[1]);
    }
    for (const m of limpo.matchAll(
      /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:"?public"?\s*\.\s*)?"?(\w+)"?\s+DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?/gi,
    )) {
      if (m[2]) {
        vivos.delete(m[2]);
        checks.delete(m[2]);
      }
    }
  }
  return { vivos, checks };
}

function normalizarPredicado(sql: string): string {
  return sql.replace(/"/g, "").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
}

// A chave de ator cobre o balcão, e a chave de recibo/ato cobre a baixa pública online.
function provarChavesDePagamento(
  tabelas: Map<string, Tabela>,
  vivos: Map<string, Indice>,
  checks: Map<string, string>,
): ReadonlySet<Indice> {
  const conferirIndice = (nome: string, tabela: string, cols: string[], where: string): Indice => {
    const indice = vivos.get(nome);
    assert.ok(indice, nome);
    assert.deepEqual({ tabela: indice.tabela, cols: indice.cols, where: normalizarPredicado(indice.where) },
      { tabela, cols, where }, nome);
    return indice;
  };
  const conferirCheck = (nome: string, predicado: string) => {
    assert.equal(checks.get(nome), normalizarPredicado(predicado), nome);
  };
  const conferirObrigatorias = (tabela: string, campos: string[]) => {
    for (const campo of campos) assert.equal(tabelas.get(tabela)?.campos.get(campo)?.nullable, false, `${tabela}.${campo}`);
  };

  const intencoes = "impound_payment_intents";
  const chavePublica = conferirIndice("impound_payment_intents_public_action_key", intencoes,
    ["tenant_id", "process_id", "public_principal_id", "client_action_id"], "public_principal_id IS NOT NULL");
  conferirObrigatorias(intencoes, ["tenant_id", "process_id"]);
  conferirCheck("impound_payment_intents_public_author_chk",
    "(public_principal_id IS NULL OR (created_by IS NULL AND client_action_id IS NOT NULL))");

  const quitacoes = "impound_manual_settlements";
  const chaveDoAtor = conferirIndice("impound_manual_settlements_actor_action_key", quitacoes,
    ["tenant_id", "actor_user_id", "client_action_id"], "");
  conferirObrigatorias(quitacoes, ["tenant_id", "client_action_id", "origin"]);
  conferirCheck("impound_manual_settlements_author_chk", `(
    (public_principal_id IS NULL AND actor_user_id IS NOT NULL AND created_by IS NOT NULL)
    OR (public_principal_id IS NOT NULL AND actor_user_id IS NULL AND created_by IS NULL
      AND origin = 'online' AND payment_intent_id IS NOT NULL)
  )`);
  conferirIndice("impound_manual_settlements_online_act_key", quitacoes, ["tenant_id", "receipt_id", "act_n"], "");
  conferirCheck("impound_manual_settlements_online_chk", `(
    (origin = 'counter' AND payment_intent_id IS NULL AND receipt_id IS NULL AND act_n IS NULL AND posting_date IS NULL)
    OR (origin = 'online' AND payment_intent_id IS NOT NULL AND receipt_id IS NOT NULL
      AND act_n IS NOT NULL AND act_n >= 1 AND posting_date IS NOT NULL)
  )`);
  return new Set([chavePublica, chaveDoAtor]);
}

/** A coluna está pinçada no WHERE do índice parcial (`IS NULL` ou `IS NOT NULL`), sem ligar para aspas? */
function pincada(col: string, where: string): boolean {
  return new RegExp(`\\b${col}\\s+IS\\s+(NOT\\s+)?NULL`, "i").test(where.replace(/"/g, ""));
}

/** Colunas do índice que podem ser nulas e o WHERE não pinça. Constraint não tem WHERE: nula = furo. */
function furos(indice: Indice, tabelas: Map<string, Tabela>): string[] {
  const t = tabelas.get(indice.tabela);
  if (!t) return [];
  return indice.cols.filter((c) => t.campos.get(c)?.nullable && !pincada(c, indice.where));
}

/**
 * Semântica (medida com a sonda de 22/12): a tabela entra na exceção quando QUALQUER coluna de chave
 * tem cobertura furada (mesmo que exista um índice sólido ao lado — caso do financial_entries, cujo
 * índice do título não pinca title_id) ou não tem cobertura nenhuma.
 */
function classificar(
  tabelas: Map<string, Tabela>,
  vivos: Map<string, Indice>,
  chavesComDominioComprovado: ReadonlySet<Indice>,
): Censo {
  const protegidas: string[] = [];
  const furadas: string[] = [];
  const semIndice: string[] = [];
  for (const [tabela, t] of tabelas) {
    const chaves = CHAVES.filter((c) => t.campos.has(c));
    if (!chaves.length) continue;
    let temSolido = false;
    let temFurado = false;
    for (const c of chaves) {
      if (t.pk.includes(c) && !t.campos.get(c)?.nullable) temSolido = true;
    }
    for (const v of vivos.values()) {
      if (v.tabela !== tabela) continue;
      if (!v.cols.some((c) => chaves.includes(c))) continue;
      if (!chavesComDominioComprovado.has(v) && furos(v, tabelas).length) temFurado = true;
      else temSolido = true;
    }
    if (temFurado) furadas.push(tabela);
    else if (temSolido) protegidas.push(tabela);
    else semIndice.push(tabela);
  }
  return { protegidas: protegidas.sort(), furadas: furadas.sort(), semIndice: semIndice.sort() };
}

test("T-12 toda chave de repetição tem índice sem coluna que pode ser nula", () => {
  const root = raizDoRepo();
  const tabelas = lerSchema(readFileSync(path.join(root, "prisma/schema.prisma"), "utf8"));
  const { vivos, checks } = lerMigracoes(path.join(root, "prisma/migrations"));
  const chavesComDominioComprovado = provarChavesDePagamento(tabelas, vivos, checks);
  const censo = classificar(tabelas, vivos, chavesComDominioComprovado);

  const predicadosAlterados = [
    ["impound_payment_intents_public_author_chk", " AND client_action_id IS NOT NULL"],
    ["impound_manual_settlements_author_chk", " AND origin = 'online'"],
    ["impound_manual_settlements_online_chk", " AND receipt_id IS NOT NULL"],
  ] as const;
  for (const [nome, trecho] of predicadosAlterados) {
    const mutado = new Map(checks);
    const original = mutado.get(nome);
    assert.ok(original?.includes(trecho), nome);
    mutado.set(nome, original!.replace(trecho, ""));
    assert.throws(() => provarChavesDePagamento(tabelas, vivos, mutado), { message: new RegExp(nome) });
  }
  const semChaveDeAto = new Map(vivos);
  semChaveDeAto.delete("impound_manual_settlements_online_act_key");
  assert.throws(() => provarChavesDePagamento(tabelas, semChaveDeAto, checks),
    { message: /impound_manual_settlements_online_act_key/ });
  const uniao = [...new Set([...censo.furadas, ...censo.semIndice])].sort();

  // 1) A lista viva é EXATAMENTE a exceção razonada (C-08 + §5). Tabela nova furada, ou chave nova
  //    sem índice, reprova aqui — é a classe que não pode voltar (CA-06). M-15 (tirar
  //    financial_titles da lista) mata este teste — a mutação era sobre
  //    professional_statement_entries até o merge do trem-2212c tirá-la do censo (ver EXCECOES).
  assert.deepEqual(
    uniao,
    Object.keys(EXCECOES).sort(),
    "censo de chaves furadas/sem índice diverge da lista razoada do plano (C-08)",
  );

  // 2) A categoria de cada exceção bate com o motivo declarado (furada × sem índice).
  assert.deepEqual(
    censo.furadas,
    ["field_dispatches", "financial_entries", "notifications", "release_authority_reversals"],
    "índices furados medidos pela sonda de 22/12",
  );
  assert.deepEqual(
    censo.semIndice,
    ["financial_titles"],
    "chaves sem índice medidas pela sonda de 22/12 (professional_statement_entries ganhou índice em 20261222230000)",
  );

  // 3) O índice citado no motivo de financial_entries EXISTE, é sólido e cobre a chave do avulso.
  //    Controle vermelho: antes da migração C-03 (20261223140001) ele não existe.
  const avulso = vivos.get("financial_entries_avulso_client_action_active_key");
  assert.ok(avulso, "o índice do avulso citado na exceção de financial_entries não existe nas migrações");
  assert.equal(avulso.tabela, "financial_entries");
  assert.deepEqual(avulso.cols, ["tenant_id", "client_action_id"]);
  assert.deepEqual(furos(avulso, tabelas), [], "o índice do avulso não pode ter coluna nula fora do WHERE");

  // 4) Controles sintéticos do classificador (o parser não pode regredir em silêncio).
  const sinteticas = new Map<string, Tabela>([
    [
      "t_sintetica",
      {
        campos: new Map<string, Campo>([
          ["tenant_id", { nullable: false }],
          ["client_action_id", { nullable: true }],
          ["title_id", { nullable: true }],
          ["deleted_at", { nullable: true }],
        ]),
        pk: [],
      },
    ],
  ]);
  assert.deepEqual(
    furos({ tabela: "t_sintetica", cols: ["tenant_id", "client_action_id"], where: "", arquivo: "sintetico" }, sinteticas),
    ["client_action_id"],
    "índice único sem WHERE sobre coluna nula é furado",
  );
  assert.deepEqual(
    furos(
      {
        tabela: "t_sintetica",
        cols: ["tenant_id", "client_action_id"],
        where: "client_action_id IS NOT NULL AND deleted_at IS NULL",
        arquivo: "sintetico",
      },
      sinteticas,
    ),
    [],
    "WHERE que pinça as colunas nulas torna o índice sólido",
  );
  assert.deepEqual(
    furos(
      {
        tabela: "t_sintetica",
        cols: ["tenant_id", "title_id", "client_action_id"],
        where: "client_action_id IS NOT NULL AND deleted_at IS NULL",
        arquivo: "sintetico",
      },
      sinteticas,
    ),
    ["title_id"],
    "coluna nula fora do WHERE fura o índice (o caso do índice do título)",
  );
  // CONSTRAINT UNIQUE inline dentro do CREATE TABLE (a forma que a sonda não via).
  const inline = capturarConstraintsInline(
    limparSql(
      'CREATE TABLE "public"."t_sintetica" (\n  "id" UUID NOT NULL,\n  "client_action_id" TEXT NOT NULL,\n  CONSTRAINT "t_sintetica_client_action_id_key" UNIQUE ("client_action_id")\n);',
    ),
    "sintetico",
  );
  assert.equal(inline.size, 1, "CONSTRAINT UNIQUE inline no CREATE TABLE tem de ser capturada");
  assert.deepEqual(inline.get("t_sintetica_client_action_id_key")?.cols, ["client_action_id"]);
  assert.equal(inline.get("t_sintetica_client_action_id_key")?.tabela, "t_sintetica");
  // Corpo dollar-quoted não vira DDL vivo (o C-03 tem `DO $avulso$`).
  assert.ok(
    !limparSql('DO $avulso$ CREATE UNIQUE INDEX "fantasma" ON "x" ("y"); $avulso$').includes("fantasma"),
    "DDL dentro de dollar-quote não conta como índice vivo",
  );
});
