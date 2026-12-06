import { ChecklistError, type ChecklistTemplateComponent, type JsonRecord } from "./checklist.types.js";

export const CHECKLIST_SIGNATURE_ROLES = ["tow_operator", "responsible", "agent", "driver", "inspector"] as const;
export type ChecklistSignatureRole = (typeof CHECKLIST_SIGNATURE_ROLES)[number];

type SignatureRecord = {
  readonly status: "signed" | "refused";
  readonly role: ChecklistSignatureRole;
  readonly name: string;
  readonly attachmentId?: string;
};

export function signatureRoleFor(component: ChecklistTemplateComponent): ChecklistSignatureRole | undefined {
  const value = component.config.signatureRole;
  return typeof value === "string" && (CHECKLIST_SIGNATURE_ROLES as readonly string[]).includes(value)
    ? (value as ChecklistSignatureRole)
    : undefined;
}

export function parseChecklistSignatureAnswer(value: unknown): SignatureRecord | undefined {
  let raw: unknown = value;
  if (typeof value === "string") {
    try {
      raw = JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const status = record.status;
  const role = record.role;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const attachmentId = typeof record.attachmentId === "string" ? record.attachmentId.trim() : undefined;
  if ((status !== "signed" && status !== "refused") || !name) return undefined;
  if (typeof role !== "string" || !(CHECKLIST_SIGNATURE_ROLES as readonly string[]).includes(role)) return undefined;
  if (status === "signed" && !attachmentId) return undefined;
  if (status === "refused" && attachmentId) return undefined;
  return { status, role: role as ChecklistSignatureRole, name, ...(attachmentId ? { attachmentId } : {}) };
}

export function assertChecklistSignatureAnswer(component: ChecklistTemplateComponent, value: unknown): void {
  const expectedRole = signatureRoleFor(component);
  if (!expectedRole) return;
  const signature = parseChecklistSignatureAnswer(value);
  if (!signature || signature.role !== expectedRole) {
    throw invalidSignature("signature_answer_invalid");
  }
}

export function assertChecklistSignatureUpload(
  component: ChecklistTemplateComponent,
  mimeType: string,
  metadata: JsonRecord,
): JsonRecord {
  const expectedRole = signatureRoleFor(component);
  if (!expectedRole) return metadata;
  if (!mimeType.toLowerCase().startsWith("image/")) {
    throw new ChecklistError(415, "CHECKLIST_SIGNATURE_INVALID", "signature_image_required", "Signature attachment must be an image.");
  }
  const role = metadata.signatureRole;
  const name = typeof metadata.signerName === "string" ? metadata.signerName.trim() : "";
  if (role !== expectedRole || !name || metadata.signatureStatus !== "signed") {
    throw invalidSignature("signature_metadata_invalid");
  }
  return { signatureStatus: "signed", signatureRole: expectedRole, signerName: name };
}

function invalidSignature(reason: string): ChecklistError {
  return new ChecklistError(400, "CHECKLIST_SIGNATURE_INVALID", reason, "Signature must include a valid name, role and status.");
}
