import { gunzipSync, gzipSync } from "node:zlib";

import type { NfseCancelOutcome } from "../../nfse-issuer.port.js";
import {
  CANCELLATION_ACCESS_KEY_PATTERN,
  CANCELLATION_EVENT_TYPE,
  reconcileNationalCancelEvidence,
} from "./national-nfse.cancel-evidence.js";
import {
  CONTRACT_VERSION,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NFS_E_NATIONAL_V102_NAMESPACE,
  assertPayloadWithinLimit,
} from "./national-nfse.contract.js";
import {
  assertNationalCancellationRequest,
  readNationalCancellationEvent,
  type NationalCancellationIssuer,
} from "./national-nfse.fiscal-xml.js";
import type { NationalNfseHttpResult } from "./national-nfse.http-client.js";
import { asRecord, parseUniqueJson } from "./national-nfse.issue-envelope.js";
import { escapeNationalDpsXmlText } from "./national-nfse.xml.js";

export type { NationalCancellationIssuer } from "./national-nfse.fiscal-xml.js";

const unknown = { kind: "unknown" } as const;

// Anexo II, RN EVENTO_PED.REG.EVENTO, linhas 32–36 e 41. Não inclui duplicidade ou evento já vinculado.
const definitiveRefusals = new Set(["E0820", "E0822", "E0823", "E0824", "E0827", "E0844"]);

export function isNationalCancellationReason(reason: string): boolean {
  return reason.length >= 15 && reason.length <= 255 && reason === reason.trim() && /^[^\u0000-\u001F\u007F]+$/u.test(reason);
}

export function buildNationalCancellationRequest(
  accessKey: string, issuer: NationalCancellationIssuer, reason: string, applicationVersion: string, at: Date,
): { readonly requestId: string; readonly xml: string } {
  const author = issuer.documentType === "CPF" ? "CPFAutor" : "CNPJAutor";
  const authorFormat = author === "CPFAutor" ? /^[0-9]{11}$/ : /^[0-9A-Z]{14}$/;
  const singleLine = /^[^\u0000-\u001F\u007F]+$/u;
  if (!CANCELLATION_ACCESS_KEY_PATTERN.test(accessKey) || !authorFormat.test(issuer.documentKey) ||
      !["1", "2"].includes(issuer.environment) ||
      !isNationalCancellationReason(reason) ||
      !applicationVersion.trim() || applicationVersion.length > 20 || !singleLine.test(applicationVersion)) {
    throw new Error("national_cancellation_invalid");
  }
  const requestId = "PRE" + accessKey + CANCELLATION_EVENT_TYPE;
  const eventTime = at.toISOString().replace(/\.\d{3}Z$/, "+00:00");
  // Anexo II, LEIAUTE, linhas 25–28: o ERP recebe texto livre, correspondente ao motivo 9 (Outros).
  const xml = '<pedRegEvento xmlns="' + NFS_E_NATIONAL_V102_NAMESPACE + '" versao="' + CONTRACT_VERSION + '">' +
    '<infPedReg Id="' + requestId + '"><tpAmb>' + issuer.environment + '</tpAmb>' +
    '<verAplic>' + escapeNationalDpsXmlText(applicationVersion) + '</verAplic><dhEvento>' + eventTime + '</dhEvento>' +
    '<' + author + '>' + issuer.documentKey + '</' + author + '><chNFSe>' + accessKey + '</chNFSe>' +
    '<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>9</cMotivo><xMotivo>' +
    escapeNationalDpsXmlText(reason) + '</xMotivo></e101101></infPedReg></pedRegEvento>';
  return { requestId, xml };
}

export function encodeNationalCancellation(
  accessKey: string, issuer: NationalCancellationIssuer, reason: string, signedXml: string,
): string {
  if (!CANCELLATION_ACCESS_KEY_PATTERN.test(accessKey) || !isNationalCancellationReason(reason)) throw new Error("national_cancellation_invalid");
  assertNationalCancellationRequest(signedXml, accessKey, issuer, reason);
  const body = JSON.stringify({ pedidoRegistroEventoXmlGZipB64: gzipSync(signedXml).toString("base64") });
  assertPayloadWithinLimit(body);
  return body;
}

/** Swagger v1.02: EventosPostResponseSucesso nos dois métodos, ResponseErro no POST 400. */
export function decodeNationalCancellation(
  response: NationalNfseHttpResult | undefined,
  successStatus: 200 | 201,
  accessKey: string,
  issuer: NationalCancellationIssuer,
  expectedReason?: string,
): NfseCancelOutcome {
  if (response?.kind !== "response" ||
      (response.status !== successStatus && !(successStatus === 201 && response.status === 400))) return unknown;
  const body = asRecord(parseUniqueJson(response.body));
  if (!body || body.tipoAmbiente !== Number(issuer.environment) ||
      typeof body.versaoAplicativo !== "string" || !body.versaoAplicativo.trim() ||
      typeof body.dataHoraProcessamento !== "string" ||
      !Number.isFinite(Date.parse(body.dataHoraProcessamento))) return unknown;
  if (response.status === 400) {
    const code = asRecord(body.erro)?.codigo;
    return !("eventoXmlGZipB64" in body) && typeof code === "string" && definitiveRefusals.has(code)
      ? { kind: "rejected", code } : unknown;
  }
  const compressedXml = body.eventoXmlGZipB64;
  if (typeof compressedXml !== "string" || !compressedXml || "erro" in body) return unknown;
  const compressed = Buffer.from(compressedXml, "base64");
  if (compressed.toString("base64") !== compressedXml) return unknown;
  const bytes = gunzipSync(compressed, { maxOutputLength: NATIONAL_MAX_REQUEST_BODY_BYTES });
  const evidence = readNationalCancellationEvent(bytes, issuer, expectedReason);
  return reconcileNationalCancelEvidence(accessKey, [evidence]) === "accepted"
    ? { kind: "accepted", providerEventId: evidence.eventId }
    : unknown;
}
