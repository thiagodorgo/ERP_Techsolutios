import { createHash, randomUUID } from "node:crypto";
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

import { env } from "../../config/env.js";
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
  /** A referência retornada contém os bytes do pacote fornecido. */
  put(input: AuctionLotArtifactInput): Promise<{ ref: string }>;
  head(artifact: AuctionLotArtifact): Promise<{ bytes: number }>;
  open(input: AuctionLotArtifact): Promise<Readable>;
  assertPermanentRetention(input: { prefix: string }): Promise<void>;
}

export async function matchesAuctionLotArtifact(
  store: Pick<AuctionLotArtifactStore, "open">,
  artifact: AuctionLotArtifact,
  expected: { sha256: string; bytes: number },
): Promise<boolean> {
  if (!Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 || !/^[a-f0-9]{64}$/.test(expected.sha256)) {
    return false;
  }
  const body = await store.open(artifact);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > expected.bytes) return false;
    hash.update(buffer);
  }
  return bytes === expected.bytes && hash.digest("hex") === expected.sha256;
}

export class LocalAuctionLotArtifactStore implements AuctionLotArtifactStore {
  readonly retention = PERMANENT_RETENTION;
  constructor(private readonly root: string) {}
  private resolve(ref: string): string {
    if (!/^[a-f0-9-]+\/v\d+\.zip$/.test(ref)) throw new Error("invalid_artifact_ref");
    return path.join(this.root, ref);
  }
  async put(input: AuctionLotArtifactInput): Promise<{ ref: string }> {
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
  async put(input: AuctionLotArtifactInput): Promise<{ ref: string }> {
    const ref = `${input.dispatchId}/v${input.version}.zip`;
    try {
      await this.upload(input, ref);
      return { ref };
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 412) throw error;
    }
    if (await matchesAuctionLotArtifact(this, { tenantId: input.tenantId, ref }, input)) return { ref };

    // O pacote pode ter mudado desde o upload órfão. Preserve a chave antiga e publique a seleção atual.
    const replacementRef = `${input.dispatchId}/v${input.version}-${randomUUID()}.zip`;
    await this.upload(input, replacementRef);
    return { ref: replacementRef };
  }
  private async upload(input: AuctionLotArtifactInput, ref: string): Promise<void> {
    const Key = this.key({ tenantId: input.tenantId, ref });
    const body = createReadStream(input.filePath);
    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket, Key, Body: body, ContentLength: input.bytes, ContentType: "application/zip",
        IfNoneMatch: "*", ChecksumSHA256: Buffer.from(input.sha256, "hex").toString("base64"),
        Metadata: { sha256: input.sha256 },
      }));
    } finally {
      body.destroy();
    }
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

export function createDefaultAuctionLotArtifactStore(): AuctionLotArtifactStore {
  if (env.CHECKLIST_STORAGE_PROVIDER === "s3") {
    const credentials = env.CHECKLIST_STORAGE_S3_ACCESS_KEY_ID && env.CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY
      ? { accessKeyId: env.CHECKLIST_STORAGE_S3_ACCESS_KEY_ID, secretAccessKey: env.CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY }
      : undefined;
    const client = new S3Client({
      region: env.CHECKLIST_STORAGE_S3_REGION,
      endpoint: env.CHECKLIST_STORAGE_S3_ENDPOINT || undefined,
      forcePathStyle: env.CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE,
      credentials,
    });
    return new S3AuctionLotArtifactStore(
      client,
      env.CHECKLIST_STORAGE_S3_BUCKET,
      `${env.CHECKLIST_STORAGE_S3_PREFIX}/${env.AUCTION_LOT_ARTIFACT_PREFIX}`,
    );
  }
  return new LocalAuctionLotArtifactStore(path.resolve(env.CHECKLIST_STORAGE_LOCAL_DIR, env.AUCTION_LOT_ARTIFACT_PREFIX));
}
