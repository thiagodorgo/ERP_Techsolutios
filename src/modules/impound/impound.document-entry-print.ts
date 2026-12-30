import type { AttachmentRepository, EntryInspectionAttachment } from "../attachments/attachment.repository.js";
import { USER_TERM_IDENTITY_ENTITY_TYPE } from "../attachments/attachment.types.js";
import type { BranchRepository } from "../branches/branch.repository.js";
import type { ChecklistRepository, RepositoryRunDetails } from "../checklists/checklist.repository.js";
import { parseChecklistSignatureAnswer } from "../checklists/checklist.signature.js";
import type { YardRepository } from "../yard/yard.repository.js";
import type { ImpoundChecklistLinkRepository } from "./impound.checklist-link.repository.js";
import { ENTRY_LEGACY_INSPECTION_SLOTS, ENTRY_LEGACY_VEHICLE_SLOTS } from "./impound.document-entry-layout.js";
import type { InspectionVersionSnapshot } from "./impound.intake.types.js";
import { ImpoundDocumentError } from "./impound.document.types.js";
import type { ImpoundProcess } from "./impound.types.js";

type EntryPrintReaders = {
  yards: Pick<YardRepository, "findYardById">;
  branches: Pick<BranchRepository, "findById">;
  checklistLinks: Pick<ImpoundChecklistLinkRepository, "listChecklistRunsForProcess">;
  checklists: Pick<ChecklistRepository, "getRun" | "getTemplateForRun">;
  attachments: Pick<AttachmentRepository, "listAttachments" | "findById">;
  retainImages(tenantId: string, references: readonly EntryInspectionAttachment[]): Promise<boolean>;
};

// O impresso legado repete o cabeçalho na segunda página. Coordenadas em pontos, a partir do alto da folha.
const ENTRY_PHOTO_SLOTS = [
  { position: "FRONT", page: 1, x: 30, y: 430, width: 230, height: 150 },
  { position: "REAR", page: 1, x: 330, y: 430, width: 230, height: 150 },
  { position: "RIGHT", page: 2, x: 40, y: 240, width: 135, height: 80 },
  { position: "LEFT", page: 2, x: 225, y: 240, width: 135, height: 80 },
  { position: "CHASSIS_ID", page: 2, x: 420, y: 240, width: 135, height: 80 },
  { position: "ENGINE", page: 2, x: 40, y: 370, width: 135, height: 80 },
  { position: "ADDITIONAL_01", page: 2, x: 225, y: 370, width: 135, height: 80 },
  { position: "ADDITIONAL_02", page: 2, x: 420, y: 370, width: 135, height: 80 },
  { position: "ADDITIONAL_03", page: 2, x: 40, y: 500, width: 135, height: 80 },
  { position: "ADDITIONAL_04", page: 2, x: 225, y: 500, width: 135, height: 80 },
  { position: "ADDITIONAL_05", page: 2, x: 420, y: 500, width: 135, height: 80 },
] as const;

export async function buildEntryInspectionPrint(
  process: ImpoundProcess,
  snapshot: InspectionVersionSnapshot,
  readers: EntryPrintReaders,
) {
  const { tenantId } = process;
  const [yard, linked, identityFiles] = await Promise.all([
    process.yardId ? readers.yards.findYardById(tenantId, process.yardId) : undefined,
    readers.checklistLinks.listChecklistRunsForProcess(tenantId, process.id),
    snapshot.completedBy
      ? readers.attachments.listAttachments(tenantId, USER_TERM_IDENTITY_ENTITY_TYPE, snapshot.completedBy)
      : [],
  ]);
  const branchId = process.branchId ?? yard?.branchId;
  const entry = linked.find(({ role }) => role === "custody_yard");
  const runId = entry?.currentRunId ?? entry?.id;
  const [branch, run] = await Promise.all([
    branchId ? readers.branches.findById(tenantId, branchId) : undefined,
    runId ? readers.checklists.getRun(tenantId, runId) : undefined,
  ]);
  const completedRun = run?.run.completedAt ? run : undefined;
  const template = completedRun && await readers.checklists.getTemplateForRun(tenantId, completedRun.run.templateId);
  const components = template && completedRun && template.version === completedRun.run.templateVersion
    ? [...template.components].sort((a, b) => a.orderIndex - b.orderIndex).filter(({ type }) => type !== "signature")
    : [];
  const answers = new Map(completedRun?.answers.map(({ componentId, value }) => [componentId, value]));
  const items = components.map(({ id, label }) => ({ label, value: printableAnswer(answers.get(id)) }));
  const byKey = new Map(components.map(({ componentKey }, index) => [componentKey, items[index]?.value ?? null]));
  const legacyItems = ENTRY_LEGACY_INSPECTION_SLOTS.map(([column, label, x, valueX, y]) => ({
    label, value: byKey.get(`vistoria1.${column}`) ?? null, x, valueX, y,
  }));
  const inspectorSignature = signatureFromRun(completedRun, ["inspector", "agent"]);
  const driverSignature = signatureFromRun(completedRun, ["driver", "responsible"]);
  const enteredAt = process.enteredAt ?? process.declaredEnteredAt;
  const timeZone = yard?.timezone ?? "America/Sao_Paulo";
  const storedIdentityFiles = identityFiles.filter(({ status }) => status === "stored");
  const entryPhotos = new Map(snapshot.photos.filter(({ stage }) => stage === "ENTRY")
    .map(({ position, attachmentId }) => [position, attachmentId]));

  const signature = inspectorSignature ? undefined : storedIdentityFiles.find(({ metadata }) => metadata.documentType === "signature");
  const card = storedIdentityFiles.find(({ metadata }) => metadata.documentType === "functional_card");
  const logo = branch?.logoAttachmentId ? await readers.attachments.findById(tenantId, branch.logoAttachmentId) : undefined;
  const retainedLogo = logo?.entityType === "branch" && logo.entityId === branch?.id && logo.status === "stored" ? logo : undefined;
  const references: EntryInspectionAttachment[] = [];
  if (retainedLogo) references.push({ id: retainedLogo.id, entityType: "branch", entityId: retainedLogo.entityId });
  for (const attachment of [signature, card]) {
    if (attachment) references.push({ id: attachment.id, entityType: USER_TERM_IDENTITY_ENTITY_TYPE, entityId: attachment.entityId });
  }
  if (references.length > 0 && !await readers.retainImages(tenantId, references)) {
    throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "entry_term_media_changed",
      "Uma imagem da vistoria mudou durante a emissão. Releia os dados e tente de novo.");
  }
  const logoAttachmentId = retainedLogo?.id ?? null;

  // Ordem do impresso de entrada: cabeçalho nas duas páginas, dados do veículo, vistoria, fotos e assinaturas.
  return {
    title: "CHECKLIST DE ENTRADA DO VEÍCULO",
    paper: "A4",
    pages: 2,
    header: {
      logoAttachmentId,
      logoPosition: { x: 20, y: 15, width: 70, height: 70 },
      company: branch?.name ?? null,
      cnpj: branch?.cnpj ?? null,
      address: [branch?.street, branch?.number, branch?.district, branch?.city].filter(Boolean).join(", ") || null,
      phone: branch?.phone ?? null,
      email: branch?.companyEmail ?? null,
      yard: yard?.name ?? null,
    },
    vehicle: {
      title: "Dados do Veículo",
      fields: [
        field("Origem", process.removalOriginCity ?? process.originAuthority),
        field("Motorista", null),
        field("Data", enteredAt && new Intl.DateTimeFormat("pt-BR", { timeZone }).format(enteredAt)),
        field("Hora", enteredAt && new Intl.DateTimeFormat("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit" }).format(enteredAt)),
        field("Plataforma", null),
        field("Condutor", process.driverName),
        field("Tipo", process.vehicleCategory),
        field("Contato", null),
        field("Ano", process.vehicleYear ?? snapshot.manufactureYear),
        field("Cor", process.vehicleColor),
        field("Marca", process.vehicleBrand),
        field("Modelo", process.vehicleModel),
        field("Chassi", process.vehicleChassis),
        field("Km", snapshot.odometerKm),
        field("DRV", process.removalDocumentNumber),
        field("Placa", process.vehiclePlate),
        field("Renavam", process.vehicleRenavam),
        field("Destino", process.removalDestinationCity ?? yard?.name),
        field("Motivo", process.legalBasis ?? process.unidentifiedReason),
      ].map((value, index) => {
        const [x, valueX, y] = ENTRY_LEGACY_VEHICLE_SLOTS[index]!;
        return { ...value, x, valueX, y };
      }),
    },
    inspection: {
      title: "Dados da Vistoria",
      legend: "Legenda: S = Sim | N = Não | A = Avariado",
      items,
      legacyItems,
      observationsLabel: "Observação",
      observations: snapshot.observations,
    },
    photos: ENTRY_PHOTO_SLOTS.map((slot) => ({ ...slot, attachmentId: entryPhotos.get(slot.position) ?? null })),
    signatures: [
      {
        label: "Assinatura do Vistoriador",
        position: { page: 2, x: 45, y: 740, width: 200, height: 35 },
        name: snapshot.agentName,
        ...(inspectorSignature ? { checklistRunId: completedRun?.run.id } : {}),
        attachmentId: inspectorSignature ?? signature?.id ?? null,
        functionalCardAttachmentId: card?.id ?? null,
      },
      {
        label: "Assinatura do Condutor",
        position: { page: 2, x: 340, y: 740, width: 200, height: 35 },
        name: snapshot.signerName,
        status: snapshot.signatureStatus,
        signedAt: snapshot.signedAt,
        ...(driverSignature ? { checklistRunId: completedRun?.run.id } : {}),
        attachmentId: driverSignature ?? null,
      },
    ],
  };
}

function field(label: string, value: string | number | null | undefined) {
  return { label, value: value ?? null };
}

function printableAnswer(value: unknown): string | number | boolean | null {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value.join(", ");
  return null;
}

function signatureFromRun(details: RepositoryRunDetails | undefined, roles: readonly string[]) {
  for (const answer of details?.answers ?? []) {
    const signature = parseChecklistSignatureAnswer(answer.value);
    if (signature?.status !== "signed" || !roles.includes(signature.role)) continue;
    if (details?.attachments.some(({ id, componentId }) => id === signature.attachmentId && componentId === answer.componentId)) {
      return signature.attachmentId;
    }
  }
  return undefined;
}
