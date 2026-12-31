import { hasManagedAttachmentStorage } from "./checklist.dto.js";
import type { RepositoryRunDetails } from "./checklist.repository.js";
import { parseChecklistSignatureAnswer } from "./checklist.signature.js";
import type { ChecklistTemplateComponent, ChecklistType } from "./checklist.types.js";
import { isEmptyAnswer, readPhotos, type OverviewPhoto } from "./checklist-overview.answers.js";
import type { OverviewRunStatus, OverviewVehicle } from "./checklist-overview.types.js";
import { collectionInstrument, isCollectionInspection } from "./collection-instruments.js";

// A folha impressa da vistoria de OS. O sistema antigo só tinha os impressos de entrada e de saída do pátio, que
// continuam no dossiê; esta segue a ordem deles. Tudo aqui é lista fechada: nem endereço de arquivo, nem chave interna.

/** O timbre dos impressos: razão social e CNPJ da organização; endereço e contato da unidade do pátio. */
export type RunLetterhead = {
  readonly yardId: string | null;
  readonly legalName: string;
  readonly document: string;
  readonly address: string;
  readonly phone: string;
  readonly email: string;
};

export type RunPrint = {
  readonly runId: string;
  readonly title: string;
  readonly checklistName: string;
  readonly typeLabel: string;
  readonly statusLabel: string;
  readonly workOrderCode: string | null;
  readonly yardName: string | null;
  readonly inspectorName: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly letterhead: RunLetterhead;
  readonly vehicle: OverviewVehicle;
  readonly instruments: { readonly odometerKm: number | null; readonly fuelLevel: string | null } | null;
  readonly items: readonly { readonly label: string; readonly answer: string | null }[];
  readonly damages: readonly { readonly label: string; readonly type: string; readonly description: string | null }[];
  readonly photos: readonly OverviewPhoto[];
  /** Fotos que o modelo pede e a vistoria não tem. */
  readonly missingPhotos: readonly string[];
  readonly observations: readonly { readonly label: string; readonly text: string }[];
  readonly acknowledgements: readonly {
    readonly name: string | null;
    readonly message: string;
    readonly observation: string | null;
    readonly at: string;
    readonly signatureAttachmentId: string | null;
  }[];
  readonly signatures: readonly {
    readonly label: string;
    readonly name: string | null;
    readonly status: "signed" | "refused" | "missing";
    readonly attachmentId: string | null;
  }[];
};

export const PRINT_STATUS_LABELS: Record<OverviewRunStatus, string> = {
  in_progress: "Em preenchimento",
  pending_acknowledgement: "Aguardando ciência",
  completed: "Concluída",
  completed_with_divergence: "Concluída com divergência",
};

/** Títulos no feitio dos impressos de entrada e de saída. */
export const PRINT_TITLES: Record<ChecklistType, string> = {
  towing_collection: "CHECKLIST DE COLETA DO VEÍCULO",
  towing_delivery: "CHECKLIST DE ENTREGA DO VEÍCULO",
  technical_evidence: "CHECKLIST DE VISTORIA DO VEÍCULO",
  custom: "CHECKLIST DE VISTORIA DO VEÍCULO",
};

const MARKER_LABELS: Readonly<Record<string, string>> = {
  damage: "Avaria",
  scratch: "Risco",
  dent: "Amassado",
  broken: "Quebrado",
  missing: "Faltante",
  attention: "Atenção",
  other: "Outro",
};

const VEHICLE_LABELS: Readonly<Record<string, string>> = { car: "Carro", motorcycle: "Moto", truck: "Caminhão", van: "Utilitário" };

type PrintBody = Pick<RunPrint, "items" | "damages" | "photos" | "missingPhotos" | "observations" | "acknowledgements" | "signatures">;

export function readRunPrintBody(
  components: readonly ChecklistTemplateComponent[],
  details: RepositoryRunDetails,
  names: ReadonlyMap<string, string>,
): PrintBody {
  const answers = new Map(details.answers.map((answer) => [answer.componentId, answer.value]));
  const labels = new Map(components.map((component) => [component.id, component.label]));
  const acknowledgements = details.acknowledgements.map((item) => ({
    name: names.get(item.acknowledgedBy) ?? null,
    message: item.message,
    observation: item.observation?.trim() || null,
    at: item.acknowledgedAt.toISOString(),
    signatureAttachmentId: storedImage(details, item.metadata.signatureAttachmentId),
  }));
  const drawings = new Set(acknowledgements.map((item) => item.signatureAttachmentId));
  const photos = readPhotos(components, details).filter((photo) => !drawings.has(photo.id));
  const withFile = new Set(details.attachments.map((attachment) => attachment.componentId));
  return {
    items: components
      .filter(({ type }) => type === "vehicle_selector" || type === "single_choice" || type === "multi_choice")
      .filter((component) => !isInstrument(component, details))
      .map((component) => ({ label: component.label, answer: choiceText(component, answers.get(component.id)) })),
    damages: details.markers.map((marker) => ({
      label: labels.get(marker.componentId) ?? "Avarias",
      type: MARKER_LABELS[marker.markerType] ?? "Avaria",
      description: marker.description?.trim() || null,
    })),
    photos,
    missingPhotos: components
      .filter(({ id, type }) => (type === "photo_upload" || type === "before_after") && !withFile.has(id))
      .map(({ label }) => label),
    observations: components
      .filter((component) => component.type === "observation" && !isInstrument(component, details))
      .flatMap((component) => {
        const value = answers.get(component.id);
        const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
        return text ? [{ label: component.label, text }] : [];
      }),
    acknowledgements,
    signatures: components.filter(({ type }) => type === "signature").map((component) => toSignature(component, details, answers.get(component.id))),
  };
}

/** Hodômetro e combustível da coleta já saem nos dados do veículo. */
const isInstrument = (component: ChecklistTemplateComponent, details: RepositoryRunDetails) =>
  isCollectionInspection(details.run) && collectionInstrument(component) !== undefined;

function toSignature(component: ChecklistTemplateComponent, details: RepositoryRunDetails, answer: unknown): RunPrint["signatures"][number] {
  const signed = parseChecklistSignatureAnswer(answer);
  if (signed) {
    return { label: component.label, name: signed.name, status: signed.status, attachmentId: storedImage(details, signed.attachmentId) };
  }
  // Modelo sem papel de assinante: vale a imagem do próprio campo.
  const file = details.attachments.find((attachment) => attachment.componentId === component.id);
  const attachmentId = storedImage(details, file?.id);
  return { label: component.label, name: null, status: attachmentId ? "signed" : "missing", attachmentId };
}

function storedImage({ attachments }: RepositoryRunDetails, id: unknown): string | null {
  const file = attachments.find((attachment) => attachment.id === id);
  return file && file.mimeType?.toLowerCase().startsWith("image/") && hasManagedAttachmentStorage(file) ? file.id : null;
}

function choiceText(component: ChecklistTemplateComponent, value: unknown): string | null {
  if (isEmptyAnswer(value)) return null;
  const known = optionLabels(component);
  const texts = (Array.isArray(value) ? value : [value]).map((item) => {
    if (typeof item === "boolean") return item ? "Sim" : "Não";
    if (typeof item !== "string" && typeof item !== "number") return "Respondido";
    return known.get(String(item)) ?? String(item);
  });
  return texts.join(", ");
}

function optionLabels({ type, config }: ChecklistTemplateComponent): ReadonlyMap<string, string> {
  const labels = new Map<string, string>(type === "vehicle_selector" ? Object.entries(VEHICLE_LABELS) : []);
  for (const option of Array.isArray(config.options) ? config.options : []) {
    if (!isRecord(option)) continue;
    const value = option.value ?? option.id ?? option.type;
    const label = option.label ?? option.name;
    if (typeof value === "string" && typeof label === "string") labels.set(value, label);
  }
  if (isRecord(config.labels)) {
    for (const [value, label] of Object.entries(config.labels)) if (typeof label === "string") labels.set(value, label);
  }
  return labels;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
