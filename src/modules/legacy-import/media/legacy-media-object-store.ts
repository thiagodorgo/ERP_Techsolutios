// B-LEG-M02-15b-fix (PR-1, R6 + ERRATAS E1/E2/E3/E6) — adaptador de armazenamento da peça M02.
// Criação ÚNICA e só-se-ausente, na chave de identidade da peça (`legacyAttachmentObjectKey`): nunca PUT cego,
// nunca sobrescreve, nunca apaga. Existente = verificado pelos BYTES (SHA-256, tamanho) antes de contar como sucesso;
// divergente → `historical_attachment_object_conflict` (falha fechada, sem marcar `stored`).
//   - local: temporário exclusivo no mesmo diretório, `fsync`, publicação por `fs.link(tmp, final)` (falha atômica com
//     EEXIST), remoção SÓ do temporário. O destino final nunca existe com bytes pela metade.
//   - S3: `ListObjectVersions` por chave exata ANTES do PUT (qualquer versão ou marca de exclusão da chave impede o PUT);
//     `PutObject` com `IfNoneMatch: "*"`; 412 → verifica o existente; 409 → repete o MESMO PUT condicional (limite
//     explícito) e, esgotado, verifica; erro de rede → consulta a chave. Listagem negada/inconclusiva falha fechado.
// Bucket, prefixo e pasta-base são do construtor: nenhum acesso a `env.ts`. Ligação de produção = bloco que ligar o importador.

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";

import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

import { assertUploadVerification, type UploadVerification } from "../../evidence/upload-gate.js";
import { HISTORICAL_ATTACHMENT_OBJECT_CONFLICT, LegacyMediaIngestError } from "./ingest-error.js";
import type { StoredLegacyMedia } from "./ingest.js";
import { isLegacyAttachmentObjectKey, legacyAttachmentObjectKeyTenant } from "./legacy-media-object-key.js";

export { HISTORICAL_ATTACHMENT_OBJECT_CONFLICT };
export const LEGACY_S3_CONDITIONAL_RETRY_LIMIT = 3;

export type LegacyPieceObjectInput = {
  readonly tenantId: string;
  readonly objectKey: string;
  readonly buffer: Buffer;
  readonly checksumSha256: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly verification: UploadVerification;
};

export type LegacyPieceObjectExpectation = {
  readonly tenantId: string;
  readonly objectKey: string;
  readonly checksumSha256: string;
  readonly sizeBytes: number | null;
};

/** Resultado da consulta a uma chave: `valid` (bytes conferem), `absent` (nada), `conflict` (existe e diverge). */
export type LegacyPieceObjectInspection = "valid" | "absent" | "conflict";

export interface LegacyPieceObjectStore {
  /** Criação única. Devolve SEMPRE a mesma `objectKey` recebida. */
  storeVerified(input: LegacyPieceObjectInput): Promise<StoredLegacyMedia>;
  /** Consulta a chave de identidade sem escrever. Inconclusivo lança (nunca vira `absent`). */
  inspectObject(input: LegacyPieceObjectExpectation): Promise<LegacyPieceObjectInspection>;
  /** Bytes do objeto da chave de identidade (reconciliação); `null` = sem objeto corrente. */
  readObject(input: { readonly tenantId: string; readonly objectKey: string }): Promise<Buffer | null>;
}

function conflict(): LegacyMediaIngestError {
  return new LegacyMediaIngestError(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT);
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function assertKeyBelongsToTenant(tenantId: string, objectKey: string): void {
  if (!isLegacyAttachmentObjectKey(objectKey) || legacyAttachmentObjectKeyTenant(objectKey) !== tenantId.toLowerCase()) {
    throw new LegacyMediaIngestError("object_key_invalid");
  }
}

// ───────────────────────────────────────── local ─────────────────────────────────────────

export class LocalLegacyPieceObjectStore implements LegacyPieceObjectStore {
  private readonly base: string;

  constructor(baseDirectory: string) {
    this.base = path.resolve(baseDirectory);
  }

  private resolve(objectKey: string): string {
    const parts = objectKey.split("/");
    const resolved = path.resolve(this.base, ...parts);
    if (!resolved.startsWith(`${this.base}${path.sep}`)) throw new LegacyMediaIngestError("object_key_invalid");
    return resolved;
  }

  async storeVerified(input: LegacyPieceObjectInput): Promise<StoredLegacyMedia> {
    assertKeyBelongsToTenant(input.tenantId, input.objectKey);
    // Runtime: sem marca válida PARA ESTES BYTES não há escrita.
    assertUploadVerification(input.verification, input.buffer);
    if (sha256(input.buffer) !== input.checksumSha256 || input.buffer.length !== input.sizeBytes) throw conflict();
    const finalPath = this.resolve(input.objectKey);
    await mkdir(path.dirname(finalPath), { recursive: true });
    const tmpPath = path.join(path.dirname(finalPath), `.tmp-${randomUUID()}`);
    const handle = await open(tmpPath, "wx");
    try {
      await handle.writeFile(input.buffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(tmpPath, finalPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if ((await this.inspectFile(finalPath, input.checksumSha256, input.sizeBytes)) !== "valid") throw conflict();
    } finally {
      await unlink(tmpPath).catch(() => undefined);
    }
    return { storageProvider: "local", storageKey: input.objectKey };
  }

  async inspectObject(input: LegacyPieceObjectExpectation): Promise<LegacyPieceObjectInspection> {
    assertKeyBelongsToTenant(input.tenantId, input.objectKey);
    return this.inspectFile(this.resolve(input.objectKey), input.checksumSha256, input.sizeBytes);
  }

  async readObject(input: { readonly tenantId: string; readonly objectKey: string }): Promise<Buffer | null> {
    assertKeyBelongsToTenant(input.tenantId, input.objectKey);
    return readFile(this.resolve(input.objectKey)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  }

  private async inspectFile(filePath: string, checksumSha256: string, sizeBytes: number | null): Promise<LegacyPieceObjectInspection> {
    const info = await stat(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info === null) return "absent";
    if (!info.isFile()) return "conflict";
    if (sizeBytes !== null && info.size !== sizeBytes) return "conflict";
    const bytes = await readFile(filePath);
    return sha256(bytes) === checksumSha256 ? "valid" : "conflict";
  }

  /** Só para testes e reconciliação: lê o objeto final (nunca expõe caminho). */
  openForTests(objectKey: string) {
    return createReadStream(this.resolve(objectKey));
  }
}

// ────────────────────────────────────────── S3 ───────────────────────────────────────────

export type LegacyS3ClientLike = { send(command: unknown): Promise<unknown> };

type S3Error = { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };

function s3Status(error: unknown): number | undefined {
  return (error as S3Error | null)?.$metadata?.httpStatusCode;
}

function s3Name(error: unknown): string {
  const value = error as S3Error | null;
  return value?.name ?? value?.Code ?? "";
}

export type S3LegacyPieceObjectStoreConfig = {
  readonly bucket: string;
  readonly prefix: string;
  readonly client: LegacyS3ClientLike;
};

export class S3LegacyPieceObjectStore implements LegacyPieceObjectStore {
  private readonly prefix: string;

  constructor(private readonly config: S3LegacyPieceObjectStoreConfig) {
    this.prefix = config.prefix.split("/").map((part) => part.trim()).filter(Boolean).join("/");
  }

  private physicalKey(objectKey: string): string {
    return this.prefix === "" ? objectKey : `${this.prefix}/${objectKey}`;
  }

  /** Versões e marcas de exclusão da chave EXATA. Falha ou resposta inconclusiva lança (fail-closed). */
  private async existingVersions(physicalKey: string): Promise<number> {
    let total = 0;
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const result = (await this.config.client.send(
        new ListObjectVersionsCommand({
          Bucket: this.config.bucket,
          Prefix: physicalKey,
          KeyMarker: keyMarker,
          VersionIdMarker: versionIdMarker,
        }),
      )) as {
        Versions?: { Key?: string }[];
        DeleteMarkers?: { Key?: string }[];
        IsTruncated?: boolean;
        NextKeyMarker?: string;
        NextVersionIdMarker?: string;
      } | null | undefined;
      if (!result || typeof result !== "object") throw new LegacyMediaIngestError("object_listing_inconclusive");

      const { Versions: versions, DeleteMarkers: deleteMarkers } = result;
      // A ausência só pode ser concluída a partir de uma página que informa o estado da listagem.
      if (
        typeof result.IsTruncated !== "boolean" ||
        (versions === undefined && deleteMarkers === undefined) ||
        (versions !== undefined && !Array.isArray(versions)) ||
        (deleteMarkers !== undefined && !Array.isArray(deleteMarkers))
      ) {
        throw new LegacyMediaIngestError("object_listing_inconclusive");
      }

      for (const entry of [...(versions ?? []), ...(deleteMarkers ?? [])]) {
        if (typeof entry?.Key !== "string" || entry.Key.length === 0) {
          throw new LegacyMediaIngestError("object_listing_inconclusive");
        }
        if (entry.Key === physicalKey) total += 1;
      }
      if (!result.IsTruncated) return total;

      const { NextKeyMarker: nextKey, NextVersionIdMarker: nextVersionId } = result;
      if (
        typeof nextKey !== "string" || nextKey.length === 0 ||
        typeof nextVersionId !== "string" || nextVersionId.length === 0 ||
        (nextKey === keyMarker && nextVersionId === versionIdMarker)
      ) {
        throw new LegacyMediaIngestError("object_listing_inconclusive");
      }
      keyMarker = nextKey;
      versionIdMarker = nextVersionId;
    }
    throw new LegacyMediaIngestError("object_listing_inconclusive");
  }

  private async readBytes(physicalKey: string): Promise<Buffer | null> {
    try {
      const result = (await this.config.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: physicalKey }),
      )) as { Body?: unknown } | null | undefined;
      if (!result?.Body) return null;
      const body = result.Body;
      if (Buffer.isBuffer(body)) return body;
      if (body instanceof Uint8Array) return Buffer.from(body);
      if (typeof body === "string") return Buffer.from(body);
      const transform = (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray;
      if (typeof transform === "function") return Buffer.from(await transform.call(body));
      throw new LegacyMediaIngestError("object_body_unsupported");
    } catch (error) {
      if (s3Name(error) === "NoSuchKey" || s3Status(error) === 404) return null;
      throw error;
    }
  }

  async readObject(input: { readonly tenantId: string; readonly objectKey: string }): Promise<Buffer | null> {
    assertKeyBelongsToTenant(input.tenantId, input.objectKey);
    return this.readBytes(this.physicalKey(input.objectKey));
  }

  async inspectObject(input: LegacyPieceObjectExpectation): Promise<LegacyPieceObjectInspection> {
    assertKeyBelongsToTenant(input.tenantId, input.objectKey);
    const physical = this.physicalKey(input.objectKey);
    const bytes = await this.readBytes(physical);
    if (bytes === null) {
      // Sem versão corrente: versão antiga ou marca de exclusão da chave não é "ausente" (não se cria 2ª versão).
      return (await this.existingVersions(physical)) > 0 ? "conflict" : "absent";
    }
    if (input.sizeBytes !== null && bytes.length !== input.sizeBytes) return "conflict";
    return sha256(bytes) === input.checksumSha256 ? "valid" : "conflict";
  }

  async storeVerified(input: LegacyPieceObjectInput): Promise<StoredLegacyMedia> {
    assertKeyBelongsToTenant(input.tenantId, input.objectKey);
    const facts = assertUploadVerification(input.verification, input.buffer);
    if (sha256(input.buffer) !== input.checksumSha256 || input.buffer.length !== input.sizeBytes) throw conflict();
    const physical = this.physicalKey(input.objectKey);

    // 1) Qualquer versão ou marca de exclusão da chave impede o PUT: a decisão vira prova do existente.
    if ((await this.existingVersions(physical)) > 0) {
      await this.requireValidExisting(input, physical);
      return { storageProvider: "s3", storageKey: input.objectKey };
    }

    // 2) PUT condicional. 409 repete o MESMO pedido (limite explícito); 412 verifica o existente.
    for (let attempt = 1; attempt <= LEGACY_S3_CONDITIONAL_RETRY_LIMIT; attempt += 1) {
      try {
        await this.config.client.send(
          new PutObjectCommand({
            Bucket: this.config.bucket,
            Key: physical,
            Body: input.buffer,
            ContentType: facts.mimeType,
            ContentLength: input.sizeBytes,
            IfNoneMatch: "*",
            ChecksumSHA256: Buffer.from(input.checksumSha256, "hex").toString("base64"),
          }),
        );
        return { storageProvider: "s3", storageKey: input.objectKey };
      } catch (error) {
        const status = s3Status(error);
        if (status === 412 || s3Name(error) === "PreconditionFailed") break;
        if (status === 409 || s3Name(error) === "ConditionalRequestConflict") continue;
        // Erro de rede/timeout depois do envio: a chave decide (existente válido = sucesso; senão fica pendente).
        const inspected = await this.inspectObject({
          tenantId: input.tenantId,
          objectKey: input.objectKey,
          checksumSha256: input.checksumSha256,
          sizeBytes: input.sizeBytes,
        }).catch(() => "absent" as const);
        if (inspected === "valid") return { storageProvider: "s3", storageKey: input.objectKey };
        throw error;
      }
    }
    await this.requireValidExisting(input, physical);
    return { storageProvider: "s3", storageKey: input.objectKey };
  }

  private async requireValidExisting(input: LegacyPieceObjectInput, physicalKey: string): Promise<void> {
    const bytes = await this.readBytes(physicalKey);
    if (bytes === null || bytes.length !== input.sizeBytes || sha256(bytes) !== input.checksumSha256) throw conflict();
  }
}
