import { gunzipSync, gzipSync } from "node:zlib";

import type { NationalNfseIssueEnvelope } from "./national-nfse.adapter.js";
import {
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  assertPayloadWithinLimit,
} from "./national-nfse.contract.js";
import { readNationalFiscalXml, readNationalDpsXmlId } from "./national-nfse.fiscal-xml.js";

// Anexo I v1.02 de 10/12, aba RN DPS_NFS-e 1.02.
// Regras pré-emissão para a DPS que chegou ao POST /nfse.
const definitiveRefusals = new Set([
  "E0001", // H154: versão expirada.
  "E0004", // H156: identificador diverge de seus componentes.
  "E0006", // H157: ambiente divergente.
  "E0008", // H158: emissão da DPS posterior ao processamento.
  "E0010", // H161: série fora da faixa para o tipo de emissor.
]);
const duplicateDps = "E0014"; // H162: DPS já associada a NFS-e anteriormente gerada.
const unknown = { kind: "unknown" } as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** POST /nfse, Sefin Nacional Ambiente 2, leiaute 1.02. */
export const nationalNfseIssueEnvelope: NationalNfseIssueEnvelope = {
  encode(dps) {
    if (readNationalDpsXmlId(dps.xml) !== dps.dpsId) throw new Error("NATIONAL_DPS_ID_MISMATCH");
    const body = JSON.stringify({ dpsXmlGZipB64: gzipSync(dps.xml).toString("base64") });
    assertPayloadWithinLimit(body);
    return body;
  },

  decode({ status, body }, dps) {
    if (status !== 201 && status !== 400) return unknown;
    try {
      assertPayloadWithinLimit(body);
      const envelope = asRecord(JSON.parse(body));
      if (!envelope || (envelope.tipoAmbiente !== 1 && envelope.tipoAmbiente !== 2) ||
          typeof envelope.versaoAplicativo !== "string" || !envelope.versaoAplicativo.trim() ||
          typeof envelope.dataHoraProcessamento !== "string" || !envelope.dataHoraProcessamento.trim()) return unknown;

      if (status === 400) {
        if (!Array.isArray(envelope.erros) || "chaveAcesso" in envelope || "nfseXmlGZipB64" in envelope) return unknown;
        const codes = envelope.erros.map((entry: unknown) => asRecord(entry)?.codigo);
        if (codes.includes(duplicateDps)) return { kind: "unknown", reason: "reconciliation_required" };
        return envelope.idDPS === dps.dpsId && codes.length > 0 &&
          codes.every((code) => typeof code === "string" && definitiveRefusals.has(code))
          ? { kind: "rejected" }
          : unknown;
      }

      const { idDps, chaveAcesso, nfseXmlGZipB64 } = envelope;
      if ("erros" in envelope || typeof idDps !== "string" || typeof chaveAcesso !== "string" ||
          typeof nfseXmlGZipB64 !== "string" || !nfseXmlGZipB64) return unknown;

      const compressed = Buffer.from(nfseXmlGZipB64, "base64");
      if (compressed.toString("base64") !== nfseXmlGZipB64) return unknown;
      const bytes = gunzipSync(compressed, { maxOutputLength: NATIONAL_MAX_REQUEST_BODY_BYTES });
      const { xml, fiscal } = readNationalFiscalXml(bytes, { accessKey: chaveAcesso, dpsId: idDps });
      return { kind: "confirmed", dpsId: idDps, accessKey: fiscal.accessKey, number: fiscal.number, xml };
    } catch {
      return unknown;
    }
  },

  verifyConfirmation(dps, confirmation) {
    return confirmation.dpsId === dps.dpsId;
  },
};
