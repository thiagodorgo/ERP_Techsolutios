import type { Request } from "express";
import type { Readable } from "node:stream";

import { parseMultipartAttachmentRequest } from "../attachments/attachment.storage.js";
import { AttachmentError } from "../attachments/attachment.types.js";
import type { AuthorityCustodyDocumentService } from "./authority-custody-document.service.js";

export type AuthorityCustodyDocumentServiceResolver = () => Promise<AuthorityCustodyDocumentService>;

export type AuthorityCustodyDocumentControllerResult = {
  readonly status: number;
  readonly body?: unknown;
  readonly file?: {
    readonly body: Buffer | Readable;
    readonly fileName: string;
    readonly sizeBytes?: number;
  };
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_INVALID_BODY = { error: { code: "SESSION_INVALID", message: "Sua sessão expirou por segurança. Entre novamente." } };
const RATE_LIMITED_BODY = { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." } };
const NOT_FOUND_BODY = { error: { code: "NOT_FOUND", message: "Documento ou processo não encontrado." } };

function requestContext(request: Request): { authorization?: string; ip: string; userAgent?: string } {
  const authorization = request.headers.authorization;
  const userAgent = request.headers["user-agent"];
  return {
    authorization: typeof authorization === "string" ? authorization : undefined,
    ip: request.ip ?? request.socket.remoteAddress ?? "unknown",
    userAgent: typeof userAgent === "string" ? userAgent : undefined,
  };
}

function validUuid(value: unknown): string | undefined {
  return typeof value === "string" && UUID_RE.test(value) ? value : undefined;
}

export class AuthorityCustodyDocumentController {
  constructor(private readonly resolveService: AuthorityCustodyDocumentServiceResolver) {}

  async list(request: Request): Promise<AuthorityCustodyDocumentControllerResult> {
    const processId = validUuid(request.params.processId);
    if (!processId) return { status: 404, body: NOT_FOUND_BODY };
    const result = await (await this.resolveService()).list({ ...requestContext(request), processId });
    if (result.kind === "not_found") return { status: 404, body: NOT_FOUND_BODY };
    if (result.kind === "session_invalid") return { status: 401, body: SESSION_INVALID_BODY };
    if (result.kind === "rate_limited") return { status: 429, body: RATE_LIMITED_BODY };
    return {
      status: 200,
      body: {
        data: result.value.map((item) => ({
          id: item.id,
          name: typeof item.metadata.description === "string" ? item.metadata.description : item.fileName,
          documentType: item.metadata.documentType,
          fileName: item.fileName,
          contentType: item.contentType,
          sizeBytes: item.sizeBytes,
          status: item.status,
          uploadedAt: item.uploadedAt.toISOString(),
          downloadUrl: `/portal/v1/authority/custodies/${processId}/documents/${item.id}/download`,
        })),
      },
    };
  }

  async upload(request: Request): Promise<AuthorityCustodyDocumentControllerResult> {
    const processId = validUuid(request.params.processId);
    if (!processId) return { status: 404, body: NOT_FOUND_BODY };
    try {
      const result = await (await this.resolveService()).upload({
        ...requestContext(request),
        processId,
        loadUpload: () => parseMultipartAttachmentRequest(request),
      });
      if (result.kind === "not_found") return { status: 404, body: NOT_FOUND_BODY };
      if (result.kind === "session_invalid") return { status: 401, body: SESSION_INVALID_BODY };
      if (result.kind === "rate_limited") return { status: 429, body: RATE_LIMITED_BODY };
      return {
        status: 201,
        body: {
          data: {
            id: result.value.id,
            name: typeof result.value.metadata.description === "string" ? result.value.metadata.description : result.value.fileName,
            documentType: result.value.metadata.documentType,
            fileName: result.value.fileName,
            contentType: result.value.contentType,
            sizeBytes: result.value.sizeBytes,
            status: result.value.status,
            uploadedAt: result.value.uploadedAt.toISOString(),
            downloadUrl: `/portal/v1/authority/custodies/${processId}/documents/${result.value.id}/download`,
          },
        },
      };
    } catch (error) {
      if (error instanceof AttachmentError) {
        return { status: error.statusCode, body: { error: { code: error.code, message: "Documento inválido." } } };
      }
      throw error;
    }
  }

  async download(request: Request): Promise<AuthorityCustodyDocumentControllerResult> {
    const processId = validUuid(request.params.processId);
    const attachmentId = validUuid(request.params.attachmentId);
    if (!processId || !attachmentId) return { status: 404, body: NOT_FOUND_BODY };
    try {
      const result = await (await this.resolveService()).download({
        ...requestContext(request),
        processId,
        attachmentId,
      });
      if (result.kind === "not_found") return { status: 404, body: NOT_FOUND_BODY };
      if (result.kind === "session_invalid") return { status: 401, body: SESSION_INVALID_BODY };
      if (result.kind === "rate_limited") return { status: 429, body: RATE_LIMITED_BODY };
      return {
        status: 200,
        file: {
          body: result.value.body,
          fileName: result.value.fileName,
          sizeBytes: result.value.sizeBytes,
        },
      };
    } catch (error) {
      if (error instanceof AttachmentError) return { status: 404, body: NOT_FOUND_BODY };
      throw error;
    }
  }
}
