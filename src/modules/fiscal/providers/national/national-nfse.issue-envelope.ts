import { gunzipSync, gzipSync } from "node:zlib";

import type { NationalNfseIssueEnvelope } from "./national-nfse.adapter.js";
import {
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  assertPayloadWithinLimit,
} from "./national-nfse.contract.js";
import { NationalIssueCorrelationError, readNationalDpsXmlIdentity, readNationalFiscalXml } from "./national-nfse.fiscal-xml.js";

// Anexo I v1.02 de 10/12, aba RN DPS_NFS-e 1.02.
// Regras pré-emissão para a DPS que chegou ao POST /nfse.
const definitiveRefusals = new Set([
  "E0001", // H154: versão expirada.
  "E0004", // H156: identificador diverge de seus componentes.
  "E0006", // H157: ambiente divergente.
  "E0008", // H158: emissão da DPS posterior ao processamento.
  "E0010", // H161: série fora da faixa para o tipo de emissor.
]);
// E0014 (H162) indica NFS-e já associada à DPS e fica fora da lista de recusas.
const unknown = { kind: "unknown" } as const;
const reconcile = { kind: "unknown", reason: "reconciliation_required" } as const;

const metadataFields = ["tipoAmbiente", "versaoAplicativo", "dataHoraProcessamento"];
const successFields = new Set([...metadataFields, "idDps", "chaveAcesso", "nfseXmlGZipB64", "alertas"]);
const refusalFields = new Set([...metadataFields, "idDPS", "erros"]);
const messageFields = new Set(["codigo", "descricao", "complemento"]);
const processingTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function parseUniqueJson(body: string): unknown {
  const value: unknown = JSON.parse(body);
  // Com a sintaxe validada, toda string seguida de ":" é uma chave do objeto atual.
  // Decodificar a chave também detecta duplicatas escritas com escapes Unicode.
  const objectKeys: Set<string>[] = [];
  for (const [token] of body.matchAll(/"(?:[^"\\]|\\[\s\S])*"(?:[ \t\r\n]*:)?|[{}]/g)) {
    if (token === "{") {
      objectKeys.push(new Set());
    } else if (token === "}") {
      objectKeys.pop();
    } else if (token.endsWith(":")) {
      const key: string = JSON.parse(token.slice(0, -1));
      const keys = objectKeys[objectKeys.length - 1];
      if (keys.has(key)) throw new Error("NATIONAL_DUPLICATE_JSON_KEY");
      keys.add(key);
    }
  }
  return value;
}

function isProcessingMessage(value: unknown): value is Record<string, unknown> {
  const entry = asRecord(value);
  return !!entry && Object.entries(entry).every(([field, text]) => messageFields.has(field) && typeof text === "string");
}

/** POST /nfse, Sefin Nacional Ambiente 2, leiaute 1.02. */
export const nationalNfseIssueEnvelope: NationalNfseIssueEnvelope = {
  encode(dps) {
    if (readNationalDpsXmlIdentity(dps.xml).id !== dps.dpsId) throw new Error("NATIONAL_DPS_ID_MISMATCH");
    const body = JSON.stringify({ dpsXmlGZipB64: gzipSync(dps.xml).toString("base64") });
    assertPayloadWithinLimit(body);
    return body;
  },

  decode({ status, body }, dps) {
    if (status !== 201 && status !== 400) return unknown;
    try {
      assertPayloadWithinLimit(body);
      const { environment } = readNationalDpsXmlIdentity(dps.xml);
      const envelope = asRecord(parseUniqueJson(body));
      const fields = status === 201 ? successFields : refusalFields;
      if (!envelope || !Object.keys(envelope).every((field) => fields.has(field)) ||
          envelope.tipoAmbiente !== Number(environment) ||
          typeof envelope.versaoAplicativo !== "string" || !envelope.versaoAplicativo.trim() ||
          typeof envelope.dataHoraProcessamento !== "string" ||
          !processingTimestamp.test(envelope.dataHoraProcessamento) ||
          !Number.isFinite(Date.parse(envelope.dataHoraProcessamento))) return reconcile;

      if (status === 400) {
        return envelope.idDPS === dps.dpsId && Array.isArray(envelope.erros) && envelope.erros.length > 0 &&
          envelope.erros.every((entry: unknown) => isProcessingMessage(entry) &&
            typeof entry.codigo === "string" && definitiveRefusals.has(entry.codigo))
          ? { kind: "rejected" }
          : reconcile;
      }

      const { idDps, chaveAcesso, nfseXmlGZipB64 } = envelope;
      if (idDps !== dps.dpsId || typeof chaveAcesso !== "string" ||
          typeof nfseXmlGZipB64 !== "string" || !nfseXmlGZipB64 ||
          ("alertas" in envelope && (!Array.isArray(envelope.alertas) ||
            !envelope.alertas.every(isProcessingMessage)))) return reconcile;

      const compressed = Buffer.from(nfseXmlGZipB64, "base64");
      if (compressed.toString("base64") !== nfseXmlGZipB64) return reconcile;
      const bytes = gunzipSync(compressed, { maxOutputLength: NATIONAL_MAX_REQUEST_BODY_BYTES });
      const { xml, fiscal } = readNationalFiscalXml(bytes, { accessKey: chaveAcesso, dpsId: idDps, environment, dpsXml: dps.xml });
      return { kind: "confirmed", dpsId: idDps, accessKey: fiscal.accessKey, number: fiscal.number, xml };
    } catch (error) {
      return error instanceof NationalIssueCorrelationError ? { ...reconcile, ruleCode: error.ruleCode } : reconcile;
    }
  },

  verifyConfirmation(dps, confirmation) {
    return confirmation.dpsId === dps.dpsId;
  },
};
