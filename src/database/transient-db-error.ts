// B-500-SERVIDOR-CHEIO — classificação ÚNICA de falha de banco que o TEMPO resolve (sobrecarga
// transitória), que o cliente pode repetir em instantes. NÃO é "banco caído" (que segue 500, decisão do
// dono de 13/11); é contenção, expiração de prazo ou pool esgotado. Detecta pelo CÓDIGO, nunca pela
// mensagem — o texto muda entre versões do driver, o código não.
//
// Centro único da lista fechada e da extração de códigos. A pendência
// P-O6R-B03-TRANSIENT-CODES-DUPLICADOS fica RESOLVIDA no lado expense-sync (que importa este módulo e
// conserva `syncDatabaseErrorCodes` como apelido), mas segue ABERTA no lado inventory:
// `inventory-prisma.repository.ts` mantém a 3ª cópia (TRANSIENT_DB_CODES:1171 e databaseErrorCodes:1184).
// Este módulo é PURO (não importa Prisma) e pode ser importado por qualquer camada sem puxar o
// cliente/estoque inteiro.
//   P2028  transação interativa expirada (start-timeout ou itx-timeout do Prisma)
//   P2034  conflito de escrita / impasse (wrapper Prisma)
//   P2024  pool esgotado esperando conexão
//   40P01  deadlock_detected · 40001 serialization_failure · 55P03 lock_not_available
//   53300  too_many_connections — o SERVIDOR recusou CRIAR conexão enquanto a demanda dura (pg: "sorry,
//          too many clients already"; medido em 26/12 sob saturação: P-VOTOS-2512-41). É contenção que o
//          tempo resolve, não "banco caído": ECONNREFUSED/P1001 (servidor inacessível) seguem 500
//          (decisão do dono de 13/11).
export const TRANSIENT_DB_CODES: ReadonlySet<string> = new Set([
  "P2028",
  "P2034",
  "P2024",
  "40P01",
  "40001",
  "55P03",
  "53300",
]);

/**
 * Códigos candidatos de um erro de banco, nas formas medidas no Prisma 7 + `@prisma/adapter-pg`:
 *   · `PrismaClientKnownRequestError.code`                                 (ex.: P2028, P2002)
 *   · query ORM → `DriverAdapterError.cause.code` / `.cause.originalCode`  (ex.: 40P01 num updateMany)
 *   · query crua → `P2010` com `meta.driverAdapterError.cause.code`        (ex.: 40P01 num $queryRaw)
 * e o `meta.code` por compatibilidade — os mesmos campos que `expense-sync.ts` e
 * `inventory-prisma.repository.ts` já liam.
 */
export function databaseErrorCodes(error: unknown): readonly string[] {
  if (typeof error !== "object" || error === null) return [];

  const codes: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === "string" && value !== "") codes.push(value);
  };
  const record = error as {
    readonly code?: unknown;
    readonly meta?: {
      readonly code?: unknown;
      readonly driverAdapterError?: {
        readonly cause?: { readonly code?: unknown; readonly originalCode?: unknown };
      };
    };
    readonly cause?: { readonly code?: unknown; readonly originalCode?: unknown };
  };

  push(record.code);
  push(record.meta?.code);
  push(record.meta?.driverAdapterError?.cause?.code);
  push(record.meta?.driverAdapterError?.cause?.originalCode);
  push(record.cause?.code);
  push(record.cause?.originalCode);

  return codes;
}

/** Verdadeiro se o erro é falha transitória de banco (repetir resolve); falso para erro determinístico ou não-banco. */
export function isTransientDbError(error: unknown): boolean {
  return databaseErrorCodes(error).some((code) => TRANSIENT_DB_CODES.has(code));
}
