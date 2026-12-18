// B-GRV-MIGRACAO-MIDIA — controller das 5 rotas do envio da virada. O ator e a organização vêm SÓ do contexto
// autenticado (nunca do corpo). Toda resposta passa por um único ponto (`respond`), que só emite a allowlist do DTO.

import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { LegacyMediaUploadService } from "./legacy-media-upload.service.js";
import {
  LegacyMediaUploadError,
  toPrivateUploadDto,
  type LegacyMediaUploadRow,
} from "./legacy-media-upload.types.js";
import {
  parseCompleteBody,
  parsePartNumber,
  parsePresignBody,
  parseReserveBody,
  parseUploadId,
} from "./legacy-media-upload.validators.js";

export type LegacyMediaUploadServiceResolver = () => Promise<LegacyMediaUploadService>;

type Extra = { readonly partNumber: number; readonly url: string; readonly expiresAt: string };

function respond(row: LegacyMediaUploadRow, extra?: Extra) {
  return { data: { ...toPrivateUploadDto(row), ...(extra ?? {}) } };
}

export class LegacyMediaUploadController {
  constructor(private readonly resolveService: LegacyMediaUploadServiceResolver = createDefaultLegacyMediaUploadService) {}

  async reserve(request: Request) {
    const input = parseReserveBody(request.body);
    const [service, actor] = await this.resolve(request);
    return respond(await service.reserve(actor, input));
  }

  async status(request: Request) {
    const uploadId = parseUploadId(readRouteParam(request.params.uploadId));
    const [service, actor] = await this.resolve(request);
    return respond(await service.status(actor, uploadId));
  }

  async presign(request: Request) {
    const uploadId = parseUploadId(readRouteParam(request.params.uploadId));
    const partNumber = parsePartNumber(readRouteParam(request.params.partNumber));
    const { checksumSha256 } = parsePresignBody(request.body);
    const [service, actor] = await this.resolve(request);
    const signed = await service.presign(actor, uploadId, partNumber, checksumSha256);
    return respond(signed.row, { partNumber, url: signed.url, expiresAt: signed.expiresAt.toISOString() });
  }

  async complete(request: Request) {
    const uploadId = parseUploadId(readRouteParam(request.params.uploadId));
    const parts = parseCompleteBody(request.body);
    const [service, actor] = await this.resolve(request);
    return respond(await service.complete(actor, uploadId, parts));
  }

  async abort(request: Request) {
    const uploadId = parseUploadId(readRouteParam(request.params.uploadId));
    const [service, actor] = await this.resolve(request);
    return respond(await service.abort(actor, uploadId));
  }

  private resolve(request: Request) {
    return Promise.all([this.resolveService(), Promise.resolve(requireTenantContext(request))]);
  }
}

// Ligação de produção: o bucket privado do envio, a regra de ciclo de vida (AbortIncompleteMultipartUpload, sem
// Expiration) e o papel da AWS são pré-requisito de infraestrutura (dono infra/cloud, fora deste bloco). Até essa
// ligação existir, as rotas falham fechado com 503 `upload_storage_unconfigured`, antes de qualquer escrita.
async function createDefaultLegacyMediaUploadService(): Promise<LegacyMediaUploadService> {
  throw new LegacyMediaUploadError(503, "upload_storage_unconfigured");
}
