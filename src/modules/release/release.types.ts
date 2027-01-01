import type { YardExitProofStatus } from "../checklists/yard-exit-proof.js";
import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { CanonicalValue, ImpoundStatus } from "../impound/impound.types.js";
import type { Party } from "../parties/party.types.js";
import type { PartyRoleSnapshot, ProcessPartyRole } from "../parties/process-party.types.js";
import type { UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { YardRepository } from "../yard/yard.repository.js";
import type { TermTemplate } from "../branches/branch.types.js";
import type { BranchRepository } from "../branches/branch.repository.js";
import type { VehicleTypeRepository } from "../vehicle-types/vehicle-types.repository.js";
import type { ProcessPartyRoleRepository } from "../parties/process-party.repository.js";
import type { PartyRepository } from "../parties/party.repository.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import type { ChargeTermItems, ChargeTermItemsReader } from "../charging/charge.term-items.js";
import type { ReleaseChargeState } from "../charging/charge.types.js";
import type { CustodyDocumentType } from "../attachments/attachment.types.js";

export type ReleaseActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω5P PR-10a — enums em INGLÊS validados na APP (SEM CHECK de enum no banco). Labels PT-BR ficam no DTO.
// STANDARD   = restituição definitiva (art. 271 §1º). FOR_REPAIR = saída p/ reparo (art. 271 §2º) — declarado
//              AGORA p/ o PR-10b USÁ-LO; PR-10a só produz STANDARD.
export const RELEASE_KINDS = ["STANDARD", "FOR_REPAIR"] as const;
export type ReleaseKind = (typeof RELEASE_KINDS)[number];

// IN_PROGRESS = dossiê aberto (freeze T_stop feito). AUTHORIZED = ato da autoridade registrado. COMPLETED =
// consumada (RELEASED, sink I9). RETURNED = retorno do reparo (PR-10b).
export const RELEASE_STATUSES = ["IN_PROGRESS", "AUTHORIZED", "COMPLETED", "RETURNED", "REVOKED"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

// B-LEG-M08-03 — DRIVER entra como relação de quem retira (o condutor das pessoas do processo; o velho guardava
// condutor + CPF na liberação). Valor novo app-validado, sem enum no banco.
export const RECIPIENT_RELATIONSHIPS = ["OWNER", "ATTORNEY", "DRIVER", "THIRD_PARTY"] as const;
export type RecipientRelationship = (typeof RECIPIENT_RELATIONSHIPS)[number];

// Quem recebe a nota (B-LEG-M08-03; o M07 consome): proprietário, procurador ou condutor, como no velho.
export const INVOICE_RECIPIENT_ROLES = ["OWNER", "ATTORNEY", "DRIVER"] as const;
export type InvoiceRecipientRole = (typeof INVOICE_RECIPIENT_ROLES)[number];

// B-LEG-M01-06a — modo de transporte declarado (app-validado, CHECK no banco prende o predicado; a exigência
// vive no SERVICE: THIRD_PARTY requer transportador autorizado, CONVENIADO/NULL passam). P-06-1=A: a mesma
// trava vale na saída FOR_REPAIR.
export const TRANSPORT_MODES = ["CONVENIADO", "THIRD_PARTY"] as const;
export type TransportMode = (typeof TRANSPORT_MODES)[number];

// B-LEG-M01-06a — resposta do GET …/release/carrier-check (T-02). vehicleId NÃO é exposto; reasons SEM o
// prefixo carrier_ (contrato do plano): not_registered cobre placa inexistente E is_active=false;
// authorization_missing quando registered=true e sem data; authorization_expired quando o dia passou no fuso do pátio.
export type CarrierDenial = "not_registered" | "authorization_missing" | "authorization_expired";

export type CarrierCheckView = {
  readonly registered: boolean;
  readonly authorized: boolean;
  readonly authorizedUntil: string | null;
  readonly reason: CarrierDenial | null;
};

// B-LEG-M01-06a — resolução do transportador autorizado (provider_vehicles por tenant + placa normalizada).
// registered=false cobre placa inexistente E is_active=false (T-02); authorized só vale quando registered e a
// validade, que é um DIA, existe e não passou no fuso do pátio; denial diz por que não vale. vehicleId e authorizedUntil
// alimentam o retrato gravado no consume (E3(e)) — nunca o objeto resolvido pelo service.
export type CarrierResolution = {
  readonly registered: boolean;
  readonly authorized: boolean;
  readonly denial: CarrierDenial | null;
  readonly vehicleId: string | null;
  readonly authorizedUntil: Date | null;
};

// Item do checklist de liberação — SNAPSHOT do JurisdictionProfile.releaseRequirements no ATO (I9).
export type ReleaseRequirementCheck = {
  readonly id: string;
  readonly tenantId: string;
  readonly releaseId: string;
  readonly code: string;
  readonly label: string;
  readonly required: boolean;
  readonly satisfied: boolean;
  readonly note?: string;
  readonly attachmentId?: string;
  readonly attachmentAutomatic?: boolean;
  readonly checkedBy?: string;
  readonly checkedAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// B-LIBERACAO-VERSAO (F1) — carimbo de quem gravou cada campo, em qual versão. NUNCA guarda valor (§2.8).
export type FieldVersionStamp = { readonly v: number; readonly by: string | null };
export type FieldVersions = Record<string, FieldVersionStamp>;

// Dossiê da liberação. settledTotal = string canônica "0.00" (Decimal(12,2)).
export type ImpoundRelease = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: ReleaseKind;
  readonly status: ReleaseStatus;
  readonly authorityApprovedBy?: string;
  readonly authorityApprovedAt?: Date;
  readonly authorityReference?: string;
  readonly authorityNote?: string;
  // Ω5P PR-19 — proveniência: credencial do authority-portal que aprovou (D-Ω5P-AUTH-09). undefined = via stand-in
  // release:approve (tenant_admin/manager) — NUNCA exposto na resposta pública do portal (§2.8).
  readonly authorityCredentialId?: string;
  /** Anexo que sustenta a autorização dada por dentro; vazio no portal da autoridade e no que é anterior à regra. */
  readonly authorityDocumentId?: string;
  /** Texto livre de quem conferiu o sistema antigo e autorizou. Nunca em auditoria, log ou aviso. */
  readonly authoritySamePersonReason?: string;
  readonly recipientName?: string;
  readonly recipientDocument?: string;
  readonly recipientRelationship?: RecipientRelationship;
  // B-LEG-M08-03 — quem retira escolhido entre as pessoas do processo (os campos de texto acima continuam como retrato).
  readonly recipientPartyId?: string;
  // B-LEG-M02-04b-serv (E2.10) — versão do retirante: seq do último RELEASE_RECIPIENT_CHANGED desta liberação
  // (0 = nunca trocou). Trocar o retirante, inclusive só o nome, sobe a versão e invalida assinatura e ciência.
  readonly recipientVersion?: number;
  readonly invoiceRecipientRole?: InvoiceRecipientRole;
  // B-LEG-M01-06a — transporte declarado + retrato do transportador (§2.8: placa e PII só na tabela de
  // domínio; NUNCA no evento RELEASE, na cadeia hash, no audit ou em resposta de erro).
  readonly transportMode?: TransportMode;
  readonly carrierPlate?: string;
  readonly carrierVehicleId?: string;
  readonly carrierAuthorizedUntil?: Date;
  // release_date_informed (P-06-2=A): dado declarativo, passada/hoje no fuso do pátio; released_at segue o
  // instante real do servidor.
  readonly releaseDateInformed?: Date;
  // Contato do retirador (PII — §2.8). phone/street são re-checados sob lock no consume e na saída FOR_REPAIR
  // (reason recipient_contact_missing — EM-M01-06a OPÇÃO A).
  readonly recipientPhone?: string;
  readonly recipientPostalCode?: string;
  readonly recipientStreet?: string;
  readonly recipientNumber?: string;
  readonly recipientComplement?: string;
  readonly recipientNeighborhood?: string;
  readonly recipientCity?: string;
  readonly recipientState?: string;
  readonly releasedAt?: Date;
  readonly repairDeadline?: Date;
  readonly settledTotal?: string;
  // B-LIBERACAO-VERSAO (F1) — versão de conteúdo (sobe a cada gravação ACEITA de campo digitado) e carimbos por campo.
  // contentVersion alimenta o token de leitura; fieldVersions fica FORA da resposta (usa-se só na conferência).
  readonly contentVersion: number;
  readonly fieldVersions: FieldVersions;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ReleaseView = {
  readonly release: ImpoundRelease;
  /** Só na leitura financeira: mesma exceção da guarda para pagamento integral no sistema antigo. */
  readonly legacyPaidInFull?: boolean;
  readonly checks: readonly ReleaseRequirementCheck[];
  /** Só na leitura e só para quem autoriza neste pátio. */
  readonly approval?: ReleaseApprovalView;
  /** Só na leitura e só quando a autorização de pé foi dada por dentro; `allowed`: esta pessoa pode desfazê-la agora. */
  readonly approvalUndo?: ApprovalUndoView;
  /** Só na revogação depois da saída: o processo novo que espera a volta do veículo. */
  readonly returnProcessId?: string;
};

export type ReleaseApprovalDocument = {
  readonly id: string;
  readonly documentType: CustodyDocumentType;
  readonly uploadedAt: Date;
  readonly uploadedByName?: string;
};

export type ReleaseApprovalView = {
  readonly documentType: CustodyDocumentType;
  readonly documents: readonly ReleaseApprovalDocument[];
  readonly checkedLegacy: boolean;
  readonly samePersonReason?: string;
};

export type ReleaseApprovalQuery = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: CustodyDocumentType;
  readonly userId: string;
};

/** A liberação ativa como a prova de saída a enxerga (B-LEG-M02-04b-serv, E2.7: o porto recebe a liberação). */
export type YardExitProofReleaseRef = {
  readonly id: string;
  readonly createdAt: Date;
  readonly recipientPartyId?: string | null;
  readonly recipientVersion?: number;
};

export type YardExitProofPort = (
  tenantId: string,
  processId: string,
  release: YardExitProofReleaseRef,
) => Promise<YardExitProofStatus>;

export type ReleaseTermReaders = {
  readonly accessScopes: UserAccessScopeReader;
  readonly yards: Pick<YardRepository, "findYardById">;
  readonly branches: Pick<BranchRepository, "findById">;
  readonly vehicleTypes: Pick<VehicleTypeRepository, "findById">;
  readonly processParties: Pick<ProcessPartyRoleRepository, "listByProcess">;
  readonly parties: Pick<PartyRepository, "findLegalParty" | "findById" | "logAccess">;
  readonly events: Pick<ImpoundRepository, "listEvents">;
  // B-LEG-IMPRESSOS-F2c-srv — os itens cobrados do termo (charge.term-items.ts). undefined = processo inexistente.
  readonly chargeTermItems: ChargeTermItemsReader;
};

export type ReleaseTerm = {
  readonly kind: ReleaseKind;
  readonly titleVariant: TermTemplate;
  readonly issuer: { readonly legalName: string; readonly document: string; readonly configured: boolean };
  readonly letterhead: { readonly source: "BRANCH" | "YARD"; readonly branchId: string | null; readonly hasLogo: boolean; readonly address: string; readonly phone: string; readonly email: string };
  readonly vehicle: { readonly enteredDate: string; readonly enteredTime: string; readonly origin: string; readonly removalDocumentNumber: string; readonly typeName: string; readonly plate: string; readonly brand: string; readonly model: string; readonly color: string; readonly chassis: string; readonly renavam: string; readonly ownerName: string; readonly ownerDocument: string };
  readonly recipient: { readonly name: string; readonly document: string; readonly documentKind: "CPF_CNPJ" | "FOREIGN"; readonly phone: string };
  readonly yard: { readonly addressLine: string; readonly neighborhood: string; readonly cityState: string; readonly city: string; readonly timeZone: string };
  readonly amount: { readonly receivedTotal: string; readonly paidAt: string | null; readonly releasedAt: string | null };
  // B-LEG-IMPRESSOS-F2c-srv, P-F2c-2 = A — todo papel que lê o termo recebe os itens cobrados.
  readonly charges: ChargeTermItems;
  readonly personalDataRead: boolean;
};

// Snapshot de UM requisito do perfil (o que o start congela na tabela-filha).
export type RequirementSnapshot = {
  readonly code: string;
  readonly label: string;
  readonly required: boolean;
};

export type ReleaseChargeBasis = {
  readonly expectedDailyCount: number;
  readonly enteredAt: Date | null;
  readonly frozenAt: Date | null;
};

type StartReleaseChargeOperations = {
  closeDailies(): Promise<{ readonly errors: number }>;
  readState(): Promise<ReleaseChargeState | undefined>;
};

// ── Inputs de repositório ─────────────────────────────────────────────────────────────────────────────────────
export type StartReleaseInput = RecipientContactFields & {
  readonly recipientRegistration?: RecipientRegistration;
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // ACTIVE_CUSTODY (guarda de corrida sob lock)
  readonly kind: ReleaseKind;
  readonly requirements: readonly RequirementSnapshot[];
  readonly recipientName?: string;
  readonly recipientDocument?: string;
  readonly recipientRelationship?: RecipientRelationship;
  readonly recipientPartyId?: string;
  readonly invoiceRecipientRole?: InvoiceRecipientRole;
  readonly actorId?: string;
  readonly occurredAt: Date;
} & (
  | { readonly chargeBasis: ReleaseChargeBasis; readonly prepareChargeBasis?: never }
  | {
    readonly chargeBasis?: never;
    // Executado depois da barreira do lote. No Prisma, as duas operações usam a transação da abertura.
    readonly prepareChargeBasis: (operations?: StartReleaseChargeOperations) => Promise<ReleaseChargeBasis>;
  }
);

// Ω5P PR-10b — cria o dossiê FOR_REPAIR (IN_PROGRESS) SEM transicionar o processo (montar). Sem checklist (o
// FOR_REPAIR não exige requisitos — art. 271 §2º ≠ §1º). O partial-unique barra 2 liberações em curso.
export type StartForRepairInput = RecipientContactFields & {
  readonly recipientRegistration?: RecipientRegistration;
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedStatus: ImpoundStatus; // ACTIVE_CUSTODY (defensivo, evita dossiê órfão)
  readonly repairDeadline: Date;
  readonly recipientName?: string;
  readonly recipientDocument?: string;
  readonly recipientRelationship?: RecipientRelationship;
  readonly recipientPartyId?: string;
  readonly invoiceRecipientRole?: InvoiceRecipientRole;
  // B-LEG-M01-06a (§1 item 10): o dossiê de reparo aceita os MESMOS campos de contato, data e transporte.
  readonly releaseDateInformed?: Date;
  readonly transportMode?: TransportMode;
  readonly carrierPlate?: string;
  readonly actorId?: string;
};

// Ω5P PR-10b — SAÍDA atômica: lock do processo (expectedFrom ACTIVE_CUSTODY) + re-verifica dossiê FOR_REPAIR
// aprovado+recipient+deadline sob lock + transição→RELEASED_FOR_REPAIR (setFrozenAt=false) + STATUS_CHANGE + vacate.
export type ExitForRepairInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly expectedFrom: ImpoundStatus; // ACTIVE_CUSTODY
  readonly actorId?: string;
  readonly occurredAt: Date;
  // B-LIBERACAO-VERSAO (F1) — token de leitura (opcional por dentro; a rota exige quando já há saída montada).
  readonly expectedVersion?: string;
};

// Ω5P PR-10b — RETORNO atômico: lock (expectedFrom RELEASED_FOR_REPAIR) + dossiê→RETURNED + STATUS_CHANGE (não congela).
export type ReturnFromRepairInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly expectedFrom: ImpoundStatus; // RELEASED_FOR_REPAIR
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// B-LEG-M01-06a — contato de quem retira (PII, §2.8). undefined = não muda; null = apaga (a pessoa escolhida mudou e
// não tem esse contato no cadastro: o da pessoa anterior não pode ficar no retrato).
export type RecipientContactFields = {
  readonly recipientPhone?: string | null;
  readonly recipientPostalCode?: string | null;
  readonly recipientStreet?: string | null;
  readonly recipientNumber?: string | null;
  readonly recipientComplement?: string | null;
  readonly recipientNeighborhood?: string | null;
  readonly recipientCity?: string | null;
  readonly recipientState?: string | null;
};

export type SetRecipientInput = RecipientContactFields & {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly recipientName?: string;
  readonly recipientDocument?: string;
  readonly recipientRelationship?: RecipientRelationship;
  readonly recipientPartyId?: string;
  readonly invoiceRecipientRole?: InvoiceRecipientRole;
  // B-LEG-M01-06a (§1 item 7) — contato do retirador e data informada (T-09/T-10).
  readonly releaseDateInformed?: Date;
  readonly actorId?: string;
  // B-LIBERACAO-VERSAO (F1) — token de leitura `<id>:<número>` (opcional por dentro: chamada interna não confere).
  readonly expectedVersion?: string;
  // Terceiro a registrar NO PROCESSO, dentro da transação da gravação (depois da conferência da versão).
  readonly recipientRegistration?: RecipientRegistration;
  // Se o ator lê dado pessoal (parties:read_personal): habilita a exceção "repeti a minha própria gravação".
  readonly readsPersonal?: boolean;
};

// B-LEG-M01-06a (§1 item 3) — POST …/release/transport: SOBRESCREVE modo + placa normalizada do release ATIVO. Após o
// consume → 409 release_completed (T-01). THIRD_PARTY sem placa → 422 carrier_plate_missing (service; o CHECK do
// banco cobre o INSERT direto). carrierPlate null apaga a placa do terceiro (passou a conveniado).
export type SetTransportInput = {
  readonly tenantId: string;
  readonly releaseId: string;
  readonly transportMode: TransportMode;
  readonly carrierPlate: string | null;
  readonly actorId?: string;
  // B-LIBERACAO-VERSAO (F1) — token de leitura `<id>:<número>` (opcional por dentro).
  readonly expectedVersion?: string;
  readonly readsPersonal?: boolean;
};

export type SetRequirementCheckInput = {
  readonly tenantId: string;
  readonly releaseId: string;
  readonly code: string;
  readonly satisfied: boolean;
  readonly note?: string;
  readonly attachmentId?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type ApproveReleaseInput = {
  readonly tenantId: string;
  readonly releaseId: string;
  readonly authorityReference?: string;
  readonly authorityNote?: string;
  readonly actorId?: string;
  // Ω5P PR-19 — SOMA-SE ao stand-in (D-Ω5P-AUTH-09): undefined nesta via de sempre (stand-in release:approve, sem
  // mudança); setado SÓ quando a via é o authority-portal (a credencial que decidiu, nunca o actorId de usuário).
  readonly authorityCredentialId?: string;
};

// B-SUPERVISOR-AUTORIZA-SAIDA — autorização dada POR DENTRO: sempre com o documento guardado desta passagem. O portal da
// autoridade continua em `approve`, que não muda.
export type ApproveWithDocumentInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly actorId: string;
  readonly reference: string;
  readonly documentId: string;
  readonly note?: string;
  readonly samePersonReason?: string;
};

// Consumação (salto B). O gate resolvido pelo serviço é RE-VERIFICADO sob FOR UPDATE no repo (anti-TOCTOU).
export type ConsumeReleaseInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly expectedFrom: ImpoundStatus; // RELEASE_IN_PROGRESS
  readonly settledTotal: string;
  readonly overAccruedDailyIds: readonly string[]; // reconciliação: cada uma DEVE ter estorno (re-check sob lock)
  readonly eventPayload: CanonicalValue; // snapshot RELEASE (§2.8: só refs/hashes/valores-string — construído no serviço)
  readonly actorId?: string;
  readonly occurredAt: Date;
  readonly chargeBasis: ReleaseChargeBasis;
  /** Somente a rota real ativa o fechamento; callers probatórios legados do repositório mantêm o snapshot. */
  readonly closeDailiesInsideTransaction?: boolean;
  // B-LIBERACAO-VERSAO (F1) — token de leitura (opcional por dentro; a rota exige na borda).
  readonly expectedVersion?: string;
};

// B-LEG-M09-05 — ato de revogação da liberação pela autoridade/console. O APPROVED original fica intacto;
// esta linha nova aponta para ele via reverses_decision_id e guarda o revogador em forma exclusiva.
export type ReleaseAuthorityReversal = {
  readonly id: string;
  readonly tenantId: string;
  readonly releaseId: string;
  readonly reversesDecisionId: string;
  readonly decision: "REVOKED";
  readonly actorCredentialId?: string;
  readonly actorUserId?: string;
  readonly clientActionId?: string;
  readonly requestHash?: string;
  readonly reason: string;
  readonly reference?: string;
  readonly decidedAt: Date;
  readonly createdAt: Date;
};

// Revogação PRÉ-SAÍDA (05a): devolve o processo à custódia sem tocar released_at nem quitação.
export type RevertReleaseInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly expectedFrom: ImpoundStatus; // RELEASE_IN_PROGRESS
  readonly reason: string;
  readonly reference: string;
  readonly actorUserId?: string;
  readonly actorCredentialId?: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly occurredAt: Date;
};

// Revogação PÓS-SAÍDA (05b): a liberação e o dinheiro ficam como estão; `yardId` é o pátio para onde o veículo volta.
export type RevertAfterExitInput = Omit<RevertReleaseInput, "expectedFrom" | "releaseId" | "actorCredentialId" | "actorUserId"> & {
  readonly actorUserId: string;
  readonly yardId: string;
};

// B-LIBERACAO-VERSAO (F1) — dados do terceiro a registrar NO PROCESSO dentro da transação da gravação.
export type RecipientRegistration = {
  readonly partyId: string;
  readonly processId: string;
  readonly snapshot: PartyRoleSnapshot;
  readonly source: string;
};

// B-AUTORIZACAO-INTERNA-DESFAZER — desfaz uma autorização dada POR DENTRO (release:approve), sem apagar história.
// approvedAt é a hora da autorização que a pessoa está vendo (anti-TOCTOU); a história copia os valores sob a trava.
export type UndoApprovalInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly permissions: readonly string[];
  readonly approvedAt: Date;
  readonly reason: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly occurredAt: Date;
};

/** `undoId` e `ownAct` vêm da história: no reenvio a liberação já não diz quem tinha autorizado. */
export type UndoApprovalResult = {
  readonly view: ReleaseView;
  readonly undoId: string;
  readonly ownAct: boolean;
  readonly replayed: boolean;
};

// Linha da história append-only: retrato de QUEM autorizou, quando, com qual referência/documento e o texto livre
// de mesma pessoa (M-04), além de quem desfez, quando e por quê. Nada é apagado da autorização original.
export type ReleaseInternalApprovalUndo = {
  readonly id: string;
  readonly tenantId: string;
  readonly releaseId: string;
  readonly approvedBy?: string;
  readonly approvedAt: Date;
  readonly authorityReference?: string;
  readonly authorityNote?: string;
  readonly documentId?: string;
  readonly samePersonReason?: string;
  readonly undoneBy: string;
  readonly undoneAt: Date;
  readonly reason: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly createdAt: Date;
};

// Presente só quando a autorização de pé foi dada por dentro: é o que separa o cartão de desfazer do cartão do portal.
export type ApprovalUndoView = {
  readonly allowed: boolean;
};

// B-LEG-M08-03 — port de pessoas para a liberação (dono = módulo parties; release só consome). Opcional no
// construtor do serviço para não quebrar composições existentes; sem ele, o caminho por pessoa recusa.
export type ReleasePartiesPort = {
  findParty(tenantId: string, partyId: string): Promise<Party | undefined>;
  activeRolesForParty(tenantId: string, processId: string, partyId: string): Promise<readonly ProcessPartyRole[]>;
  hasActiveRole(tenantId: string, processId: string, role: string): Promise<boolean>;
  registerRecipient(input: { tenantId: string; processId: string; partyId: string; snapshot: PartyRoleSnapshot; source: string; actorId?: string }): Promise<ProcessPartyRole>;
};

export class ReleaseError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ReleaseError";
  }
}
