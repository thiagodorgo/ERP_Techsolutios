import { ApiError } from "../../../services/api/client";
import type { ChargeServiceEntry, FiscalStatus, LinkStatus, ServiceClassification } from "./fiscal-configuration.types";

// Tudo o que a tela diz sai daqui: nenhum código interno, identificador ou texto cru do servidor.

const KIND_LABELS = { REMOVAL: "Remoção", DAILY: "Diária", ADDITIONAL: "Cobrança adicional avulsa", ADJUSTMENT: "Ajuste" } as const;
export function chargeName(entry: Pick<ChargeServiceEntry, "kind" | "serviceCatalogId" | "serviceCatalogName">): string {
  if (entry.serviceCatalogId) return entry.serviceCatalogName ?? "Serviço adicional sem nome";
  return KIND_LABELS[entry.kind];
}
/** O tipo da cobrança: serviço do cadastro e cobrança digitada na hora podem ter o mesmo nome. */
export function chargeKind(entry: Pick<ChargeServiceEntry, "kind" | "serviceCatalogId">): string {
  return entry.serviceCatalogId ? "Adicional do cadastro" : entry.kind === "ADDITIONAL" ? "Adicional avulsa" : KIND_LABELS[entry.kind];
}
export function chargeGroup(entry: Pick<ChargeServiceEntry, "kind" | "serviceCatalogId">): string {
  if (entry.serviceCatalogId) return "Serviço adicional do cadastro";
  return entry.kind === "ADDITIONAL" ? "Cobrança digitada na hora" : "Cobrança da custódia";
}

export const LINK_STATUS: Record<LinkStatus, { readonly label: string; readonly tone: "success" | "warning" | "danger" }> = {
  linked: { label: "Pronta", tone: "success" },
  unlinked: { label: "Falta escolher", tone: "warning" },
  invalidated: { label: "Precisa de correção", tone: "danger" },
};

export const STATUS_LABEL: Record<FiscalStatus, { readonly label: string; readonly tone: "default" | "success" | "warning" }> = {
  DRAFT: { label: "Rascunho", tone: "warning" },
  ACTIVE: { label: "Publicada", tone: "success" },
  RETIRED: { label: "Desativada", tone: "default" },
};

const REASONS: Readonly<Record<string, string>> = {
  charge_item_not_billable: "Este serviço não está ativo e cobrável no cadastro. Ajuste o cadastro de serviços.",
  yard_municipality_required: "O pátio está sem município. Complete o cadastro do pátio.",
  classification_required: "Escolha o serviço fiscal desta cobrança.",
  classification_outside_yard_branch: "O serviço fiscal escolhido é de outra filial.",
  classification_cte: "O serviço fiscal escolhido é de transporte e não serve para nota de serviço.",
  classification_not_active: "O serviço fiscal escolhido não está publicado.",
  classification_not_effective: "O serviço fiscal escolhido está fora da vigência.",
  classification_evidence_required: "O serviço fiscal escolhido está sem a fonte oficial do município.",
  classification_municipality_mismatch: "O serviço fiscal escolhido é de outro município.",
};
export const linkReason = (reason: string | null): string | null => (reason ? (REASONS[reason] ?? "Esta cobrança precisa de um novo serviço fiscal.") : null);

const SAVE_REFUSALS: Readonly<Record<string, string>> = {
  ...REASONS,
  classification_evidence_not_editable: "A fonte oficial desta classificação já não pode ser alterada.",
  legacy_municipal_code_mismatch: "O código municipal precisa ser o mesmo que já está cadastrado nesta classificação.",
  invalid_municipal_evidence: "Confira o município, o código e o endereço da fonte oficial.",
  classification_not_publishable: "Esta classificação ainda não pode ser publicada. Confira a vigência e a fonte oficial.",
  fiscal_service_code_exists: "Já existe uma classificação em uso com este código.",
  not_found: "Este registro não está mais disponível para o seu acesso. Atualize a tela.",
};
export function saveRefusal(error: unknown): string {
  if (error instanceof ApiError) {
    const known = error.reason ? SAVE_REFUSALS[error.reason] : undefined;
    if (known) return known;
    if (error.status === 403) return "O seu acesso não permite alterar a configuração fiscal. Nada foi salvo.";
    if (error.status === 404) return SAVE_REFUSALS.not_found!;
    if (error.status === 409) return "Outra pessoa alterou esta configuração. Atualize a tela e confira.";
    if (error.status < 500) return "Confira os dados preenchidos. Nada foi salvo.";
  }
  return "Não foi possível confirmar o salvamento. Atualize a tela e confira antes de tentar de novo.";
}

const day = (value: string) => value.slice(0, 10).split("-").reverse().join("/");
export function period(item: { readonly effectiveFrom: string | null; readonly effectiveTo: string | null }): string {
  if (!item.effectiveFrom) return "Sem início de vigência";
  return item.effectiveTo ? `De ${day(item.effectiveFrom)} até ${day(item.effectiveTo)}` : `Desde ${day(item.effectiveFrom)}`;
}
export const businessDay = (iso: string): string => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(new Date(iso));

export type CityNames = ReadonlyMap<string, string>;
/** O nome vem do cadastro dos pátios ou do catálogo de cidades; sem ele, a tela diz que não sabe e mantém o código. */
export const cityLabel = (code: string | null, names: CityNames): string => (code ? (names.get(code) ?? `Cidade não cadastrada (código ${code})`) : "Não informado");

export function serviceName(item: Pick<ServiceClassification, "serviceCode" | "description">): string {
  return [item.serviceCode, item.description].filter(Boolean).join(" · ") || "Classificação sem código";
}
export const documentLabel = (value: string | null): string => (value && /^\d{14}$/.test(value) ? value.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : (value ?? "—"));
