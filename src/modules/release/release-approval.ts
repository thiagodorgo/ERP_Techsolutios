import type { CustodyDocumentType } from "../attachments/attachment.types.js";
import { JUDICIAL_RELEASE_REQUIREMENT } from "../jurisdiction/jurisdiction.defaults.js";
import { ReleaseError, type ImpoundRelease, type ReleaseRequirementCheck } from "./release.types.js";
import { optionalString, parseAuthorityReference } from "./release.validators.js";

type RawRecord = Record<string, unknown>;

export const SAME_PERSON_REASON_MIN_LETTERS = 3;
export const SAME_PERSON_REASON_MAX = 500;

export type ReleaseApprovalRequest = {
  readonly reference: string;
  readonly documentId: string;
  readonly note?: string;
  readonly samePersonReason?: string;
};

export function approvalProcessNotFound(): ReleaseError {
  return new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

export function referenceRequired(): ReleaseError {
  return new ReleaseError(422, "RELEASE_INVALID", "authority_reference_required", "The number of the release document is required.");
}

export function documentRequired(): ReleaseError {
  return new ReleaseError(422, "RELEASE_INVALID", "release_document_required", "A stored release document of this custody process is required.");
}

export function secondPersonRequired(): ReleaseError {
  return new ReleaseError(
    409,
    "RELEASE_CONFLICT",
    "release_second_person_required",
    "Whoever checked the previous system charges needs another person to approve, or a written reason.",
  );
}

/** O documento que a exigência pede: mandado quando a lista desta liberação tem a autorização judicial; ofício nos demais. */
export function releaseDocumentTypeFor(checks: readonly Pick<ReleaseRequirementCheck, "code">[]): CustodyDocumentType {
  return checks.some((check) => check.code === JUDICIAL_RELEASE_REQUIREMENT.code) ? "mandado" : "oficio";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseApproval(body: RawRecord): ReleaseApprovalRequest {
  const reference = parseAuthorityReference(body.authority_reference ?? body.authorityReference);
  if (!reference || !/[\p{L}\p{N}]/u.test(reference)) throw referenceRequired(); // DOCUMENT_NUMBER_REQUIRED
  const documentId = body.document_id ?? body.documentId;
  if (typeof documentId !== "string" || !UUID.test(documentId.trim())) throw documentRequired();
  return {
    reference,
    documentId: documentId.trim(),
    note: optionalString(body.authority_note ?? body.authorityNote, 500),
    samePersonReason: parseSamePersonReason(body.same_person_reason ?? body.samePersonReason),
  };
}

// Motivo fora do tamanho conta como motivo não escrito: a recusa só aparece para quem precisa dele.
export function parseSamePersonReason(value: unknown): string | undefined {
  const reason = typeof value === "string" ? value.trim() : "";
  const letters = reason.match(/\p{L}/gu)?.length ?? 0;
  return letters >= SAME_PERSON_REASON_MIN_LETTERS && reason.length <= SAME_PERSON_REASON_MAX ? reason : undefined;
}

type ApprovalMark = Pick<ImpoundRelease, "authorityApprovedAt" | "authorityCredentialId" | "authorityDocumentId">;

/** Autorizada por dentro antes da regra do documento. É só marca: nada na conclusão da saída a consulta. */
export const approvedWithoutDocument = (release: ApprovalMark): boolean =>
  release.authorityApprovedAt !== undefined && release.authorityCredentialId === undefined && release.authorityDocumentId === undefined; // PORTAL_IS_NOT_MARKED
