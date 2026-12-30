import type { Permission, Role } from "../core-saas/permissions/catalog.js";

/** F5 (Danos) — severity domain (validated at the service layer). */
export const DAMAGE_GRAVIDADES = ["leve", "moderada", "grave"] as const;
export type DamageGravidade = (typeof DAMAGE_GRAVIDADES)[number];

/** F5 (Danos) — linear lifecycle: registrado -> em_tratativa -> resolvido. */
export const DAMAGE_STATUSES = ["registrado", "em_tratativa", "resolvido"] as const;
export type DamageStatus = (typeof DAMAGE_STATUSES)[number];

export const DEFAULT_DAMAGE_STATUS: DamageStatus = "registrado";

/**
 * B-FROTA-DANO-APROVACAO (D-DONO-1812-DANO-MOTORISTA-E-APROVACAO) — máquina de decisão do desconto.
 * - `legacy` — dano anterior à migração (débito já lançado no extrato segue intocado).
 * - `no_driver` — "Em garagem — sem motorista" (sem proposta, sem débito).
 * - `pending` — motorista escolhido; a proposta fica guardada aguardando a decisão do administrador.
 * - `approved` / `rejected` — decisão tomada (`charge` / `waive`), quem e quando gravados.
 * Domínio espelhado no CHECK `damages_discount_status_check` (migração 20261218160000).
 */
export const DAMAGE_DISCOUNT_STATUSES = ["legacy", "no_driver", "pending", "approved", "rejected"] as const;
export type DamageDiscountStatus = (typeof DAMAGE_DISCOUNT_STATUSES)[number];

/**
 * B-FROTA-DANO-APROVACAO (D-DONO-1812-DANO-MOTORISTA-E-APROVACAO) — a decisão do desconto: `charge`
 * ("Cobrar do motorista") → `approved` + débito criado na MESMA transação; `waive` ("Não cobrar") →
 * `rejected` + motivo. Só `pending` decide (§4.3).
 */
export const DAMAGE_DISCOUNT_DECISIONS = ["charge", "waive"] as const;
export type DamageDiscountDecision = (typeof DAMAGE_DISCOUNT_DECISIONS)[number];

/**
 * B-FROTA-DANO-APROVACAO — motivo do "não cobrar" (decisão `waive`): obrigatório quando `rejected`,
 * 3 a 500 caracteres depois do `trim` (espelhado no CHECK `damages_discount_reason_check`).
 */
export const DAMAGE_DISCOUNT_REASON_MIN = 3;
export const DAMAGE_DISCOUNT_REASON_MAX = 500;

/**
 * Ω4C PR-09 (D-Ω4C-DANO-MODEL) — "Tipo de Dano" do AutEM (Informações Gerais): enum-app em INGLÊS com
 * labels PT-BR na fronteira (INTERNO/EXTERNO/AMBOS). SEM CHECK no banco — validado na app.
 */
export const DAMAGE_TIPOS = ["internal", "external", "both"] as const;
export type DamageTipo = (typeof DAMAGE_TIPOS)[number];

/**
 * Ω4C PR-09 — "disposição" DERIVADA do próprio dano (espelha a Multa): `statement` quando há profissional
 * responsável atribuído; `none` caso contrário. O valor efetivamente descontado (parcelas/settled) vive no
 * extrato e aparece no bloco `statementDebit` do DETALHE (não na lista, que só carrega a coluna).
 */
export const DAMAGE_DISPOSITIONS = ["statement", "none"] as const;
export type DamageDisposition = (typeof DAMAGE_DISPOSITIONS)[number];

export type JsonRecord = Record<string, unknown>;

export type DamageActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

/** Optional point on the vehicle figure attached to a photo (x/y in [0,1] + note). */
export type DamageMarker = {
  readonly x: number;
  readonly y: number;
  readonly description?: string;
};

export type Damage = {
  readonly id: string;
  readonly tenantId: string;
  readonly vehicleId: string;
  readonly workOrderId?: string;
  /**
   * Ω4C PR-09 — PROFISSIONAL RESPONSÁVEL (um operator_profile). Quando setado E há valor a cobrar, o
   * desconto vira débito parcelado no extrato desse profissional (RN-EXT-01). Ausente = sem responsável.
   */
  readonly responsibleOperatorProfileId?: string;
  readonly data: Date;
  readonly gravidade: DamageGravidade;
  readonly descricao: string;
  readonly status: DamageStatus;
  // B-FROTA-DANO-APROVACAO — máquina de decisão do desconto. `discountStatus` é OBRIGATÓRIO (o Prisma não
  // tem @default após a migração retirar o DEFAULT 'legacy'); as `discountProposed*` são a PROPOSTA de quem
  // registrou (nunca o valor final; o DECIDIDO vive no extrato `statementDebit`, ERRATA 3).
  readonly discountStatus: DamageDiscountStatus;
  readonly discountProposedAmount?: number;
  readonly discountProposedInstallments?: number;
  readonly discountProposedFirstDueDate?: Date;
  readonly discountDecidedBy?: string;
  readonly discountDecidedAt?: Date;
  readonly discountDecisionReason?: string;
  readonly discountDecisionActionId?: string;
  // Ω4C PR-09 — campos descritivos (display/impressão). `analiseInterna` NUNCA é impressa (ANALISE:126).
  readonly tipo?: DamageTipo;
  readonly origem?: string;
  readonly objeto?: string;
  readonly identificacaoObjeto?: string;
  readonly analiseInterna?: string;
  readonly custoEstimado?: number;
  readonly custoReal?: number;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * Ω4C PR-09 (D-Ω4C-DANO-MONEY) — resumo DERIVADO do débito ativo do dano no extrato (§2.8: agregado, sem
 * parcela individual/CNH). É montado a partir de `findActiveBySource(damage, damageId)` — NUNCA persistido
 * (o dinheiro cobrado é single-source-of-truth no extrato). `null` = sem débito ativo (identificação-só/
 * empresa absorve). Alimenta o badge "lançado no extrato" e a trava do front.
 */
export type DamageStatementDebit = {
  readonly totalAmount: number;
  readonly installmentTotal: number;
  readonly firstDueDate: Date;
  readonly hasSettled: boolean;
};

/**
 * A damage photo. The storage internals (`fileUrl`, `storageProvider`,
 * `storageKey`, `checksumSha256`) live on the domain model but are NEVER exposed
 * by the DTO (allowlist 2.8): the public surface is `id`, `fileName`, `mimeType`,
 * `sizeBytes`, `createdAt`, an optional `marker`, and an authenticated download
 * path.
 */
export type DamageAttachment = {
  readonly id: string;
  readonly tenantId: string;
  readonly damageId: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly checksumSha256?: string;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly marker?: DamageMarker;
  readonly metadata: JsonRecord;
  readonly createdBy?: string;
  readonly createdAt: Date;
};

export type ListDamagesInput = {
  readonly tenantId: string;
  /** Quem lê: recorta pelo pátio de base da viatura. Ausente nas leituras internas. */
  readonly visibleTo?: string;
  readonly vehicleId?: string;
  readonly workOrderId?: string;
  readonly status?: DamageStatus;
  readonly gravidade?: DamageGravidade;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListDamagesResult = {
  readonly items: readonly Damage[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateDamageInput = Omit<
  Damage,
  | "id"
  | "isActive"
  | "createdAt"
  | "updatedAt"
  // A máquina de desconto DERIVA todos os campos de DECISÃO (`discountDecided*`/`discountDecisionReason`/
  // `discountDecisionActionId`) no service — o cliente nunca os envia. `discountStatus` fica OBRIGATÓRIO no
  // input (a coluna não tem @default após a migração retirar o DEFAULT 'legacy'; o service sempre calcula
  // `no_driver`/`pending` — esquecer quebra a compilação, R-06/ERRATA 1). A PROPOSTA (`discountProposed*`) é
  // a única parte que entra vinda do formulário.
  | "discountDecidedBy"
  | "discountDecidedAt"
  | "discountDecisionReason"
  | "discountDecisionActionId"
> & {
  readonly isActive?: boolean;
};

export type UpdateDamageInput = Partial<
  Pick<
    Damage,
    | "vehicleId"
    | "workOrderId"
    | "data"
    | "gravidade"
    | "descricao"
    | "status"
    | "tipo"
    | "origem"
    | "objeto"
    | "identificacaoObjeto"
    | "analiseInterna"
    | "custoEstimado"
    | "custoReal"
    | "isActive"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly damageId: string;
  // `null` = LIMPAR o profissional responsável (retira o débito do extrato); `undefined` = não muda.
  readonly responsibleOperatorProfileId?: string | null;
  // B-FROTA-DANO-APROVACAO — a máquina de desconto move o dano entre situações (§4.2) pelo service; o
  // cliente NUNCA envia `discountStatus`. Os três `discountProposed*` são tri-estado: `undefined` = não muda,
  // `null` = LIMPAR a proposta (ex.: garagem), valor = setar. Os campos DECIDIDOS não entram aqui — só a decisão
  // (`decideDiscount`) os grava.
  readonly discountStatus?: DamageDiscountStatus;
  readonly discountProposedAmount?: number | null;
  readonly discountProposedInstallments?: number | null;
  readonly discountProposedFirstDueDate?: Date | null;
};

/**
 * B-FROTA-DANO-APROVACAO — entrada do repositório para a decisão do desconto (§4.3 passo 8). O serviço já
 * validou/segregou; aqui entra o pedido tipado para o CAS atômico + efeito no extrato (decisão `charge`).
 * `discountDecisionActionId`/`discountDecidedBy`/`discountDecidedAt` NUNCA vêm do cliente — são derivados do
 * `client_action_id` e do ator no serviço. O débito DECIDIDO (amount/installments/firstDueDate) vive no
 * extrato (ERRATA 3): a PROPOSTA `discountProposed*` não é tocada aqui.
 */
export type DecideDamageDiscountInput = {
  readonly tenantId: string;
  readonly damageId: string;
  readonly userId: string;
  readonly actionId: string;
  readonly decision: DamageDiscountDecision;
  // Responsável lido pelo serviço e exigido no CAS para ambas as decisões.
  readonly operatorProfileId: string | undefined;
  // charge — termos decididos para o extrato.
  readonly amount?: number;
  readonly installmentTotal?: number;
  readonly firstDueDate?: Date;
  readonly description?: string;
  // waive — motivo (3..500 depois do trim).
  readonly reason?: string;
};

/**
 * B-FROTA-DANO-APROVACAO — saída do repositório para a decisão. `replayed` marca o replay idempotente pelo
 * mesmo `client_action_id` (zero linhas no CAS + ação igual + situação igual): o serviço devolve o estado
 * atual sem efeito novo.
 */
export type DecideDamageDiscountResult = {
  readonly damage: Damage;
  readonly replayed: boolean;
};

export type CreateDamageAttachmentInput = {
  readonly tenantId: string;
  readonly damageId: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly checksumSha256?: string;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly marker?: DamageMarker;
  readonly metadata: JsonRecord;
  readonly createdBy?: string;
};

export class DamageError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "DamageError";
  }
}
