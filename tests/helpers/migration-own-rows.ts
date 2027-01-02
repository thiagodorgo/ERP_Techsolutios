import type { PrismaClient } from "@prisma/client";
import { databaseErrorCodes } from "../../src/database/transient-db-error.js";

// -----------------------------------------------------------------------------------------------
// P-DRILL-CONTAGEM-GLOBAL — idempotência de migração de grant medida SÓ no que a migração escreve.
//
// O drill antigo contava `permissions` e `role_permissions` do BANCO INTEIRO antes e depois de reaplicar o corpo.
// Com outros testes criando papéis em paralelo, a contagem global andava sozinha (ex.: rp 2788 contra 2786) e o
// teste ficava vermelho sem que a migração tivesse feito nada errado.
//
// Aqui o que se compara é o CONJUNTO DE LINHAS da chave da migração (a permissão e as concessões dela, com o id de
// cada linha), dentro de uma transação REPEATABLE READ: o instantâneo é um só, então escrita de outro teste, feita
// depois do início, não existe nem para o "antes" nem para o "depois". A transação termina sempre em ROLLBACK, de
// modo que o teste não deixa nada para trás. Sem espera nem tolerância numérica. Só o 40P01 da aquisição
// da trava, antes do instantâneo, permite recomeçar numa transação nova (até três tentativas).
//
// A única adição aceita é a que o contrato da migração manda fazer: dar a um papel que JÁ existia no instantâneo, no
// alcance da migração e na lista DAQUELA permissão, a concessão que ele ainda não tinha (papel criado por outro teste
// um instante antes). O alcance tem de ser o do SQL: `global` se a migração filtra `tenant_id IS NULL`, `all` se ela
// concede a todo papel da chave, inclusive o de organização. Compara-se o par (papel, permissão), uma vez cada: papel
// fora da lista ou do alcance, chave a mais, linha repetida, removida ou reescrita (id diferente) é reportado.
// -----------------------------------------------------------------------------------------------

export interface OwnRow {
  readonly kind: "permission" | "grant";
  readonly id: string;
  readonly roleId: string | null;
  readonly permissionKey: string;
}

/** Quem a migração alcança: só papel global (`tenant_id IS NULL`) ou todo papel da chave, também o de organização. */
export type GrantScope = "global" | "all";

export interface OwnRowsReport {
  readonly before: readonly OwnRow[];
  readonly after: readonly OwnRow[];
  /** Linhas do "antes" que não estão iguais no "depois" (apagadas ou reescritas com outro id). */
  readonly lost: readonly OwnRow[];
  /** Linhas novas que a migração NÃO tem o direito de criar. */
  readonly unexpected: readonly OwnRow[];
}

type Db = Pick<PrismaClient, "$transaction">;

class RollbackWithReport extends Error {
  constructor(readonly report: OwnRowsReport) {
    super("rollback-with-report");
  }
}

const ROWS_SQL = `
  SELECT 'permission' AS kind, p.id::text AS id, NULL::text AS role_id, p.key AS permission_key
    FROM permissions p
   WHERE p.key = ANY($1::text[])
  UNION ALL
  SELECT 'grant', rp.id::text, rp.role_id::text, p.key
    FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.key = ANY($1::text[])
   ORDER BY 1, 2`;

const rowKey = (row: OwnRow): string => `${row.kind}|${row.id}|${row.roleId ?? ""}|${row.permissionKey}`;
const pairKey = (roleId: string | null, permissionKey: string): string => `${roleId ?? ""}|${permissionKey}`;

async function reapplyOwnRowsAttempt(
  db: Db,
  input: {
    /** Permissão da migração → chaves de papel que ela pode conceder. */
    readonly grants: Readonly<Record<string, readonly string[]>>;
    readonly scope: GrantScope;
    readonly statements: readonly string[];
    /** Arranjo na mesma transação, ANTES do instantâneo; some no ROLLBACK. */
    readonly arrange?: readonly string[];
  },
): Promise<OwnRowsReport> {
  try {
    await db.$transaction(
      async (tx) => {
        const read = async (): Promise<OwnRow[]> =>
          (
            (await tx.$queryRawUnsafe(ROWS_SQL, Object.keys(input.grants))) as Array<{
              kind: OwnRow["kind"];
              id: string;
              role_id: string | null;
              permission_key: string;
            }>
          ).map((row) => ({ kind: row.kind, id: row.id, roleId: row.role_id, permissionKey: row.permission_key }));

        // A fotografia nasce depois da trava. Outra suíte pode atualizar a permissão ou criar a mesma concessão
        // sem escrever em roles; nesse caso só travar roles não impede o 40001 do ON CONFLICT do replay.
        // O provisionamento escreve permissions antes de roles; já o drill M09-06 trava roles antes de
        // escrever permissions. O LOCK com três tabelas não é atômico: pode formar um ciclo entre eles.
        // Só esta aquisição pode ser repetida, ainda sem fotografia, arranjo ou corpo executados.
        try {
          await tx.$executeRaw`LOCK TABLE permissions, roles, role_permissions IN SHARE ROW EXCLUSIVE MODE`;
        } catch (error) {
          if (databaseErrorCodes(error).includes("40P01")) throw new LockDeadlock(error);
          throw error;
        }
        for (const statement of input.arrange ?? []) await tx.$executeRawUnsafe(statement);

        const before = await read();
        const roles = (await tx.$queryRawUnsafe(`SELECT id::text AS id, key, tenant_id IS NULL AS global FROM roles`)) as Array<{
          id: string;
          key: string;
          global: boolean;
        }>;
        // Pares (papel, permissão) que a migração tem de criar: papel já existente, no alcance, na lista, ainda sem a concessão.
        const missingGrants = new Set(
          Object.entries(input.grants).flatMap(([permissionKey, roleKeys]) =>
            roles
              .filter((role) => roleKeys.includes(role.key) && (input.scope === "all" || role.global))
              .map((role) => pairKey(role.id, permissionKey)),
          ),
        );
        for (const row of before) if (row.kind === "grant") missingGrants.delete(pairKey(row.roleId, row.permissionKey));

        for (const statement of input.statements) await tx.$executeRawUnsafe(statement);

        const after = await read();
        const afterKeys = new Set(after.map(rowKey));
        const beforeKeys = new Set(before.map(rowKey));
        const lost = before.filter((row) => !afterKeys.has(rowKey(row)));
        // `delete` devolve verdadeiro uma vez só por par: a segunda linha do mesmo par é inesperada.
        const unexpected = after.filter(
          (row) => !beforeKeys.has(rowKey(row)) && !(row.kind === "grant" && missingGrants.delete(pairKey(row.roleId, row.permissionKey))),
        );
        throw new RollbackWithReport({ before, after, lost, unexpected });
      },
      { isolationLevel: "RepeatableRead" },
    );
  } catch (error) {
    if (error instanceof RollbackWithReport) return error.report;
    throw error;
  }
  throw new Error("reapplyOwnRows: a transação terminou sem relatório");
}

class LockDeadlock extends Error {
  constructor(readonly original: unknown) {
    super("deadlock antes da fotografia");
  }
}

export async function reapplyOwnRows(...args: Parameters<typeof reapplyOwnRowsAttempt>): Promise<OwnRowsReport> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await reapplyOwnRowsAttempt(...args);
    } catch (error) {
      if (!(error instanceof LockDeadlock)) throw error;
      if (attempt === 3) throw error.original;
    }
  }
}
