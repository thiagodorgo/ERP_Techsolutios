import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";

import {
  GetBucketLifecycleConfigurationCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3ServiceException,
  S3Client,
} from "@aws-sdk/client-s3";

import { releaseConnectionWhenInterrupted } from "../evidence/serve-verified-file.js";

export const PERMANENT_RETENTION = "permanent" as const;
export const ARTIFACT_STORE_OPERATIONS = ["put", "head", "open", "assertPermanentRetention"] as const;

export type AuctionLotArtifact = { readonly tenantId: string; readonly ref: string };
export type AuctionLotArtifactInput = {
  readonly tenantId: string;
  readonly dispatchId: string;
  readonly version: number;
  readonly filePath: string;
  readonly sha256: string;
  readonly bytes: number;
};

export interface AuctionLotArtifactStore {
  readonly retention: "permanent";
  put(input: AuctionLotArtifactInput): Promise<PreparedAuctionLotArtifact>;
  head(artifact: AuctionLotArtifact): Promise<{ bytes: number }>;
  open(input: AuctionLotArtifact): Promise<Readable>;
  assertPermanentRetention(input: { prefix: string }): Promise<void>;
}

export type PreparedAuctionLotArtifact = {
  readonly ref: string;
  readonly persisted?: { readonly bytes: number; readonly sha256: string };
};

export class LocalAuctionLotArtifactStore implements AuctionLotArtifactStore {
  readonly retention = PERMANENT_RETENTION;
  constructor(private readonly root: string) {}
  private resolve(ref: string): string {
    if (!/^[a-f0-9-]+\/v\d+\.zip$/.test(ref)) throw new Error("invalid_artifact_ref");
    return path.join(this.root, ref);
  }
  async put(input: AuctionLotArtifactInput): Promise<PreparedAuctionLotArtifact> {
    const ref = `${input.dispatchId}/v${input.version}.zip`;
    const target = this.resolve(ref);
    await mkdir(path.dirname(target), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const source = createReadStream(input.filePath);
      const destination = createWriteStream(target, { flags: "wx" });
      source.once("error", reject);
      destination.once("error", reject);
      destination.once("finish", resolve);
      source.pipe(destination);
    });
    return { ref };
  }
  async head(artifact: AuctionLotArtifact): Promise<{ bytes: number }> {
    const metadata = await stat(this.resolve(artifact.ref));
    return { bytes: metadata.size };
  }
  /** A chamada segura a trava do despacho em PREPARING. Um ZIP órfão ainda não tem link público. */
  async replaceUnpublished({ dispatchId, version, filePath }: AuctionLotArtifactInput): Promise<{ ref: string }> {
    const ref = `${dispatchId}/v${version}.zip`;
    const target = this.resolve(ref);
    await mkdir(path.dirname(target), { recursive: true });
    // O preparo local cria o staging no mesmo volume que o diretório final.
    await rename(filePath, target);
    return { ref };
  }
  async open(input: AuctionLotArtifact): Promise<Readable> { return createReadStream(this.resolve(input.ref)); }
  async assertPermanentRetention(): Promise<void> {}
}

export class S3AuctionLotArtifactStore implements AuctionLotArtifactStore {
  readonly retention = PERMANENT_RETENTION;
  constructor(private readonly client: S3Client, private readonly bucket: string, private readonly prefix: string) {}
  private key(input: { tenantId: string; ref: string }): string { return `${this.prefix}/${input.tenantId}/${input.ref}`; }
  async put(input: AuctionLotArtifactInput): Promise<PreparedAuctionLotArtifact> {
    const ref = `${input.dispatchId}/v${input.version}.zip`;
    const Key = this.key({ tenantId: input.tenantId, ref });
    const body = createReadStream(input.filePath);
    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket, Key, Body: body, ContentLength: input.bytes, ContentType: "application/zip",
        IfNoneMatch: "*", Metadata: { sha256: input.sha256 },
      }));
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 412) throw error;
      // O upload anterior pode ter terminado antes da queda. A chave é exclusiva do despacho e versão.
      const existing = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key }));
      const sha256 = existing.Metadata?.sha256;
      const bytes = existing.ContentLength;
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || bytes === undefined || bytes <= 0) {
        throw new Error("artifact_verification_failed");
      }
      return { ref, persisted: { sha256, bytes } };
    } finally {
      body.destroy();
    }
    return { ref };
  }
  async head(artifact: AuctionLotArtifact): Promise<{ bytes: number }> {
    const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.key(artifact) }));
    return { bytes: result.ContentLength ?? 0 };
  }
  async open(input: AuctionLotArtifact): Promise<Readable> {
    const request = new AbortController();
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key(input) }), { abortSignal: request.signal });
    if (!result.Body || !("pipe" in result.Body)) throw new Error("artifact_unavailable");
    return releaseConnectionWhenInterrupted(result.Body as Readable, request);
  }
  async assertPermanentRetention(input: { prefix: string }): Promise<void> {
    const result = await this.client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: this.bucket }));
    const artifactPrefix = `${this.prefix}/${input.prefix}`;
    const applicable = (result.Rules ?? []).some((rule) => {
      if (rule.Status !== "Enabled" || !rule.Expiration) return false;
      const rulePrefix = rule.Filter && "Prefix" in rule.Filter ? rule.Filter.Prefix ?? "" : rule.Prefix ?? "";
      return artifactPrefix.startsWith(rulePrefix) || rulePrefix.startsWith(artifactPrefix);
    });
    if (applicable) throw new Error("artifact_retention_not_permanent");
  }
}
