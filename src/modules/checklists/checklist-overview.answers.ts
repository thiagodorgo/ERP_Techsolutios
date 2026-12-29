import { hasManagedAttachmentStorage } from "./checklist.dto.js";
import type { RepositoryRunDetails } from "./checklist.repository.js";
import { parseChecklistSignatureAnswer, signatureRoleFor } from "./checklist.signature.js";
import type { ChecklistAttachment, ChecklistTemplateComponent } from "./checklist.types.js";

// Painel de vistorias — quanto foi respondido, fotos e assinatura de UMA vistoria. A lista faz a mesma conta de respondidos
// em SQL (`readPage`), e o teste -db confere que as duas dão o mesmo número.

/** `comparison` só mostra; não se responde. */
export function isAnswerable(component: Pick<ChecklistTemplateComponent, "type">): boolean {
  return component.type !== "comparison";
}

/** Falso e zero são respostas; vazio não é. */
export function isEmptyAnswer(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value !== "object") return false;
  return Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
}

export function countAnswers(components: readonly ChecklistTemplateComponent[], details: RepositoryRunDetails): { answered: number; total: number } {
  const touched = new Set([
    ...details.answers.filter((answer) => !isEmptyAnswer(answer.value)).map((answer) => answer.componentId),
    ...details.attachments.map((attachment) => attachment.componentId),
    ...details.markers.map((marker) => marker.componentId),
  ]);
  const answerable = components.filter(isAnswerable);
  const answered = answerable.filter(
    (component) => touched.has(component.id) || (component.type === "acknowledgement" && details.acknowledgements.length > 0),
  );
  return { answered: answered.length, total: answerable.length };
}

export type OverviewSignature = { readonly signature: "done" | "missing" | "not_required"; readonly signatureRefused: boolean };

export function readSignature(components: readonly ChecklistTemplateComponent[], details: RepositoryRunDetails): OverviewSignature {
  const states = components
    .filter((component) => component.type === "signature")
    .map((component) => ({ required: component.required, state: signatureState(component, details) }));
  const signature = states.some(({ required, state }) => required && state !== "signed")
    ? "missing"
    : states.some(({ state }) => state === "signed")
      ? "done"
      : "not_required";
  return { signature, signatureRefused: states.some(({ state }) => state === "refused") };
}

function signatureState(component: ChecklistTemplateComponent, details: RepositoryRunDetails): "signed" | "refused" | "none" {
  const answer = details.answers.find((item) => item.componentId === component.id);
  const parsed = parseChecklistSignatureAnswer(answer?.value);
  if (parsed) return parsed.status;
  // Com papel de assinante definido, só a assinatura completa vale; sem ele, vale a imagem ou a resposta gravada.
  if (signatureRoleFor(component)) return "none";
  const filled = !isEmptyAnswer(answer?.value) || details.attachments.some((item) => item.componentId === component.id);
  return filled ? "signed" : "none";
}

export type OverviewPhoto = {
  readonly id: string;
  readonly label: string;
  readonly stage: "before" | "after" | null;
  readonly status: "available" | "missing";
  readonly takenAt: string;
};

/** Lista fechada: nem endereço, nem caminho, nem nome de arquivo. A imagem da assinatura não é foto da vistoria. */
export function readPhotos(components: readonly ChecklistTemplateComponent[], details: RepositoryRunDetails): readonly OverviewPhoto[] {
  const byId = new Map(components.map((component) => [component.id, component]));
  return details.attachments
    .filter((attachment) => isPhoto(attachment, byId.get(attachment.componentId)))
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
    .map((attachment) => {
      const stage = attachment.metadata.stage;
      return {
        id: attachment.id,
        label: byId.get(attachment.componentId)?.label ?? "Foto",
        stage: stage === "before" || stage === "after" ? stage : null,
        status: hasManagedAttachmentStorage(attachment) ? "available" : "missing",
        takenAt: attachment.createdAt.toISOString(),
      };
    });
}

function isPhoto(attachment: ChecklistAttachment, component: ChecklistTemplateComponent | undefined): boolean {
  if (component?.type === "signature") return false;
  return attachment.mimeType === undefined || attachment.mimeType.toLowerCase().startsWith("image/");
}
