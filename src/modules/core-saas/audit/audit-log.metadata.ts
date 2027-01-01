// Montagem pura dos metadados da trilha: sem banco, sem fila e sem variáveis de ambiente. Quem só precisa
// gravar a linha na própria transação importa daqui e não arrasta a publicação de eventos.
import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import type {
  AuditActorType,
  AuditOutcome,
  AuditSeverity,
  EnterpriseAuditLogInput,
  EnterpriseAuditMetadata,
} from "./audit-log.types.js";

const sensitiveKeyPattern =
  /(authorization|access_?token|refresh_?token|password|passwd|pwd|secret|api_?key|token_hash|password_hash|refresh_token_hash)/i;

export function buildAuditMetadata(
  input: EnterpriseAuditLogInput,
  correlationId = normalizeOptionalString(input.correlationId) ?? randomUUID(),
  outcome: AuditOutcome = input.outcome ?? "success",
  severity: AuditSeverity = input.severity ?? severityForOutcome(outcome),
): Prisma.InputJsonObject {
  return compactJsonObject({
    actorType: input.actorType ?? actorTypeFor(input.actorId),
    actorEmail: normalizeOptionalString(input.actorEmail),
    outcome,
    severity,
    correlationId,
    requestId: normalizeOptionalString(input.requestId),
    ipAddress: normalizeOptionalString(input.ipAddress),
    userAgent: normalizeOptionalString(input.userAgent),
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? undefined,
    ...sanitizeMetadata(input.metadata),
  });
}

export function sanitizeAuditMetadata(
  metadata: EnterpriseAuditMetadata | undefined,
): Prisma.InputJsonObject {
  return compactJsonObject(sanitizeMetadata(metadata));
}

function sanitizeMetadata(metadata: EnterpriseAuditMetadata | undefined): Record<string, unknown> {
  if (!metadata) {
    return {};
  }

  return sanitizeRecord(metadata);
}

function sanitizeRecord(metadata: EnterpriseAuditMetadata): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata)) {
    if (sensitiveKeyPattern.test(key)) {
      sanitized[key] = "[REDACTED]";
      continue;
    }

    sanitized[key] = sanitizeValue(value);
  }

  return sanitized;
}

function sanitizeValue(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map(sanitizeValue).filter((item) => item !== undefined);
  }

  if (isRecord(value)) {
    return sanitizeRecord(value);
  }

  return value;
}

function compactJsonObject(input: Record<string, unknown>): Prisma.InputJsonObject {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as Prisma.InputJsonObject;
}

export function severityForOutcome(outcome: AuditOutcome): AuditSeverity {
  if (outcome === "denied") {
    return "warning";
  }

  if (outcome === "failure") {
    return "warning";
  }

  return "info";
}

function actorTypeFor(actorId: string | null | undefined): AuditActorType {
  return actorId ? "user" : "anonymous";
}

export function normalizeOptionalString(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();

  return normalized || undefined;
}

function isRecord(value: unknown): value is EnterpriseAuditMetadata {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
