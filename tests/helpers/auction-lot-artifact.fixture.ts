import { createHash } from "node:crypto";
import { Readable } from "node:stream";

const content = Buffer.from("conteúdo do pacote de teste");

export const lotArtifactMetadata = {
  artifact_sha256: createHash("sha256").update(content).digest("hex"),
  artifact_bytes: BigInt(content.length),
};

export const lotArtifactStore = {
  async open() { return Readable.from([content]); },
};
