import type { DailyCoverageGap, DailyServiceOption, ProfileItem } from "./profiles.types";

// Serviço que cobra a diária do perfil: textos e regras que as duas janelas (Perfis Normativos e Jurisdições) dividem.

export const DAILY_SERVICE_NONE = "Cadastre um serviço com tarifa por diária antes de salvar o perfil.";
export const DAILY_SERVICE_CHOOSE = "Escolha o serviço de diária deste perfil.";
export const DAILY_SERVICE_INVALID = "Este serviço não pode cobrar a diária: está inativo ou sem preço por diária. Escolha outro.";
export const ASK_REGISTRY_KEEPER = "Peça a quem cuida dos cadastros.";

const CATEGORY_LABELS: Readonly<Record<string, string>> = { MOTORCYCLE: "motos", CAR: "carros", TRUCK: "caminhões" };
/** Filial que o servidor citou sem o nome: a tela conta, não inventa. */
const UNNAMED = "";

/** O que impede salvar sem serviço. `options` nulo = a lista não chegou: quem confere é o servidor. */
export function dailyServiceProblem(value: string, options: readonly DailyServiceOption[] | null): string | null {
  if (value || options === null) return null;
  return options.length === 0 ? DAILY_SERVICE_NONE : DAILY_SERVICE_CHOOSE;
}

/** A recusa do servidor que pertence ao campo; nulo quando ela é de outra coisa. */
export function dailyServiceRefusal(reason: string | undefined, options: readonly DailyServiceOption[] | null): string | null {
  if (reason === "daily_service_invalid") return DAILY_SERVICE_INVALID;
  if (reason === "daily_service_required") return options?.length === 0 ? DAILY_SERVICE_NONE : DAILY_SERVICE_CHOOSE;
  return null;
}

export type DailyFilter = "missing" | "gaps";
export const DAILY_FILTER_LABELS: Readonly<Record<DailyFilter, string>> = { missing: "Sem serviço de diária", gaps: "Sem preço de diária em algum lugar" };

/** Quem não tem serviço nenhum aparece só no primeiro aviso: sem serviço, não há preço a procurar. */
export function matchesDailyFilter(profile: Pick<ProfileItem, "dailyServiceMissing" | "dailyCoverageGaps">, filter: DailyFilter): boolean {
  return filter === "missing" ? profile.dailyServiceMissing : !profile.dailyServiceMissing && profile.dailyCoverageGaps.length > 0;
}

/** "Filial Norte (motos, caminhões); Pátio sem filial (todas as categorias)" */
export function describeCoverageGaps(gaps: readonly DailyCoverageGap[]): string {
  const byBranch = new Map<string, Set<string>>();
  const unnamed = new Set<string>();
  for (const { branchId, branchName, category } of gaps) {
    if (branchId && !branchName) unnamed.add(branchId);
    const branch = branchName ?? (branchId ? UNNAMED : "Pátio sem filial");
    byBranch.set(branch, (byBranch.get(branch) ?? new Set()).add(category ? (CATEGORY_LABELS[category] ?? "outra categoria") : "veículo sem categoria"));
  }
  return [...byBranch]
    .map(([branch, categories]) => {
      const place = branch !== UNNAMED ? branch : unnamed.size === 1 ? "1 filial" : `${unnamed.size} filiais`;
      return `${place} (${categories.size > Object.keys(CATEGORY_LABELS).length ? "todas as categorias" : [...categories].join(", ")})`;
    })
    .join("; ");
}
