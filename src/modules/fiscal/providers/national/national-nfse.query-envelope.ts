import { gunzipSync } from "node:zlib";

import { readNationalFiscalXmlRoot } from "./national-danfse.renderer.js";
import {
  CONTRACT_VERSION,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "./national-nfse.contract.js";

const XML_SIGNATURE_NAMESPACE = "http://www.w3.org/2000/09/xmldsig#";
const NFSE_ID = /^NFS[0-9]{9}[0-9A-Z]{14}([0-9]{13})[0-9]{9}[0-9A-Z]{4}[0-9]$/;
const AUTHORIZED_STATUS = new Set(["100", "102", "103", "107"]);

type XmlElement = ReturnType<typeof readNationalFiscalXmlRoot>;

function onlyFiscalChild(parent: XmlElement, name: string): XmlElement | undefined {
  const matches = parent.children.filter((node) => node.name === name);
  if (matches.length === 1 && matches[0].namespace === NFS_E_NATIONAL_V102_NAMESPACE) return matches[0];
  return undefined;
}

function fiscalText(parent: XmlElement, name: string): string | undefined {
  const node = onlyFiscalChild(parent, name);
  return node?.children.length === 0 ? node.text : undefined;
}

/** GET /nfse/{chaveAcesso}, Sefin Nacional v1.02. O número fiscal vem do XML. */
export function decodeNationalNfseQuery(body: string) {
  const envelope: unknown = JSON.parse(body);
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) return undefined;
  const { chaveAcesso, nfseXmlGZipB64 } = envelope as Record<string, unknown>;
  if (typeof chaveAcesso !== "string" || typeof nfseXmlGZipB64 !== "string" || nfseXmlGZipB64.length === 0) {
    return undefined;
  }

  const compressed = Buffer.from(nfseXmlGZipB64, "base64");
  if (compressed.toString("base64") !== nfseXmlGZipB64) return undefined;
  const bytes = gunzipSync(compressed, { maxOutputLength: NATIONAL_MAX_REQUEST_BODY_BYTES });
  const xml = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const root = readNationalFiscalXmlRoot(xml);
  const [info, signature] = root.children;
  if (root.children.length !== 2 ||
      info.name !== "infNFSe" || info.namespace !== NFS_E_NATIONAL_V102_NAMESPACE ||
      signature.name !== "Signature" || signature.namespace !== XML_SIGNATURE_NAMESPACE) return undefined;

  const id = info.attributes.get("Id");
  if (id !== `NFS${chaveAcesso}`) return undefined;
  const identity = NFSE_ID.exec(id);
  const number = fiscalText(info, "nNFSe");
  const status = fiscalText(info, "cStat");
  if (identity?.[0] !== id || !number || !/^[1-9][0-9]{0,12}$/.test(number) ||
      number.padStart(13, "0") !== identity[1] || !status || !AUTHORIZED_STATUS.has(status)) return undefined;

  const dps = onlyFiscalChild(info, "DPS");
  if (!dps || dps.attributes.get("versao") !== CONTRACT_VERSION || !onlyFiscalChild(dps, "infDPS") ||
      !onlyFiscalChild(info, "emit") || !onlyFiscalChild(info, "valores")) return undefined;

  return { kind: "confirmed", accessKey: chaveAcesso, number, xml } as const;
}
