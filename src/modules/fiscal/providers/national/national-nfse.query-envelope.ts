import { gunzipSync } from "node:zlib";

import { readNationalFiscalXmlRoot } from "./national-danfse.renderer.js";
import {
  CONTRACT_VERSION,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "./national-nfse.contract.js";
import type { NationalDpsIssuer } from "./national-nfse.xml.js";

const XML_SIGNATURE_NAMESPACE = "http://www.w3.org/2000/09/xmldsig#";
const NFSE_ID = /^NFS[0-9]{9}[0-9A-Z]{14}([0-9]{13})[0-9]{9}[0-9A-Z]{4}[0-9]$/;
const AUTHORIZED_STATUS = new Set(["100", "102", "103", "107"]);
// Mesmo formato decimal de vLiq usado pelo DANFSe v1.02.
const AMOUNT = /^(?:0|[1-9]\d{0,14})(?:\.\d{2})?$/;

type XmlElement = ReturnType<typeof readNationalFiscalXmlRoot>;
export type NationalQueryIssuer = Pick<NationalDpsIssuer, "documentType" | "documentKey" | "municipalRegistration">;

function onlyFiscalChild(parent: XmlElement, name: string): XmlElement | undefined {
  const matches = parent.children.filter((node) => node.name === name);
  if (matches.length === 1 && matches[0].namespace === NFS_E_NATIONAL_V102_NAMESPACE) return matches[0];
  return undefined;
}

function fiscalText(parent: XmlElement, name: string): string | undefined {
  const node = onlyFiscalChild(parent, name);
  return node?.children.length === 0 ? node.text : undefined;
}

function matchesIssuer(party: XmlElement, issuer: NationalQueryIssuer): boolean {
  const documents = party.children.filter((node) => node.name === "CNPJ" || node.name === "CPF");
  if (documents.length !== 1 || documents[0].name !== issuer.documentType) return false;
  const document = fiscalText(party, issuer.documentType);
  const format = issuer.documentType === "CNPJ" ? /^\d{14}$/ : /^\d{11}$/;
  if (!document || !format.test(document) || document !== issuer.documentKey) return false;

  if (!party.children.some((node) => node.name === "IM")) return issuer.municipalRegistration === undefined;
  const registration = fiscalText(party, "IM")?.trim();
  return !!registration && registration === issuer.municipalRegistration;
}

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

  const values = onlyFiscalChild(info, "valores");
  const net = values && fiscalText(values, "vLiq");
  if (!net || !AMOUNT.test(net.trim())) return undefined;

  const dps = onlyFiscalChild(info, "DPS");
  if (!dps || dps.attributes.get("versao") !== CONTRACT_VERSION) return undefined;
  const dpsInfo = onlyFiscalChild(dps, "infDPS");
  const provider = dpsInfo && onlyFiscalChild(dpsInfo, "prest");
  const issuer = onlyFiscalChild(info, "emit");
  if (!issuer || !provider || !matchesIssuer(issuer, originalIssuer) || !matchesIssuer(provider, originalIssuer)) {
    return undefined;
  }

  return { kind: "confirmed", accessKey: chaveAcesso, number, xml } as const;
}
