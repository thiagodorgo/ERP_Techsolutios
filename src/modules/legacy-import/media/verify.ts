import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

import { sniffMimeType, type SniffableMimeType } from "../../evidence/content-sniff.js";
import {
  assertUploadVerification,
  UploadGateError,
  verifyUploadContent,
  type UploadVerification,
} from "../../evidence/upload-gate.js";

export type LegacyMediaVerification = {
  readonly checksumSha256: string;
  readonly sizeBytes: number;
  readonly mimeType: SniffableMimeType;
  readonly integrityVerifiedAt: Date;
  readonly contentCheckApprovedAt: Date;
  readonly storageVerification: UploadVerification;
};

export async function verifyLegacyMediaBuffer(input: {
  readonly tenantId: string;
  readonly evidenceId: string;
  readonly buffer: Buffer;
}): Promise<LegacyMediaVerification> {
  const mimeType = sniffMimeType(input.buffer);
  if (!mimeType) throw new LegacyMediaVerificationError("content_unrecognized");
  try {
    const storageVerification = await verifyUploadContent({
      via: "V8",
      buffer: input.buffer,
      declaredMimeType: mimeType,
      allowedMimeTypes: [mimeType],
      scan: {
        tenantId: input.tenantId,
        evidenceId: input.evidenceId,
        clientEvidenceId: input.evidenceId,
      },
    });
    const facts = assertUploadVerification(storageVerification, input.buffer);
    // B-LEG-M12-11b — esta via (V8) nunca pede SVG ao gate; se um dia chegasse, falha fechado.
    if (facts.mimeType === "image/svg+xml") throw new LegacyMediaVerificationError("unsupported_media_type");
    return {
      checksumSha256: facts.sha256,
      sizeBytes: facts.sizeBytes,
      mimeType: facts.mimeType,
      integrityVerifiedAt: facts.verifiedAt,
      contentCheckApprovedAt: facts.verifiedAt,
      storageVerification,
    };
  } catch (error) {
    if (error instanceof UploadGateError) throw new LegacyMediaVerificationError(error.kind);
    throw error;
  }
}

export async function readAndVerifyLegacyMediaObject(input: {
  readonly body: Buffer | Readable;
  readonly expectedChecksumSha256: string;
  readonly expectedSizeBytes: number;
}): Promise<Buffer> {
  if (!/^[a-f0-9]{64}$/.test(input.expectedChecksumSha256) || !Number.isSafeInteger(input.expectedSizeBytes) || input.expectedSizeBytes < 0) {
    throw new LegacyMediaVerificationError("invalid_metadata");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  if (Buffer.isBuffer(input.body)) {
    chunks.push(input.body);
    total = input.body.length;
  } else {
    for await (const chunk of input.body) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > input.expectedSizeBytes) throw new LegacyMediaVerificationError("size_mismatch");
      chunks.push(buffer);
    }
  }
  if (total !== input.expectedSizeBytes) throw new LegacyMediaVerificationError("size_mismatch");
  const buffer = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
  const checksum = createHash("sha256").update(buffer).digest("hex");
  if (checksum !== input.expectedChecksumSha256) throw new LegacyMediaVerificationError("checksum_mismatch");
  return buffer;
}

export class LegacyMediaVerificationError extends Error {
  constructor(readonly reason: string) {
    super(`legacy_media_verification_failed:${reason}`);
    this.name = "LegacyMediaVerificationError";
  }
}
