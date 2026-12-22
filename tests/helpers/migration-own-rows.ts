import type { PrismaClient } from "@prisma/client";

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
// modo que o teste não deixa nada para trás. Sem espera, sem repetição, sem tolerância numérica.
//
// A única adição aceita é a que o contrato da migração manda fazer: conceder a um papel GLOBAL da lista dela que
// ainda não tinha a concessão (papel criado por outro teste um instante antes do instantâneo). Qualquer outra
// linha nova, linha removida ou linha reescrita (id diferente) é reportada.
// -----------------------------------------------------------------------------------------------

export interface OwnRow {
  readonly kind: "permission" | "grant";
  readonly id: string;
  readonly roleId: string | null;
}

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
  SELECT 'permission' AS kind, p.id::text AS id, NULL::text AS role_id
    FROM permissions p
   WHERE p.key = ANY($1::text[])
  UNION ALL
  SELECT 'grant', rp.id::text, rp.role_id::text
    FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.key = ANY($1::text[])
   ORDER BY 1, 2`;

const rowKey = (row: OwnRow): string => `${row.kind}|${row.id}|${row.roleId ?? ""}`;

export async function reapplyOwnRows(
  db: Db,
  input: { permissionKeys: readonly string[]; statements: readonly string[]; roleKeys: readonly string[] },
): Promise<OwnRowsReport> {
  try {
    await db.$transaction(
      async (tx) => {
        const read = async (): Promise<OwnRow[]> =>
          ((await tx.$queryRawUnsafe(ROWS_SQL, [...input.permissionKeys])) as Array<{ kind: OwnRow["kind"]; id: string; role_id: string | null }>).map(
            (row) => ({ kind: row.kind, id: row.id, roleId: row.role_id }),
          );

        const before = await read();
        const listedGlobalRoles = new Set(
          ((await tx.$queryRawUnsafe(`SELECT id::text AS id FROM roles WHERE tenant_id IS NULL AND key = ANY($1::text[])`, [...input.roleKeys])) as Array<{
            id: string;
          }>).map((row) => row.id),
        );
        const alreadyGranted = new Set(before.filter((row) => row.kind === "grant").map((row) => row.roleId));

        for (const statement of input.statements) await tx.$executeRawUnsafe(statement);

        const after = await read();
        const afterKeys = new Set(after.map(rowKey));
        const beforeKeys = new Set(before.map(rowKey));
        const lost = before.filter((row) => !afterKeys.has(rowKey(row)));
        const unexpected = after.filter(
          (row) =>
            !beforeKeys.has(rowKey(row)) &&
            !(row.kind === "grant" && row.roleId !== null && listedGlobalRoles.has(row.roleId) && !alreadyGranted.has(row.roleId)),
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
