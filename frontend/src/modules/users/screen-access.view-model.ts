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
  readonly moduleKeys?: readonly string[];
  readonly canGrantView?: boolean;
  readonly canGrantUse?: boolean;
  readonly canBlock?: boolean;
  readonly canRestore?: boolean;
  readonly requiresExpiration?: boolean;
  readonly adjustmentMode?: "view" | "use" | null;
  readonly adjustmentModuleKey?: string | null;
};

export type ScreenAccessModule = {
  readonly key: string;
  readonly label: string;
  readonly canGrantView: boolean;
  readonly canGrantUse: boolean;
  readonly canBlock?: boolean;
  readonly requiresExpiration: boolean;
};

export type UserScreenAccess = {
  readonly modules?: readonly ScreenAccessModule[];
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
  const data = value as { screens?: unknown; modules?: unknown; target?: { state?: unknown } } | null;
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
      moduleKeys: Array.isArray(row.moduleKeys) ? row.moduleKeys.filter((key): key is string => typeof key === "string") : [],
      canGrantView: row.canGrantView === true, canGrantUse: row.canGrantUse === true,
      canBlock: row.canBlock === true, canRestore: row.canRestore === true,
      requiresExpiration: row.requiresExpiration === true,
      adjustmentMode: row.adjustmentMode === "view" || row.adjustmentMode === "use" ? row.adjustmentMode : null,
      adjustmentModuleKey: typeof row.adjustmentModuleKey === "string" ? row.adjustmentModuleKey : null,
      default: row.default, result: row.result, adjustment: row.adjustment, blockedByAction: row.blockedByAction,
      adjustmentId: typeof row.adjustmentId === "string" ? row.adjustmentId : null,
      adjustmentExpiresAt: typeof row.adjustmentExpiresAt === "string" ? row.adjustmentExpiresAt : null,
    } satisfies ScreenAccessRow;
  });
  const modules = Array.isArray(data.modules) ? data.modules.flatMap((entry) => {
    const item = entry as Record<string, unknown>;
    return typeof item.key === "string" && typeof item.label === "string" ? [{ key: item.key, label: item.label,
      canGrantView: item.canGrantView === true, canGrantUse: item.canGrantUse === true,
      canBlock: item.canBlock === true, requiresExpiration: item.requiresExpiration === true }] : [];
  }) : [];
  return { screens, modules, target: { state: data.target.state } };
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
  const mode = row.adjustmentMode === "view" ? " · Ver" : row.adjustmentMode === "use" ? " · Usar" : "";
  const label = row.adjustment === "enabled" ? `Liberada por ajuste${mode}` : "Bloqueada por ajuste";
  return row.adjustmentExpiresAt ? `${label} até ${new Date(row.adjustmentExpiresAt).toLocaleDateString("pt-BR")}` : label;
}

export type ScreenAction = "allow" | "deny" | "restore";

/** O que dá para fazer nesta tela. Ajustada: só voltar ao padrão (o bloqueio sempre vence uma liberação). */
export function screenAction(row: ScreenAccessRow): ScreenAction | null {
  if (!row.adjustable) return null;
  if (row.adjustment !== "none") return row.adjustmentId ? "restore" : null;
  if (row.result === "open") return "deny";
  return "allow";
}

export function screenRefusalMessage(status: number | undefined, reason: string | undefined): string {
  if (reason === "allow_expiration_required") return "Informe até quando a liberação vale.";
  if (reason === "individual_grant_self_forbidden") return "Só o gestor do grupo pode alterar o próprio acesso. Peça a aprovação dele.";
  if (reason === "individual_grant_permission_missing" || reason === "individual_grant_use_forbidden") return "Você só pode liberar o que já possui. O gestor do grupo pode fazer esta liberação.";
  if (reason === "grant_reason_required") return "Informe o motivo.";
  if (reason === "target_not_manageable") return "Você não pode alterar o acesso desta pessoa.";
  if (reason === "user_not_found") return "Esta pessoa não está mais disponível para você.";
  if (status === 403) return "Você não tem permissão para alterar o acesso desta pessoa.";
  return "Não foi possível salvar. Consulte de novo antes de tentar outra vez.";
}
