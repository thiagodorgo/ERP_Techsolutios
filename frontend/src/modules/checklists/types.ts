import type { CollectionJustification } from "./checklist-collection";

export type TenantChecklistType = "towing_collection" | "towing_delivery" | "technical_evidence" | "custom";

export type TenantChecklistStatus = "draft" | "published" | "inactive" | "archived";

export type TenantChecklistUiState = "pending_changes";

export type TenantChecklistComponentType =
  | "vehicle_selector"
  | "damage_map"
  | "photo_upload"
  | "observation"
  | "comparison"
  | "before_after"
  | "acknowledgement"
  // CHECKLIST P1 PR-01 — alinhados ao backend/catálogo e ao que o mobile já renderiza.
  | "single_choice"
  | "multi_choice"
  | "signature";

export type ChecklistRunStatus =
  | "in_progress"
  | "completed"
  | "completed_with_divergence"
  | "pending_acknowledgement"
  | "cancelled";

export type ChecklistJsonPrimitive = string | number | boolean | null;
export type ChecklistJsonValue =
  | ChecklistJsonPrimitive
  | ChecklistJsonValue[]
  | { readonly [key: string]: ChecklistJsonValue };
export type ChecklistJsonRecord = Record<string, ChecklistJsonValue>;

export type ChecklistAttachmentMetadata = Record<string, unknown> & {
  storageDriver?: string;
  storageKey?: string;
  checksumSha256?: string;
};

export type ChecklistRuntimeComponentType = TenantChecklistComponentType;

export type TenantChecklistComponent = {
  id: string;
  tenantId?: string;
  templateId?: string;
  componentKey: string;
  label: string;
  type: TenantChecklistComponentType;
  required: boolean;
  orderIndex: number;
  config: ChecklistJsonRecord;
  validationRules: ChecklistJsonRecord;
  visibilityRules: ChecklistJsonRecord;
  createdAt?: string;
  updatedAt?: string;
};

export type ChecklistAvailableItem = TenantChecklist;

export type ChecklistRuntimeComponent = TenantChecklistComponent;

export type ChecklistRenderSchema = {
  id: string;
  name: string;
  description?: string;
  type: TenantChecklistType;
  version: number;
  schema: Record<string, unknown>;
  components: ChecklistRuntimeComponent[];
};

export type TenantChecklistComponentCatalogItem = {
  type: TenantChecklistComponentType;
  label: string;
  description: string;
  defaultConfig: ChecklistJsonRecord;
};

export type TenantChecklist = {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  type: TenantChecklistType;
  status: TenantChecklistStatus;
  version: number;
  schema: Record<string, unknown>;
  components: TenantChecklistComponent[];
  createdBy?: string;
  updatedBy?: string;
  publishedAt?: string;
  createdAt?: string;
  updatedAt: string;
  deletedAt?: string;
  /**
   * B-SAN3-22 — vistorias em andamento (conhecidas pelo servidor) que usam este modelo. Vem em TODA resposta de
   * modelo ÚNICO (detalhe, salvar, publicar, inativar); a lista não traz. Ausente = não confirmado: o editor trava
   * os campos por segurança (fail-closed), nunca libera.
   */
  activeRuns?: number;
};

export type ChecklistApiContext = {
  token?: string;
  tenantId: string;
  branchId?: string;
  role: string;
  permissions: string[];
};

export type TenantChecklistComponentInput = {
  componentKey: string;
  type: TenantChecklistComponentType;
  label: string;
  required: boolean;
  orderIndex: number;
  config: ChecklistJsonRecord;
  validationRules: ChecklistJsonRecord;
  visibilityRules: ChecklistJsonRecord;
};

export type TenantChecklistBuilderComponent = TenantChecklistComponentInput & {
  id: string;
};

export type TenantChecklistBuilderDraft = {
  name: string;
  description: string;
  type: TenantChecklistType;
  components: TenantChecklistBuilderComponent[];
};

export type CreateTenantChecklistInput = {
  name: string;
  description?: string;
  type: TenantChecklistType;
  schema: Record<string, unknown>;
  components: TenantChecklistComponentInput[];
};

export type UpdateTenantChecklistInput = Partial<CreateTenantChecklistInput> & {
  /** B-SAN3-22 — `updatedAt` da última leitura do modelo (GET/salvar/publicar). Obrigatório: sem ele o servidor responde 400. */
  expectedUpdatedAt: string;
  status?: TenantChecklistStatus;
};

export type ChecklistMarker = {
  id: string;
  tenantId?: string;
  runId?: string;
  componentId: string;
  x: number;
  y: number;
  markerType: string;
  description?: string;
  metadata?: ChecklistJsonRecord;
  createdBy?: string;
  createdAt?: string;
  label?: string;
  severity?: "low" | "medium" | "high";
};

export type ChecklistAttachment = {
  id: string;
  tenantId?: string;
  runId: string;
  componentId: string;
  fileUrl: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  metadata: ChecklistAttachmentMetadata;
  createdBy?: string;
  createdAt: string;
  checksum?: string;
  storageDriver?: string;
  storageKey?: string;
};

export type ChecklistAttachmentUploadInput = {
  context: ChecklistApiContext;
  runId: string;
  componentId: string;
  file: File;
  metadata?: ChecklistAttachmentMetadata;
};

export type ChecklistAttachmentUploadResult = {
  attachment: ChecklistAttachment;
};

export type ChecklistAttachmentDownloadResult = {
  blob: Blob;
  objectUrl: string;
  fileName: string;
  mimeType: string;
};

export type ChecklistAcknowledgement = {
  id: string;
  tenantId?: string;
  runId?: string;
  acknowledgedBy?: string;
  message: string;
  observation?: string;
  acknowledgedAt?: string;
  metadata?: ChecklistJsonRecord;
  label?: string;
  accepted?: boolean;
  acceptedBy?: string;
  acceptedAt?: string;
};

export type ChecklistRunAnswer = {
  id?: string;
  tenantId?: string;
  runId?: string;
  componentId: string;
  value: unknown;
  metadata?: ChecklistJsonRecord;
  createdAt?: string;
  updatedAt?: string;
};

export type ChecklistRun = {
  id: string;
  tenantId?: string;
  templateId: string;
  templateVersion: number;
  checklistId?: string;
  checklistVersion?: number;
  type?: TenantChecklistType;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  // CHECKLIST P1 PR-03 — quando esta vistoria nasceu da reabertura de uma concluída, aponta para a versão
  // anterior e traz o motivo declarado na reabertura.
  reopenedFromRunId?: string | null;
  reopenReason?: string | null;
  // d15colsrv (F4) — só a leitura de detalhe (comparação) traz a fase, a exceção e a justificativa.
  role?: string | null;
  isCollectionException?: boolean;
  phaseUnidentified?: boolean;
  collectionJustification?: CollectionJustification | null;
  status: ChecklistRunStatus;
  startedBy?: string | null;
  completedBy?: string | null;
  startedAt: string;
  completedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  markers?: ChecklistMarker[];
  attachments?: ChecklistAttachment[];
  acknowledgements?: ChecklistAcknowledgement[];
  answers?: ChecklistRunAnswer[];
};

export type ChecklistRunDetails = {
  run: ChecklistRun;
  answers: ChecklistRunAnswer[];
  attachments: ChecklistAttachment[];
  markers: ChecklistMarker[];
  acknowledgements: ChecklistAcknowledgement[];
};

export type CreateChecklistRunInput = {
  checklistId: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  collectionJustification?: string;
  clientActionId?: string;
  answers?: ChecklistRunAnswer[];
};

export type UpdateChecklistRunInput = {
  status?: ChecklistRunStatus;
  answers: (ChecklistRunAnswer & { expectedVersion?: string | null })[];
};

export type CreateChecklistMarkerInput = {
  componentId: string;
  x: number;
  y: number;
  markerType: string;
  description?: string;
  metadata?: ChecklistJsonRecord;
};

export type ChecklistDivergence = {
  componentId: string;
  fileUrl: string;
  fileName?: string;
  mimeType?: string;
  observation: string;
  metadata?: ChecklistJsonRecord;
};

export type CreateChecklistAcknowledgementInput = {
  message: string;
  observation?: string;
  metadata?: ChecklistJsonRecord;
};

export type ChecklistRunComparison = {
  run: ChecklistRun;
  template?: TenantChecklist | null;
  answers: ChecklistRunAnswer[];
  attachments: ChecklistAttachment[];
  markers: ChecklistMarker[];
  comparison: {
    status: ChecklistRunStatus;
    divergence: boolean;
  };
};

// F21 — qual vistoria vale para qual etapa, tipo de veículo e pátio (contrato `checklist_applicability@2026-12-26.b-cadsem-f21`).
export type ApplicabilityRole = "collection" | "delivery" | "generic" | "custody_yard" | "custody_exit";
export type ApplicabilityVehicleType = "CAR" | "MOTORCYCLE" | "TRUCK" | "TRAILER";

export type ApplicabilityRuleInput = {
  readonly role: ApplicabilityRole;
  readonly vehicleInspectionType?: ApplicabilityVehicleType;
  /** Ausente = todos os pátios. */
  readonly yardId?: string;
};

export type ApplicabilityRule = {
  readonly id: string;
  readonly templateId: string;
  readonly role: ApplicabilityRole;
  readonly vehicleInspectionType: ApplicabilityVehicleType | null;
  readonly yardId: string | null;
  readonly serviceType: string | null;
  readonly serviceCatalogId: string | null;
  readonly customerId: string | null;
  readonly isActive: boolean;
};

export type ApplicabilityRulePatch = {
  readonly role?: ApplicabilityRole;
  readonly vehicleInspectionType?: ApplicabilityVehicleType | null;
  readonly yardId?: string | null;
  readonly isActive?: boolean;
};
