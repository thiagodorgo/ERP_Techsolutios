import { createHash, timingSafeEqual } from "node:crypto";

export interface NationalDanfseInput {
  readonly xmlBytes: Uint8Array;
  readonly persistedSha256: string | null | undefined;
  readonly status: string;
}

export interface NationalDanfseDrawingModel {
  readonly xmlBytes: Uint8Array;
  readonly cancellationMark: "CANCELADA" | null;
}

/** Barreira anterior ao desenho. Não implementa nem ativa o DANFSe oficial (P-NAC-03). */
export function renderNationalDanfseForDrawing<T>(
  input: NationalDanfseInput,
  draw: (model: NationalDanfseDrawingModel) => T,
): T {
  if (input.status !== "CONFIRMED" && input.status !== "CANCELLED") {
    throw new Error("DANFSE_STATUS_INVALID");
  }
  if (!(input.xmlBytes instanceof Uint8Array) || input.xmlBytes.byteLength === 0 ||
      typeof input.persistedSha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(input.persistedSha256)) {
    throw new Error("DANFSE_INTEGRITY_INVALID");
  }

  // Copia antes do cálculo: o desenho recebe exatamente os bytes verificados.
  const xmlBytes = Uint8Array.from(input.xmlBytes);
  const actual = createHash("sha256").update(xmlBytes).digest();
  const expected = Buffer.from(input.persistedSha256, "hex");
  if (!timingSafeEqual(actual, expected)) throw new Error("DANFSE_INTEGRITY_INVALID");

  return draw({ xmlBytes, cancellationMark: input.status === "CANCELLED" ? "CANCELADA" : null });
}
