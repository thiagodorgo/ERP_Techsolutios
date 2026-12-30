import type { Request } from "express";
import type { Readable } from "node:stream";

import { isMultipartAttachmentRequest, parseMultipartAttachmentRequest } from "../attachments/attachment.storage.js";
import { AttachmentError } from "../attachments/attachment.types.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { ImpoundError } from "../impound/impound.types.js";
import type { AuthorityRepairPhotoResult, AuthorityRepairPhotoService } from "./authority-repair-photo.service.js";
import { AuthorityPortalBadRequestError } from "./authority-portal.validators.js";
import { parseProcessIdParam } from "./authority-release-approval.validators.js";

export type AuthorityRepairPhotoServiceResolver = () => Promise<AuthorityRepairPhotoService>;
export type AuthorityRepairPhotoControllerResult = {
  readonly status: number;
  readonly body?: unknown;
  readonly file?: { readonly body: Buffer | Readable; readonly fileName: string; readonly mimeType: string; readonly sizeBytes?: number };
};

const SESSION_INVALID = { error: { code: "SESSION_INVALID", message: "Sua sessão expirou por segurança. Entre novamente." } };
const RATE_LIMITED = { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." } };
const NOT_FOUND = { error: { code: "NOT_FOUND", message: "Reapresentação não encontrada para esta credencial." } };

export class AuthorityRepairPhotoController {
  constructor(private readonly resolveService: AuthorityRepairPhotoServiceResolver) {}

  async list(request: Request): Promise<AuthorityRepairPhotoControllerResult> {
    try {
      return this.map(await (await this.resolveService()).list(this.context(request)));
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) return this.badRequest();
      throw error;
    }
  }

  async upload(request: Request): Promise<AuthorityRepairPhotoControllerResult> {
    if (!isMultipartAttachmentRequest(request)) {
      return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Envie uma foto em formulário multipart." } } };
    }
    try {
      // A-01: o corpo é carregado pelo serviço SÓ depois da sessão, do limitador e da proveniência.
      return this.map(await (await this.resolveService()).upload({
        ...this.context(request),
        loadUpload: async () => {
          const parsed = await parseMultipartAttachmentRequest(request);
          return { position: parsed.position, clientActionId: parsed.clientActionId, file: parsed.file };
        },
      }));
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) return this.badRequest();
      if ((error instanceof ImpoundError || error instanceof AttachmentError) && error.statusCode >= 400 && error.statusCode < 500) {
        return { status: error.statusCode, body: { error: { code: error.code, message: error.message } } };
      }
      throw error;
    }
  }

  async download(request: Request): Promise<AuthorityRepairPhotoControllerResult> {
    try {
      return this.map(await (await this.resolveService()).download({
        ...this.context(request),
        opaqueRef: readRouteParam(request.params.opaqueRef),
      }));
    } catch (error) {
      if (error instanceof AuthorityPortalBadRequestError) return this.badRequest();
      throw error;
    }
  }

  private context(request: Request) {
    const authorization = request.headers.authorization;
    const userAgent = request.headers["user-agent"];
    return {
      authorization: typeof authorization === "string" ? authorization : undefined,
      processId: parseProcessIdParam(request.params.processId),
      presentationId: parseProcessIdParam(request.params.presentationId),
      ip: request.ip ?? request.socket.remoteAddress ?? "unknown",
      userAgent: typeof userAgent === "string" ? userAgent : undefined,
    };
  }

  private badRequest(): AuthorityRepairPhotoControllerResult {
    return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } } };
  }

  private map(result: AuthorityRepairPhotoResult): AuthorityRepairPhotoControllerResult {
    switch (result.kind) {
      case "ok": return { status: 200, body: { data: result.photos, invalidatedPhotos: result.invalidatedPhotos, uploadAvailability: result.uploadAvailability } };
      case "created": return { status: 201, body: { data: result.photo } };
      case "download": return { status: 200, file: result.file };
      case "session_invalid": return { status: 401, body: SESSION_INVALID };
      case "rate_limited": return { status: 429, body: RATE_LIMITED };
      case "not_found": return { status: 404, body: NOT_FOUND };
      case "conflict": return { status: 409, body: { error: { code: "PRESENTATION_CLOSED", message: "Esta reapresentação já foi encerrada." } } };
      case "forbidden": return { status: 403, body: { error: { code: "FORBIDDEN", reason: "photo_upload_not_allowed", message: "Acesso não permitido." } } };
    }
  }
}
