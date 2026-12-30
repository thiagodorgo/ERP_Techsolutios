import { BUSINESS_TIMEZONE, endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";
import type { ReadableBranchResourceScope } from "../core-saas/access-scope/branch-resource-scope.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import { authorizationDayOf, authorizationToday, isAuthorizationExpired } from "./provider-vehicle-authorization-day.js";

export const PROVIDER_VEHICLE_KINDS = [
  "PLATAFORMA_HIDRAULICA",
  "RAMPA",
  "LANCA",
  "ASA_DELTA",
  "MUNK",
  "LANCA_CAMINHAO",
  "PLATAFORMA_CAMINHAO",
  "CARRO_MOTOS_SOS",
] as const;

export type ProviderVehicleKind = (typeof PROVIDER_VEHICLE_KINDS)[number];

// Situação da validade da autorização do reboque. A validade é um DIA no fuso de negócio; sem data = NÃO autorizado.
export const PROVIDER_VEHICLE_AUTHORIZATION_STATUSES = ["VALID", "EXPIRING", "EXPIRED", "NONE"] as const;
export type ProviderVehicleAuthorizationStatus = (typeof PROVIDER_VEHICLE_AUTHORIZATION_STATUSES)[number];

// "Vencendo" = do dia de hoje até hoje + 2 (o último dia vale inteiro).
export const AUTHORIZATION_EXPIRING_DAYS = 2;

// Soma dias de calendário a uma data de negócio "AAAA-MM-DD" (aritmética em UTC, sem fuso: só o calendário).
export function addBusinessDays(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + days)).toISOString().slice(0, 10);
}

// A data é livre, sem limite máximo prático; o único teto é o que o banco e o JSON guardam: o instante final tem de
// caber em ano de 4 dígitos (UTC). Depois disso a gravação é recusada (400) e a leitura de uma linha ruim não quebra.
export const AUTHORIZATION_MAX_UNTIL_MS = Date.parse("9999-12-31T23:59:59.999Z");

export function isAuthorizationUntilInRange(until: Date): boolean {
  const time = until.getTime();
  return Number.isFinite(time) && time <= AUTHORIZATION_MAX_UNTIL_MS;
}

export function authorizationStatusOf(until: Date | undefined, now: Date): ProviderVehicleAuthorizationStatus {
  if (!until) return "NONE";
  // Linha com data fora da faixa (dado ruim): não autorizado, sem derrubar a leitura.
  if (!isAuthorizationUntilInRange(until)) return "NONE";
  if (isAuthorizationExpired(until, now, BUSINESS_TIMEZONE)) return "EXPIRED";
  const today = authorizationToday(now, BUSINESS_TIMEZONE);
  const lastExpiringDay = addBusinessDays(today, AUTHORIZATION_EXPIRING_DAYS);
  return authorizationDayOf(until) <= lastExpiringDay ? "EXPIRING" : "VALID";
}

// Forma única de gravar a validade: o fim do dia de negócio do dia informado.
export function authorizationUntilOf(day: string): Date {
  return endOfBusinessDay(parseBusinessDate(day));
}

export type ProviderVehicleActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type ProviderVehicle = {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId?: string;
  readonly supplierId?: string;
  readonly transporterPartyId?: string;
  // Pátio de lotação do reboque (cadastro novo exige; o legado incompleto fica null até completar).
  readonly yardId?: string;
  readonly plate: string;
  readonly kind: ProviderVehicleKind;
  readonly brand?: string;
  readonly model?: string;
  // Segunda placa: a do reboque. `plate` é a do veículo que puxa.
  readonly trailerPlate?: string;
  readonly isActive: boolean;
  readonly authorizedUntil?: Date;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListProviderVehicleInput = {
  readonly tenantId: string;
  // B-LEG-M09-03a-v: ator da sessão; a lista aplica a visibilidade do prestador pai (462 §3).
  readonly actorUserId: string;
  readonly supplierId?: string;
  readonly isActive?: boolean;
  readonly kind?: ProviderVehicleKind;
  readonly search?: string;
  // Situação da validade (filtro no servidor, paginado) e o relógio com que ela é medida.
  readonly authorization?: ProviderVehicleAuthorizationStatus | "CURRENT";
  readonly transporterPartyId?: string;
  readonly now?: Date;
  readonly limit: number;
  readonly offset: number;
  // B-SEG-RECORTE-PATIO F10a — alcance efetivo e conjunto legível resolvidos no SERVIÇO (leitor injetado),
  // que o repositório aplica junto com a visibilidade do prestador.
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

export type ListProviderVehicleResult = {
  readonly items: readonly ProviderVehicle[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

// Criação de reboque: prestador, pátio e validade são OBRIGATÓRIOS (linha 14 da tabela do dono).
// A filial é derivada do pátio quando o corpo não a informa (nunca obrigatória no corpo).
export type CreateProviderVehicleInput = {
  readonly tenantId: string;
  readonly transporterPartyId?: string | null;
  readonly plate: string;
  readonly kind: ProviderVehicleKind;
  readonly brand?: string;
  readonly model?: string;
  readonly trailerPlate?: string;
  readonly supplierId: string;
  readonly yardId: string;
  readonly branchId?: string;
  readonly authorizedUntil: Date;
  readonly isActive?: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  // Quem grava: o alcance por pátio é conferido na mesma transação da gravação.
  readonly actorUserId: string;
  // B-SEG-RECORTE-PATIO F10a — alcance efetivo do autor (portão de filial da escrita) e o conjunto legível
  // (a mutação M10a-create troca a escrita pelo conjunto legível; o portão usa o alcance de ESCRITA).
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

export type UpdateProviderVehicleInput = Partial<
  Pick<
    ProviderVehicle,
    | "plate"
    | "kind"
    | "supplierId"
    | "branchId"
    | "yardId"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly vehicleId: string;
  readonly transporterPartyId?: string | null;
  // Ausente não mexe; nulo limpa.
  readonly brand?: string | null;
  readonly model?: string | null;
  readonly trailerPlate?: string | null;
  // Quem grava: o pátio atual e o de destino precisam estar no alcance dele, com a linha travada.
  readonly actorUserId: string;
  // Ausente: não mexe na validade. Nulo: tira a autorização. Data: grava o fim daquele dia de negócio.
  readonly authorizedUntil?: Date | null;
  // Sem atropelar (ER-CRITREB-2212 / F2): só grava se a validade no banco ainda for esta (comparação no próprio
  // UPDATE). Ausente: sem comparação. Nulo: a validade lida era "sem data" — o WHERE exige authorized_until NULL.
  readonly expectedAuthorizedUntil?: Date | null;
  // B-SEG-RECORTE-PATIO F10a — alcance efetivo do autor (portão de filial da escrita) e o conjunto legível
  // (a mutação M10a-update troca a escrita pelo conjunto legível; o portão usa o alcance de ESCRITA).
  readonly actorReach: EffectiveUserAccessScope;
  readonly readable: ReadableBranchResourceScope;
};

// B-LIBERACAO-VERSAO (F2): a validade lida era de outro dia (data ou "sem data"). Nunca traz o valor do outro.
export function authorizationChangedError(): ProviderVehicleError {
  return new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "authorization_changed", "A validade deste reboque mudou depois que você abriu a tela. Confira a data atual e tente de novo.");
}

// Fora do alcance é respondido como inexistente (não revela que o registro existe).
export function providerVehicleNotFoundError(): ProviderVehicleError {
  return new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "not_found", "Provider vehicle was not found.");
}

export function yardNotFoundError(): ProviderVehicleError {
  return new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "yard_not_found", "Pátio não encontrado nesta organização.");
}

export function supplierNotVisibleError(): ProviderVehicleError {
  return new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "supplier_not_found", "Fornecedor não encontrado nesta organização.");
}

export function transporterNotFoundError(): ProviderVehicleError {
  return new ProviderVehicleError(422, "PROVIDER_VEHICLE_UNPROCESSABLE", "transporter_not_found", "Transportador não encontrado nesta organização.");
}

export class ProviderVehicleError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ProviderVehicleError";
  }
}
