// Molde da resposta de GET /users/:userId/screen-access (M11). A tela só lê o que o servidor calculou.
export type ScreenAccessRow = {
  readonly screenId: string;
  readonly label: string;
  readonly moduleLabel: string;
  readonly adjustable: boolean;
  readonly default: "open" | "closed";
  readonly adjustment: "enabled" | "disabled" | "none";
  readonly adjustmentId: string | null;
  readonly adjustmentExpiresAt: string | null;
  readonly result: "open" | "closed";
  readonly blockedByAction: boolean;
};

export type UserScreenAccess = {
  readonly screens: readonly ScreenAccessRow[];
  readonly target: { readonly state: string };
};

export type ScreenFilter = "all" | "open" | "closed" | "adjusted" | "blocked";

export const SCREEN_FILTER_LABELS: Readonly<Record<ScreenFilter, string>> = {
  all: "Todas as telas",
  open: "Liberadas",
  closed: "Fechadas",
  adjusted: "Com ajuste",
  blocked: "Falta a operação",
};

export function parseScreenAccess(value: unknown): UserScreenAccess {
  const data = value as { screens?: unknown; target?: { state?: unknown } } | null;
  if (!data || !Array.isArray(data.screens) || typeof data.target?.state !== "string") throw new Error("Invalid screen access response");
  const screens = data.screens.map((entry) => {
    const row = entry as Record<string, unknown>;
    if (typeof row.screenId !== "string" || typeof row.label !== "string" || typeof row.moduleLabel !== "string"
      || typeof row.adjustable !== "boolean" || typeof row.blockedByAction !== "boolean"
      || (row.default !== "open" && row.default !== "closed") || (row.result !== "open" && row.result !== "closed")
      || (row.adjustment !== "enabled" && row.adjustment !== "disabled" && row.adjustment !== "none")) {
      throw new Error("Invalid screen access row");
    }
    return {
      screenId: row.screenId, label: row.label, moduleLabel: row.moduleLabel, adjustable: row.adjustable,
      default: row.default, result: row.result, adjustment: row.adjustment, blockedByAction: row.blockedByAction,
      adjustmentId: typeof row.adjustmentId === "string" ? row.adjustmentId : null,
      adjustmentExpiresAt: typeof row.adjustmentExpiresAt === "string" ? row.adjustmentExpiresAt : null,
    } satisfies ScreenAccessRow;
  });
  return { screens, target: { state: data.target.state } };
}

export function matchesScreenFilter(row: ScreenAccessRow, filter: ScreenFilter): boolean {
  if (filter === "open") return row.result === "open";
  if (filter === "closed") return row.result === "closed";
  if (filter === "adjusted") return row.adjustment !== "none";
  if (filter === "blocked") return row.blockedByAction;
  return true;
}

export function countScreens(rows: readonly ScreenAccessRow[]): Readonly<Record<ScreenFilter, number>> {
  const count = (filter: ScreenFilter) => rows.filter((row) => matchesScreenFilter(row, filter)).length;
  return { all: rows.length, open: count("open"), closed: count("closed"), adjusted: count("adjusted"), blocked: count("blocked") };
}

export const openClosedLabel = (value: "open" | "closed"): string => (value === "open" ? "Liberada" : "Fechada");

export function adjustmentLabel(row: ScreenAccessRow): string {
  if (row.adjustment === "none") return "Sem ajuste";
  const label = row.adjustment === "enabled" ? "Liberada por ajuste" : "Bloqueada por ajuste";
  return row.adjustmentExpiresAt ? `${label} até ${new Date(row.adjustmentExpiresAt).toLocaleDateString("pt-BR")}` : label;
}

export type ScreenAction = "allow" | "deny" | "restore";

/** O que dá para fazer nesta tela. Ajustada: só voltar ao padrão (o bloqueio sempre vence uma liberação). */
export function screenAction(row: ScreenAccessRow): ScreenAction | null {
  if (!row.adjustable) return null;
  if (row.adjustment !== "none") return row.adjustmentId ? "restore" : null;
  if (row.result === "open") return "deny";
  return row.blockedByAction ? null : "allow";
}

export function screenRefusalMessage(status: number | undefined, reason: string | undefined): string {
  if (reason === "allow_expiration_required") return "Informe até quando a liberação vale.";
  if (reason === "grant_reason_required") return "Informe o motivo.";
  if (reason === "target_not_manageable") return "Você não pode alterar o acesso desta pessoa.";
  if (reason === "user_not_found") return "Esta pessoa não está mais disponível para você.";
  if (status === 403) return "Você não tem permissão para alterar o acesso desta pessoa.";
  return "Não foi possível salvar. Consulte de novo antes de tentar outra vez.";
}
