// B-GRV-AVULSO-REENVIO — T-09: drill da migração 20261224050000_financial_entries_avulso_action_key.
//
// Propriedades medidas (todas dentro de transações BEGIN…ROLLBACK — nada de resíduo):
//   1. deduplicação: de 3 cópias ativas da MESMA chave por organização, a MAIS ANTIGA (ORDER BY
//      created_at, id) conserva a chave; as cópias viram `<chave>:repetido:<id>`. M-13 morre aqui.
//   2. nada é apagado nem somado: contagem, soma de amount e TODAS as outras colunas
//      (description, occurred_at, created_at, updated_at, account_id, deleted_at) preservadas.
//   3. linhas fora do alvo intocadas: chave NULL, deleted_at preenchido e title_id NOT NULL
//      (o índice antigo (tenant,title,client_action) continua cobrindo o caminho com título).
//   4. o índice novo existe com a definição COMPLETA esperada (UNIQUE, colunas, WHERE parcial).
//   5. falha em QUALQUER prefixo do corpo não deixa resíduo (marcação nem índice).
//   6. o SQL de rollback do comentário da migração restaura as chaves e derruba o índice.
//   7. o corpo roda como DONO da tabela SEM BYPASSRLS: a FORCE RLS de financial_entries exige o
//      set_config('app.current_tenant_id',…) por organização — sem ele o loop não enxerga NENHUMA
//      linha, nada é marcado e o CREATE UNIQUE INDEX falha nos duplicados físicos. M-12 morre aqui.
//
// P-FLAKY (decisão declarada): diferente do leg-m04-03b, o FIXTURE é commitado como superusuário e
// apagado no finally. Motivo: as fases B/C precisam de transações próprias com retry de lock, e um
// fixture commitado só polui suíte concorrente se as asserções forem globais — aqui TODA medição é
// `WHERE tenant_id = ANY(…)` sobre organizações aleatórias que nenhuma outra suíte conhece.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
const migrationUrl = new URL(
  "../prisma/migrations/20261224050000_financial_entries_avulso_action_key/migration.sql",
  import.meta.url,
);
const INDEX = "financial_entries_avulso_client_action_active_key";
// Definição COMPLETA, como o pg_get_indexdef a escreve (aspas opcionais por robustez de versão).
const INDEXDEF_COMPLETA =
  /^CREATE UNIQUE INDEX "?financial_entries_avulso_client_action_active_key"? ON "?public"?\.?"financial_entries"? USING btree \(tenant_id, client_action_id\) WHERE \(\(title_id IS NULL\) AND \(client_action_id IS NOT NULL\) AND \(deleted_at IS NULL\)\)$/;

// Separa o corpo em sentenças respeitando o dollar-quote do DO $avulso$…$avulso$ (um split por ";"
// ingênuo quebraria o bloco por dentro).
function statementsOf(bodyText: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let inDollar = false;
  for (const line of bodyText.split(/\r?\n/)) {
    current.push(line);
    if (((line.match(/\$avulso\$/g) ?? []).length % 2) === 1) inDollar = !inDollar;
    if (!inDollar && line.trimEnd().endsWith(";")) {
      const stmt = current.join("\n").trim();
      if (stmt !== "" && !stmt.split("\n").every((l) => l.trimStart().startsWith("--"))) out.push(stmt);
      current = [];
    }
  }
  return out;
}

// Extrai o SQL de rollback do comentário da migração (linhas "--   …" após "-- ROLLBACK"),
// descartando o BEGIN/COMMIT do próprio comentário — o drill roda dentro da SUA transação.
function rollbackOf(sqlText: string): string {
  const lines = sqlText.split(/\r?\n/);
  const first = lines.findIndex((l) => l.startsWith("-- ROLLBACK"));
  assert.ok(first >= 0, "a migração documenta o ROLLBACK em comentário");
  const out: string[] = [];
  for (const line of lines.slice(first + 1)) {
    if (!line.startsWith("--")) break;
    const stripped = line.replace(/^--\s?/, "").trim();
    if (stripped === "" || /^(BEGIN|COMMIT);$/i.test(stripped)) continue;
    out.push(line.replace(/^--\s?/, ""));
  }
  assert.ok(out.length >= 2, "o rollback do comentário tem DROP INDEX e UPDATE");
  return out.join("\n");
}

async function withRetry(fn: () => Promise<void>): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await fn();
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "40001" || code === "40P01" || code === "55P03" || code === "23503") {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 125 * attempt));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

if (!connectionString) {
  test("B-GRV-AVULSO-REENVIO drill exige DATABASE_URL (rode com o cluster descartável)", {
    skip: "DATABASE_URL ausente",
  });
} else {
  test("T-09 drill: deduplica por organização sob FORCE RLS, preserva tudo, falha sem resíduo e rollback restaura", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

    const sql = await readFile(migrationUrl, "utf8");
    const start = sql.indexOf("BEGIN;");
    const end = sql.lastIndexOf("COMMIT;");
    assert.ok(start >= 0 && end > start, "a migração tem BEGIN/COMMIT explícitos");
    const statements = statementsOf(sql.slice(start + "BEGIN;".length, end));
    assert.ok(statements.length >= 4, "o corpo tem SET LOCAL, LOCK, DO e CREATE INDEX");
    assert.match(statements[statements.length - 1], /CREATE UNIQUE INDEX/, "a última sentença cria o índice");
    const rollbackSql = rollbackOf(sql);

    const db = createPrismaClient(connectionString);
    const raw = new Client({ connectionString });
    await raw.connect();
    let restrictedRole: { roleName: string; drop(): Promise<void> } | undefined;

    const suffix = randomUUID().slice(0, 8);
    const t1 = randomUUID();
    const t2 = randomUUID();
    const a1 = randomUUID();
    const a2 = randomUUID();
    const ti1 = randomUUID();
    const chave = `drill-${suffix}`;
    const e1 = randomUUID(); // avulso mais ANTIGO — conserva a chave
    const e2 = randomUUID(); // cópia → :repetido:
    const e3 = randomUUID(); // cópia → :repetido:
    const e4 = randomUUID(); // mesma chave, deleted_at preenchido → intocada
    const e5 = randomUUID(); // chave NULL → intocada
    const e6 = randomUUID(); // mesma chave COM título → intocada (índice antigo cobre)
    const f1 = randomUUID(); // organização 2: mais antigo
    const f2 = randomUUID(); // organização 2: cópia
    const f3 = randomUUID(); // organização 2: cópia
    const escopo = [t1, t2];

    const retrato = async () => {
      const { rows } = await raw.query(
        `SELECT id::text, client_action_id, amount, description, occurred_at, created_at, updated_at,
                account_id::text, title_id::text, deleted_at, direction, payment_method, competencia
           FROM financial_entries WHERE tenant_id = ANY($1::uuid[]) ORDER BY id`,
        [escopo],
      );
      return rows;
    };
    const chaves = (rows: Array<{ id: string; client_action_id: string | null }>) =>
      Object.fromEntries(rows.map((r) => [r.id, r.client_action_id]));
    const indices = async () => {
      const { rows } = await raw.query(
        `SELECT indexname, indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = 'financial_entries' ORDER BY indexname`,
      );
      return rows;
    };
    // O GUC de tenant fica DESSETADO na sessão: é isso que torna visível a FORCE RLS (sonda da fase A).
    const marcarDono = async (roleName: string) => {
      await raw.query(`ALTER TABLE financial_entries OWNER TO "${roleName}"`);
    };

    let indicesAntes: Array<{ indexname: string; indexdef: string }> = [];
    let deployedIndexdef: string | undefined;
    try {
      const restricted = await createEphemeralRole(db, connectionString);
      restrictedRole = restricted;
      // Armadilha (5) do plano: se o papel fosse superusuário ou BYPASSRLS, a FORCE RLS não valeria
      // e o M-12 (remover o set_config) sobreviveria ao drill.
      const { rows: attrs } = await raw.query(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        [restricted.roleName],
      );
      assert.deepEqual(attrs, [{ rolsuper: false, rolbypassrls: false }], "dono efêmero SEM superuser e SEM bypassrls");

      // Fixture commitado como superusuário (bypassa FORCE RLS); limpeza no finally.
      await raw.query(
        `INSERT INTO tenants (id, name, slug) VALUES ($1, 'Drill A', $3), ($2, 'Drill B', $4)`,
        [t1, t2, `drill-a-${suffix}`, `drill-b-${suffix}`],
      );
      await raw.query(
        `INSERT INTO financial_accounts (id, tenant_id, name, kind) VALUES ($1, $3, 'Caixa A', 'cash'), ($2, $4, 'Caixa B', 'cash')`,
        [a1, a2, t1, t2],
      );
      await raw.query(
        `INSERT INTO financial_titles (id, tenant_id, direction, party_type, party_name, amount, due_date, competencia)
         VALUES ($1, $2, 'receivable', 'customer', 'Cliente Drill', 60.00, now(), '2026-12')`,
        [ti1, t1],
      );
      // O deploy JÁ criou o índice; removê-lo aqui encena o estado pré-migração — os duplicados do
      // fixture (e1-e3, f1-f3) só cabem sem o índice único parcial. O indexdef deployado é capturado
      // ANTES do drop: a FASE A compara o índice recriado pela migração com ele, e o teardown o restaura.
      deployedIndexdef = (await indices()).find((i) => i.indexname === INDEX)?.indexdef;
      await raw.query(`DROP INDEX IF EXISTS "${INDEX}"`);
      const linhas: Array<[string, string, string | null, number, string | null, string, string | null]> = [
        [e1, t1, a1, 10, chave, "3 hours", null],
        [e2, t1, a1, 20, chave, "2 hours", null],
        [e3, t1, a1, 30, chave, "1 hour", null],
        [e4, t1, a1, 40, chave, "1 hour", "deleted"],
        [e5, t1, a1, 50, null, "1 hour", null],
        [f1, t2, a2, 10, chave, "3 hours", null],
        [f2, t2, a2, 20, chave, "2 hours", null],
        [f3, t2, a2, 30, chave, "1 hour", null],
      ];
      for (const [id, tenant, conta, valor, key, idade, deleted] of linhas) {
        await raw.query(
          `INSERT INTO financial_entries
             (id, tenant_id, account_id, title_id, direction, amount, payment_method, category,
              occurred_at, competencia, description, client_action_id, created_by,
              created_at, updated_at, deleted_at)
           VALUES ($1, $2, $3, NULL, 'in', $4, 'pix', 'drill',
                   now() - $5::interval, '2026-12', $6, $7, $8,
                   now() - $5::interval, now() - '9 hours'::interval,
                   CASE WHEN $9 = 'deleted' THEN now() ELSE NULL END)`,
          [id, tenant, conta, valor, idade, `drill ${valor}`, key, randomUUID(), deleted],
        );
      }
      await raw.query(
        `INSERT INTO financial_entries
           (id, tenant_id, account_id, title_id, direction, amount, payment_method, category,
            occurred_at, competencia, description, client_action_id, created_by,
            created_at, updated_at, deleted_at)
         VALUES ($1, $2, $3, $4, 'in', 60, 'pix', 'drill', now() - '1 hour'::interval, '2026-12',
                 'drill titulo', $5, $6, now() - '1 hour'::interval, now() - '9 hours'::interval, NULL)`,
        [e6, t1, a1, ti1, chave, randomUUID()],
      );

      const antes = await retrato();
      indicesAntes = await indices();
      const totalAntes = await raw.query(
        `SELECT count(*)::int AS n, sum(amount)::numeric AS s FROM financial_entries WHERE tenant_id = ANY($1::uuid[])`,
        [escopo],
      );
      assert.deepEqual(totalAntes.rows[0], { n: 9, s: "270.00" }, "fixture: 9 linhas, soma 270");

      const semResiduo = async (fase: string) => {
        // Mede como SUPERUSUÁRIO: o SET ROLE sobrevive ao ROLLBACK (é de sessão, não de transação).
        await raw.query("RESET ROLE").catch(() => undefined);
        const agora = await retrato();
        assert.deepEqual(chaves(agora), chaves(antes), `${fase}: nenhuma chave mudou (sem resíduo)`);
        assert.deepEqual(await indices(), indicesAntes, `${fase}: índices de financial_entries intactos`);
      };

      // FASE A — corpo inteiro como dono sem BYPASSRLS: dedup por organização + índice novo.
      await withRetry(async () => {
        try {
          await raw.query("BEGIN");
          await marcarDono(restricted.roleName);
          await raw.query(`SET ROLE "${restricted.roleName}"`);
          // Prova da FORCE RLS: sem set_config de tenant, o dono sem BYPASSRLS NÃO vê as linhas —
          // é exatamente por isso que a remoção do set_config (M-12) quebra o CREATE UNIQUE INDEX.
          const invisivel = await raw.query(
            `SELECT count(*)::int AS n FROM financial_entries WHERE tenant_id = ANY($1::uuid[])`,
            [escopo],
          );
          assert.equal(invisivel.rows[0].n, 0, "dono sem BYPASSRLS e sem tenant não enxerga nada (RLS forçada)");
          // O deploy já criou o índice; dentro da transação ele é removido para o corpo recriá-lo.
          await raw.query(`DROP INDEX IF EXISTS "${INDEX}"`);
          for (const statement of statements) await raw.query(statement);
          await raw.query("RESET ROLE");

          const depois = await retrato();
          assert.deepEqual(chaves(depois), {
            ...chaves(antes),
            [e2]: `${chave}:repetido:${e2}`,
            [e3]: `${chave}:repetido:${e3}`,
            [f2]: `${chave}:repetido:${f2}`,
            [f3]: `${chave}:repetido:${f3}`,
          }, "a MAIS ANTIGA de cada organização conserva a chave; cópias viram :repetido:<id> (M-13)");
          // Nada além de client_action_id muda: contagem, soma e todas as outras colunas.
          const porId = (rows: Array<Record<string, unknown>>) => Object.fromEntries(rows.map((r) => [r.id, r]));
          const antesById = porId(antes as Array<Record<string, unknown>>);
          for (const row of depois as Array<Record<string, unknown>>) {
            const prev = antesById[row.id as string];
            for (const coluna of Object.keys(prev)) {
              if (coluna === "client_action_id") continue;
              assert.deepEqual(row[coluna], prev[coluna], `coluna ${coluna} da linha ${row.id as string} preservada`);
            }
          }
          const totalDepois = await raw.query(
            `SELECT count(*)::int AS n, sum(amount)::numeric AS s FROM financial_entries WHERE tenant_id = ANY($1::uuid[])`,
            [escopo],
          );
          assert.deepEqual(totalDepois.rows[0], totalAntes.rows[0], "nada apagado nem somado: contagem e soma preservadas");

          const indiceNovo = (await indices()).find((i) => i.indexname === INDEX);
          assert.ok(indiceNovo, "o índice novo existe após o corpo");
          assert.match(indiceNovo.indexdef, INDEXDEF_COMPLETA, "definição COMPLETA do índice (UNIQUE, colunas, WHERE parcial)");
          if (deployedIndexdef !== undefined) {
            assert.equal(indiceNovo.indexdef, deployedIndexdef, "idêntico ao índice que o deploy cria");
          }
          await raw.query("ROLLBACK");
        } catch (error) {
          await raw.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      });
      await semResiduo("fase A (rollback)");

      // FASE B — falha em QUALQUER prefixo do corpo não deixa resíduo.
      for (let i = 1; i <= statements.length; i += 1) {
        await withRetry(async () => {
          try {
            await raw.query("BEGIN");
            await marcarDono(restricted.roleName);
            await raw.query(`SET ROLE "${restricted.roleName}"`);
            await raw.query(`DROP INDEX IF EXISTS "${INDEX}"`);
            for (const statement of statements.slice(0, i)) await raw.query(statement);
            // "falha" aqui = a transação aborta ANTES do COMMIT da migração:
            await raw.query("ROLLBACK");
          } catch (error) {
            await raw.query("ROLLBACK").catch(() => undefined);
            throw error;
          }
        });
        await semResiduo(`fase B prefixo ${i}/${statements.length}`);
      }

      // FASE C — o rollback do comentário restaura as chaves e derruba o índice.
      await withRetry(async () => {
        try {
          await raw.query("BEGIN");
          await marcarDono(restricted.roleName);
          await raw.query(`SET ROLE "${restricted.roleName}"`);
          await raw.query(`DROP INDEX IF EXISTS "${INDEX}"`);
          for (const statement of statements) await raw.query(statement);
          await raw.query("RESET ROLE");
          await raw.query(rollbackSql);
          const restaurado = await retrato();
          assert.deepEqual(chaves(restaurado), chaves(antes), "rollback do comentário devolve TODAS as chaves originais");
          assert.ok(
            !(await indices()).some((i) => i.indexname === INDEX),
            "rollback do comentário derruba o índice",
          );
          await raw.query("ROLLBACK");
        } catch (error) {
          await raw.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      });
      await semResiduo("fase C (rollback)");
    } finally {
      await raw.query("RESET ROLE").catch(() => undefined);
      await raw.query("ROLLBACK").catch(() => undefined);
      // Limpeza do fixture commitado, na ordem das FKs (RESTRICT).
      await raw
        .query(`DELETE FROM financial_entries WHERE tenant_id = ANY($1::uuid[])`, [escopo])
        .catch(() => undefined);
      await raw.query(`DELETE FROM financial_titles WHERE id = $1`, [ti1]).catch(() => undefined);
      await raw.query(`DELETE FROM financial_accounts WHERE id = ANY($1::uuid[])`, [[a1, a2]]).catch(() => undefined);
      await raw.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [escopo]).catch(() => undefined);
      const resto = await raw
        .query(`SELECT count(*)::int AS n FROM financial_entries WHERE tenant_id = ANY($1::uuid[])`, [escopo])
        .catch(() => ({ rows: [{ n: -1 }] }));
      assert.equal(resto.rows[0].n, 0, "nenhuma linha do fixture sobrevive ao drill");
      // Restaura o índice que o setup removeu (todas as fases rolaram back e o fixture foi apagado) —
      // o banco fica como o deploy deixou, para as execuções seguintes (a T-03 exige o índice vivo).
      if (deployedIndexdef !== undefined) await raw.query(deployedIndexdef).catch(() => undefined);
      await raw.end().catch(() => undefined);
      if (restrictedRole) await restrictedRole.drop().catch(() => undefined);
      await db.$disconnect().catch(() => undefined);
    }
  });
}
