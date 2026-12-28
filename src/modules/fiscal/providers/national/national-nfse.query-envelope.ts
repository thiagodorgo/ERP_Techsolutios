import { gunzipSync } from "node:zlib";

import { NATIONAL_MAX_REQUEST_BODY_BYTES } from "./national-nfse.contract.js";
import { readNationalFiscalXml, type NationalQueryIssuer } from "./national-nfse.fiscal-xml.js";

export type { NationalQueryIssuer } from "./national-nfse.fiscal-xml.js";

/** GET /nfse/{chaveAcesso}, Sefin Nacional v1.02. O número fiscal vem do XML. */
export function decodeNationalNfseQuery(body: string, originalIssuer: NationalQueryIssuer) {
  const envelope: unknown = JSON.parse(body);
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) return undefined;
  const { chaveAcesso, nfseXmlGZipB64 } = envelope as Record<string, unknown>;
  if (typeof chaveAcesso !== "string" || typeof nfseXmlGZipB64 !== "string" || nfseXmlGZipB64.length === 0) {
    return undefined;
  }

  const compressed = Buffer.from(nfseXmlGZipB64, "base64");
  if (compressed.toString("base64") !== nfseXmlGZipB64) return undefined;
  const bytes = gunzipSync(compressed, { maxOutputLength: NATIONAL_MAX_REQUEST_BODY_BYTES });
  const { xml, fiscal } = readNationalFiscalXml(bytes, { accessKey: chaveAcesso, originalIssuer });

  return { kind: "confirmed", accessKey: fiscal.accessKey, number: fiscal.number, xml } as const;
}
