import { createHash, timingSafeEqual } from "node:crypto";
import { drawNationalDanfsePdf } from "./national-danfse.template.js";
import {
  readNationalFiscalXml,
  type NationalFiscalIdentity,
  type NationalNfseFiscalFields,
} from "./national-nfse.fiscal-xml.js";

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

export interface NationalDanfseFiscalDrawingModel extends NationalNfseFiscalFields {
  readonly status: "CONFIRMED" | "CANCELLED";
  readonly cancellationMark: NationalDanfseDrawingModel["cancellationMark"];
}

/** Projeta o leiaute fiscal v1.02 depois da barreira de integridade e situação. */
export function renderNationalDanfseFiscalForDrawing<T>(
  input: NationalDanfseInput & { readonly expectedIdentity?: NationalFiscalIdentity },
  draw: (model: NationalDanfseFiscalDrawingModel) => T,
): T {
  return renderNationalDanfseForDrawing(input, ({ xmlBytes, cancellationMark }) => {
    const { fiscal } = readNationalFiscalXml(xmlBytes, input.expectedIdentity);
    return draw({
      ...fiscal,
      status: cancellationMark ? "CANCELLED" : "CONFIRMED",
      cancellationMark,
    });
  });
}

/** Gera o DANFSe local em memória a partir dos campos fiscais verificados. */
export function renderNationalDanfsePdf(input: NationalDanfseInput): Buffer {
  return renderNationalDanfseFiscalForDrawing(input, drawNationalDanfsePdf);
}
