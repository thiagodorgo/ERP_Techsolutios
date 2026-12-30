import { z } from "zod";
import type { LegacyImportIssueListFilters, LegacyImportYardCompletionAnswers } from "./legacy-import-issues.repository.js";
import {
  LEGACY_IMPORT_ISSUE_CODES,
  LEGACY_IMPORT_ISSUE_STATES,
} from "./legacy-import-issues.types.js";

import { legacyUserPermissionReview } from "./legacy-user-reconciliation.js";

export function parseLegacyImportIssueFilters(query: Record<string, unknown>): LegacyImportIssueListFilters {
  return {
    batchId: optionalUuid(query.batch_id, "batch_id_invalid"),
    issueCode: optionalEnum(query.issue_code, LEGACY_IMPORT_ISSUE_CODES, "issue_code_invalid"),
    state: optionalEnum(query.state, LEGACY_IMPORT_ISSUE_STATES, "state_invalid"),
    origin: optionalEnum(query.origin, ["all", "patios", "usuarios", "others"] as const, "origin_invalid"),
    situation: optionalEnum(query.situation, ["open", "blocking", "review", "decided"] as const, "situation_invalid"),
  };
}

export function parseLegacyImportIssueResolution(body: unknown) {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const state = requireEnum(value.state, ["resolved", "accepted"] as const, "state_invalid");
  if (typeof value.resolution_note !== "string" || !value.resolution_note.trim() || value.resolution_note.length > 1000) {
    throw new LegacyImportIssueValidationError("resolution_note_required");
  }
  const resolution = { state, resolutionNote: value.resolution_note.trim() };
  if (value.permission_review === undefined) return resolution;
  const review = legacyUserPermissionReview.safeParse(value.permission_review);
  if (state !== "resolved" || !review.success) {
    throw new LegacyImportIssueValidationError("permission_review_invalid");
  }
  return { ...resolution, permissionReview: review.data };
}

export function parseLegacyImportYardCompletion(body: unknown): LegacyImportYardCompletionAnswers {
  if (!isObject(body) || !isObject(body.answers) ||
      Object.keys(body).some((key) => key !== "answers" && key !== "confirmSharedAccount")) {
    throw new LegacyImportIssueValidationError("yard_completion_answers_invalid");
  }
  const { answers, confirmSharedAccount } = body;
  if (confirmSharedAccount !== undefined && typeof confirmSharedAccount !== "boolean") {
    throw new LegacyImportIssueValidationError("shared_account_confirmation_invalid");
  }
  return { answers, confirmSharedAccount: confirmSharedAccount === true };
}

const userCompletion = z.object({
  kind: z.literal("user"),
  answers: z.object({
    name: z.string().trim().min(1).max(240).optional(),
    email: z.string().trim().email().max(254).optional(),
    legacyProfileKey: z.string().trim().min(1).max(80).optional(),
    yardLegacyIds: z.array(z.string().regex(/^[0-9]+$/)).min(1).optional(),
  }).strict(),
}).strict();

export function parseLegacyImportUserCompletion(body: unknown) {
  const parsed = userCompletion.safeParse(body);
  if (!parsed.success) throw new LegacyImportIssueValidationError("user_completion_answers_invalid");
  return parsed.data.answers;
}

export function isLegacyImportUserCompletion(body: unknown): boolean {
  return isObject(body) && body.kind === "user";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class LegacyImportIssueValidationError extends Error {
  readonly statusCode = 400;
  readonly code = "LEGACY_IMPORT_ISSUE_INVALID_REQUEST";
  constructor(readonly reason: string) {
    super("A solicitação da área de espera é inválida.");
    this.name = "LegacyImportIssueValidationError";
  }
}

function optionalUuid(value: unknown, reason: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !isUuid(value)) throw new LegacyImportIssueValidationError(reason);
  return value;
}

function optionalEnum<T extends string>(value: unknown, values: readonly T[], reason: string): T | undefined {
  return value === undefined ? undefined : requireEnum(value, values, reason);
}

function requireEnum<T extends string>(value: unknown, values: readonly T[], reason: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new LegacyImportIssueValidationError(reason);
  return value as T;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
