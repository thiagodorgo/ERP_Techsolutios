import { createHash } from "node:crypto";

/** Recorte da apuração: a organização inteira, ou a filial e os pátios escolhidos. */
export type FinancialComplementsScope =
  | { readonly kind: "organization" }
  | { readonly kind: "selection"; readonly branchId?: string; readonly yardIds: readonly string[] };

const MONTH = String.raw`\d{4}-(?:0[1-9]|1[0-2])`;
const DAY = String.raw`${MONTH}-(?:0[1-9]|[12]\d|3[01])`;
const CODE = new RegExp(String.raw`^m13_07\.(?:result\.${MONTH}|cash_flow\.${DAY}_${DAY})\.(?:org|[0-9a-f]{8})\.[a-z0-9][a-z0-9_.-]*$`);

/** `org` para a organização inteira; senão, um resumo curto e estável da filial e dos pátios, em qualquer ordem. */
export function financialComplementsScopeRef(scope: FinancialComplementsScope): string {
  if (scope.kind === "organization") return "org";
  const yards = [...new Set(scope.yardIds)].sort();
  if (yards.length === 0 && !scope.branchId) throw new Error("financial_complements_scope_required");
  return createHash("sha256").update(JSON.stringify([scope.branchId ?? null, yards]), "utf8").digest("hex").slice(0, 8);
}

/**
 * Código da paridade no formato `<tabela>.<coluna>.<chave>`, com o período e o recorte dentro da chave. O período é a
 * competência (`AAAA-MM`) no resultado e `<de>_<até>` no fluxo de caixa. Sem os dois, o número não diz o que mediu.
 */
export function financialComplementsCode(
  kind: "result" | "cash_flow", period: string, scope: FinancialComplementsScope, field: string,
): string {
  const code = `m13_07.${kind}.${period}.${financialComplementsScopeRef(scope)}.${field}`;
  if (!isFinancialComplementsCode(code)) throw new Error("financial_complements_code_invalid");
  return code;
}

/** O formato antigo, `m13-07.…`, não traz período nem recorte e continua fora. */
export const isFinancialComplementsCode = (code: string): boolean => CODE.test(code);
