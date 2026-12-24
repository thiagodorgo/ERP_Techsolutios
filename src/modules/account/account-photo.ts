// B-CONFIGURACOES-USUARIO (F2) — a foto de perfil da própria pessoa. O navegador recorta e regrava; o servidor NÃO confia
// nisso: confere tamanho, tipo pelo conteúdo, dados embutidos e medidas antes do antivírus e de guardar.

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { AttachmentDownload } from "../attachments/attachment.storage.js";
import { sniffMimeType } from "../evidence/content-sniff.js";
import { AccountError } from "./account-preferences.js";
import type { AccountActor, OwnScope } from "./account.service.js";

export const PROFILE_PHOTO_MAX_BYTES = 1024 * 1024;
export const PROFILE_PHOTO_SIDE = 512;
export const PROFILE_PHOTO_MAX_COLOR_PROFILE_BYTES = 4096;

export type UploadedPhoto = { readonly buffer: Buffer; readonly mimeType: string };

/** Os métodos estreitos do serviço de anexos: só alcançam a foto de perfil da pessoa e da organização dadas. */
export interface OwnPhotoStorage {
  saveOwnProfilePhoto(scope: OwnScope, file: UploadedPhoto): Promise<void>;
  getOwnProfilePhotoDownload(scope: OwnScope): Promise<AttachmentDownload>;
  removeOwnProfilePhotos(scope: OwnScope): Promise<number>;
}

export interface PhotoAudit {
  record(scope: OwnScope, action: "account.photo_changed" | "account.photo_removed"): Promise<void>;
}

function photoTooLarge(): AccountError {
  return new AccountError(413, "PAYLOAD_TOO_LARGE", "file_too_large", "A foto é grande demais. Escolha outra.");
}

function photoTypeNotAllowed(): AccountError {
  return new AccountError(415, "UNSUPPORTED_MEDIA_TYPE", "unsupported_media_type", "A foto precisa ser JPG ou PNG.");
}

function photoMetadataPresent(): AccountError {
  return new AccountError(
    422,
    "UNPROCESSABLE_ENTITY",
    "photo_metadata_present",
    "Esta foto guarda outras informações além da imagem, como o lugar onde foi tirada. Recorte a foto e envie de novo.",
  );
}

function photoDimensionsInvalid(): AccountError {
  return new AccountError(422, "UNPROCESSABLE_ENTITY", "photo_dimensions_invalid", "Recorte a foto em quadrado e envie de novo.");
}

type ImageFacts = { readonly clean: boolean; readonly width: number; readonly height: number };
const NOT_CLEAN: ImageFacts = { clean: false, width: 0, height: 0 };

/**
 * `true` quando o arquivo traz qualquer bloco fora da lista curta do que uma imagem precisa para aparecer (dados da
 * câmera, localização, texto, miniatura, bytes depois do fim) ou quando a estrutura não pôde ser conferida até o fim.
 */
export function hasEmbeddedMetadata(buffer: Buffer): boolean {
  return !readImageFacts(buffer).clean;
}

function readImageFacts(buffer: Buffer): ImageFacts {
  const type = sniffMimeType(buffer);
  if (type === "image/jpeg") return readJpegFacts(buffer);
  if (type === "image/png") return readPngFacts(buffer);
  return NOT_CLEAN;
}

// JPEG (ITU T.81 §B): SOI, segmentos `FF <marcador> <tamanho>`, dados comprimidos depois de cada SOS, EOI. Percorre até o
// EOI, porque um bloco de dados também cabe entre varreduras ou depois do fim.
function readJpegFacts(buffer: Buffer): ImageFacts {
  let offset = 2;
  let width = 0;
  let height = 0;
  let scans = 0;
  let colorProfiles = 0;

  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) return NOT_CLEAN;
    const marker = buffer[offset + 1];
    if (marker === 0xd9) {
      return offset + 2 === buffer.length && scans > 0 ? { clean: true, width, height } : NOT_CLEAN;
    }
    if (offset + 4 > buffer.length) return NOT_CLEAN;
    const length = buffer.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > buffer.length) return NOT_CLEAN;
    const payload = buffer.subarray(offset + 4, end);

    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (payload.length < 6 || width !== 0) return NOT_CLEAN;
      height = payload.readUInt16BE(1);
      width = payload.readUInt16BE(3);
    } else if (marker === 0xe0) {
      // JFIF sem miniatura: 14 bytes de conteúdo, os dois últimos zero.
      if (payload.length !== 14 || payload.toString("latin1", 0, 5) !== "JFIF\0" || payload[12] !== 0 || payload[13] !== 0) return NOT_CLEAN;
    } else if (marker === 0xe2) {
      // Perfil de cor: o recorte feito no Chrome e no Edge sempre leva um, pequeno e num bloco só.
      colorProfiles += 1;
      if (colorProfiles > 1 || !isSmallColorProfile(payload)) return NOT_CLEAN;
    } else if (marker !== 0xdb && marker !== 0xc4 && marker !== 0xdd && marker !== 0xda) {
      return NOT_CLEAN;
    }

    offset = end;
    if (marker === 0xda) {
      scans += 1;
      offset = endOfScan(buffer, offset);
    }
  }
  return NOT_CLEAN;
}

// Nos dados comprimidos, `FF 00` é um byte FF e `FF D0`–`FF D7` são reinícios; qualquer outro `FF xx` encerra a varredura.
function endOfScan(buffer: Buffer, start: number): number {
  let offset = start;
  while (offset + 1 < buffer.length) {
    if (buffer[offset] === 0xff) {
      const next = buffer[offset + 1];
      if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) return offset;
      offset += 2;
    } else {
      offset += 1;
    }
  }
  return buffer.length;
}

// "ICC_PROFILE\0", bloco 1 de 1, e o perfil com o tamanho declarado e a assinatura `acsp` (ICC.1 §7.2).
function isSmallColorProfile(payload: Buffer): boolean {
  const profile = payload.subarray(14);
  return payload.length <= PROFILE_PHOTO_MAX_COLOR_PROFILE_BYTES
    && payload.toString("latin1", 0, 12) === "ICC_PROFILE\0"
    && payload[12] === 1
    && payload[13] === 1
    && profile.length >= 128
    && profile.readUInt32BE(0) === profile.length
    && profile.toString("latin1", 36, 40) === "acsp";
}

const PNG_CHUNKS: ReadonlySet<string> = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "sRGB", "gAMA", "cHRM", "sBIT", "pHYs", "bKGD"]);

function readPngFacts(buffer: Buffer): ImageFacts {
  let offset = 8;
  let width = 0;
  let height = 0;
  let hasPixels = false;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const name = buffer.toString("latin1", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > buffer.length || !PNG_CHUNKS.has(name)) return NOT_CLEAN;
    if ((offset === 8) !== (name === "IHDR")) return NOT_CLEAN;
    // Os blocos de cor e de paleta têm tamanho máximo conhecido: acima dele, é outra coisa no lugar.
    if (name !== "IDAT" && length > 768) return NOT_CLEAN;
    if (name === "IHDR") {
      if (length !== 13) return NOT_CLEAN;
      width = buffer.readUInt32BE(offset + 8);
      height = buffer.readUInt32BE(offset + 12);
    }
    if (name === "IDAT") hasPixels = true;
    if (name === "IEND") return length === 0 && end === buffer.length && hasPixels ? { clean: true, width, height } : NOT_CLEAN;
    offset = end;
  }
  return NOT_CLEAN;
}

/** Recusa antes de gastar antivírus e armazenamento. O tipo sai do conteúdo; o nome do arquivo não é olhado. */
export function assertProfilePhotoAcceptable(photo: UploadedPhoto): void {
  const { buffer } = photo;
  if (buffer.length > PROFILE_PHOTO_MAX_BYTES) throw photoTooLarge();
  const type = sniffMimeType(buffer);
  if ((type !== "image/jpeg" && type !== "image/png") || type !== photo.mimeType.toLowerCase()) throw photoTypeNotAllowed();
  if (hasEmbeddedMetadata(buffer)) throw photoMetadataPresent();
  const { width, height } = readImageFacts(buffer);
  if (width !== PROFILE_PHOTO_SIDE || height !== PROFILE_PHOTO_SIDE) throw photoDimensionsInvalid();
}

export class AccountPhotoService {
  constructor(
    private readonly storage: OwnPhotoStorage,
    private readonly audit: PhotoAudit,
  ) {}

  read(actor: AccountActor): Promise<AttachmentDownload> {
    return this.storage.getOwnProfilePhotoDownload(scopeOf(actor));
  }

  async replace(actor: AccountActor, photo: UploadedPhoto): Promise<void> {
    assertProfilePhotoAcceptable(photo);
    await this.storage.saveOwnProfilePhoto(scopeOf(actor), photo);
    await this.audit.record(scopeOf(actor), "account.photo_changed");
  }

  async remove(actor: AccountActor): Promise<void> {
    const removed = await this.storage.removeOwnProfilePhotos(scopeOf(actor));
    if (removed > 0) await this.audit.record(scopeOf(actor), "account.photo_removed");
  }
}

function scopeOf(actor: AccountActor): OwnScope {
  return { tenantId: actor.tenantId, userId: actor.userId };
}

/** A trilha diz "trocou" ou "removeu". Nunca a imagem, o nome do arquivo nem onde ele fica. */
export class PrismaPhotoAudit implements PhotoAudit {
  constructor(private readonly prismaClient: PrismaClient) {}

  async record(scope: OwnScope, action: "account.photo_changed" | "account.photo_removed"): Promise<void> {
    await withTenantRls(this.prismaClient, scope.tenantId, async (tx) => {
      await tx.auditLog.create({
        data: { tenant_id: scope.tenantId, actor_user_id: scope.userId, action, entity: "user", entity_id: scope.userId, metadata: {} },
      });
    });
  }
}

let defaultService: AccountPhotoService | undefined;

export async function getAccountPhotoService(): Promise<AccountPhotoService> {
  if (!defaultService) {
    const [{ prisma }, { createDefaultAttachmentService }] = await Promise.all([
      import("../../database/prisma.js"),
      import("../attachments/attachment.service.js"),
    ]);
    defaultService = new AccountPhotoService(await createDefaultAttachmentService(), new PrismaPhotoAudit(prisma));
  }
  return defaultService;
}
