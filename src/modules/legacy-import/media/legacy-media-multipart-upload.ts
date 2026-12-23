// B-GRV-MIGRACAO-MIDIA (B-GRV-M14-01C, F4) — porta multipart do armazenamento privado da AWS para o envio da virada.
// O ÚNICO comando assinado é o UploadPart (link de uma parte, de um envio, de uma chave), pelo presigner oficial do
// AWS SDK v3 (import de raiz). CreateMultipartUpload, ListParts, CompleteMultipartUpload, AbortMultipartUpload e
// GetObject são chamadas do servidor. Validade do link de parte = 1 hora (D-DONO-1812-RESPOSTAS-MANHA, item 15).
// Retenção (§25 = B, decisoes-dono.md:726): esta porta NÃO tem operação de apagar objeto. O abort descarta só as
// partes de um envio não concluído; o objeto concluído nunca é tocado. Erro da AWS vira motivo controlado, sem
// mensagem do SDK, URL, chave ou id do multipart.

import { createHash } from "node:crypto";

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  ListPartsCommand,
  UploadPartCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { LegacyMediaUploadError, type CompleteLegacyMediaUploadPart, type LegacyMediaUploadPart } from "../legacy-media-upload.types.js";
import type { LegacyS3ClientLike } from "./legacy-media-object-store.js";

export type PresignUploadPart = (
  client: LegacyS3ClientLike,
  command: UploadPartCommand,
  options: { readonly expiresIn: number },
) => Promise<string>;

const officialPresigner: PresignUploadPart = (client, command, options) =>
  getSignedUrl(client as unknown as S3Client, command, { expiresIn: options.expiresIn });

export type LegacyMediaMultipartGatewayConfig = {
  readonly bucket: string;
  readonly prefix: string;
  readonly client: LegacyS3ClientLike;
  /** Injetável só para medir o comando assinado em teste; o padrão é o `getSignedUrl` oficial. */
  readonly presign?: PresignUploadPart;
  readonly now?: () => Date;
};

export type PresignPartInput = {
  readonly storageKey: string;
  readonly storageUploadId: string;
  readonly partNumber: number;
  readonly checksumSha256: string;
};

export type ObjectDigest = { readonly sizeBytes: number; readonly sha256: string };

export interface LegacyMediaMultipartGateway {
  create(input: { readonly storageKey: string; readonly contentType: string }): Promise<string>;
  presignPart(input: PresignPartInput): Promise<{ readonly url: string; readonly expiresAt: Date }>;
  listParts(input: { readonly storageKey: string; readonly storageUploadId: string }): Promise<readonly LegacyMediaUploadPart[]>;
  complete(input: {
    readonly storageKey: string;
    readonly storageUploadId: string;
    readonly parts: readonly CompleteLegacyMediaUploadPart[];
  }): Promise<void>;
  abort(input: { readonly storageKey: string; readonly storageUploadId: string }): Promise<void>;
  hashObjectStream(input: { readonly storageKey: string }): Promise<ObjectDigest | null>;
}

type S3Failure = { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };

function failureName(error: unknown): string {
  const value = error as S3Failure | null;
  return value?.name ?? value?.Code ?? "";
}

function failureStatus(error: unknown): number | undefined {
  return (error as S3Failure | null)?.$metadata?.httpStatusCode;
}

function storageUnavailable(): LegacyMediaUploadError {
  return new LegacyMediaUploadError(503, "storage_unavailable");
}

export class S3LegacyMediaMultipartGateway implements LegacyMediaMultipartGateway {
  private readonly prefix: string;
  private readonly presign: PresignUploadPart;
  private readonly now: () => Date;

  constructor(private readonly config: LegacyMediaMultipartGatewayConfig) {
    this.prefix = config.prefix.split("/").map((part) => part.trim()).filter(Boolean).join("/");
    this.presign = config.presign ?? officialPresigner;
    this.now = config.now ?? (() => new Date());
  }

  private key(storageKey: string): string {
    return this.prefix === "" ? storageKey : `${this.prefix}/${storageKey}`;
  }

  private async send<T>(command: unknown): Promise<T> {
    try {
      return (await this.config.client.send(command)) as T;
    } catch (error) {
      if (error instanceof LegacyMediaUploadError) throw error;
      throw storageUnavailable();
    }
  }

  async create(input: { readonly storageKey: string; readonly contentType: string }): Promise<string> {
    const result = await this.send<{ UploadId?: string } | null>(
      new CreateMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: this.key(input.storageKey),
        ContentType: input.contentType,
        ChecksumAlgorithm: "SHA256",
      }),
    );
    if (typeof result?.UploadId !== "string" || result.UploadId === "") throw storageUnavailable();
    return result.UploadId;
  }

  async presignPart(input: PresignPartInput): Promise<{ readonly url: string; readonly expiresAt: Date }> {
    const command = new UploadPartCommand({
      Bucket: this.config.bucket,
      Key: this.key(input.storageKey),
      UploadId: input.storageUploadId,
      PartNumber: input.partNumber,
      ChecksumSHA256: input.checksumSha256,
    });
    const options = { expiresIn: 3600 } as const;
    const issuedAt = this.now();
    let url: string;
    try {
      url = await this.presign(this.config.client, command, options);
    } catch {
      throw storageUnavailable();
    }
    return { url, expiresAt: new Date(issuedAt.getTime() + options.expiresIn * 1000) };
  }

  async listParts(input: { readonly storageKey: string; readonly storageUploadId: string }): Promise<readonly LegacyMediaUploadPart[]> {
    const parts: LegacyMediaUploadPart[] = [];
    let marker: string | undefined;
    for (let page = 0; page < 11; page += 1) {
      const result = await this.send<{
        Parts?: { PartNumber?: number; ETag?: string; ChecksumSHA256?: string; Size?: number }[];
        IsTruncated?: boolean;
        NextPartNumberMarker?: string;
      } | null>(
        new ListPartsCommand({
          Bucket: this.config.bucket,
          Key: this.key(input.storageKey),
          UploadId: input.storageUploadId,
          PartNumberMarker: marker,
          MaxParts: 1000,
        }),
      );
      if (result === null || typeof result !== "object") throw storageUnavailable();
      for (const part of result.Parts ?? []) {
        if (!Number.isSafeInteger(part.PartNumber) || typeof part.ETag !== "string") continue;
        parts.push({
          partNumber: part.PartNumber as number,
          etag: part.ETag,
          checksumSha256: typeof part.ChecksumSHA256 === "string" ? part.ChecksumSHA256 : "",
          sizeBytes: Number.isSafeInteger(part.Size) ? (part.Size as number) : null,
        });
      }
      if (result.IsTruncated !== true) return parts.sort((left, right) => left.partNumber - right.partNumber);
      marker = result.NextPartNumberMarker;
    }
    throw storageUnavailable();
  }

  async complete(input: {
    readonly storageKey: string;
    readonly storageUploadId: string;
    readonly parts: readonly CompleteLegacyMediaUploadPart[];
  }): Promise<void> {
    await this.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: this.key(input.storageKey),
        UploadId: input.storageUploadId,
        MultipartUpload: {
          Parts: input.parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag, ChecksumSHA256: part.checksumSha256 })),
        },
      }),
    );
  }

  async abort(input: { readonly storageKey: string; readonly storageUploadId: string }): Promise<void> {
    try {
      await this.config.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: this.key(input.storageKey),
          UploadId: input.storageUploadId,
        }),
      );
    } catch (error) {
      // Envio que a AWS já não conhece (abortado antes ou limpo pela regra de ciclo de vida) já está descartado.
      if (failureName(error) === "NoSuchUpload" || failureStatus(error) === 404) return;
      throw storageUnavailable();
    }
  }

  /** Lê o objeto concluído em stream e devolve tamanho + SHA-256. `null` = objeto ainda não existe. */
  async hashObjectStream(input: { readonly storageKey: string }): Promise<ObjectDigest | null> {
    let body: unknown;
    try {
      const result = (await this.config.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: this.key(input.storageKey) }),
      )) as { Body?: unknown } | null;
      body = result?.Body;
    } catch (error) {
      if (failureName(error) === "NoSuchKey" || failureStatus(error) === 404) return null;
      throw storageUnavailable();
    }
    if (body === undefined || body === null) return null;
    const digest = createHash("sha256");
    let sizeBytes = 0;
    try {
      for await (const chunk of toChunks(body)) {
        digest.update(chunk);
        sizeBytes += chunk.length;
      }
    } catch {
      throw storageUnavailable();
    }
    return { sizeBytes, sha256: digest.digest("hex") };
  }
}

async function* toChunks(body: unknown): AsyncGenerator<Buffer> {
  if (Buffer.isBuffer(body)) {
    yield body;
    return;
  }
  if (body instanceof Uint8Array) {
    yield Buffer.from(body);
    return;
  }
  if (typeof body === "string") {
    yield Buffer.from(body);
    return;
  }
  if (body !== null && typeof body === "object" && Symbol.asyncIterator in body) {
    for await (const chunk of body as AsyncIterable<unknown>) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    }
    return;
  }
  const transform = (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray;
  if (typeof transform === "function") {
    yield Buffer.from(await transform.call(body));
    return;
  }
  throw storageUnavailable();
}
