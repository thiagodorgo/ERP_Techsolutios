import {
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
  assertSupportedContractDocument,
  assertValidAccessKey,
  isValidAccessKey,
} from "./national-nfse.contract.js";
import type { NationalNfseHttpClient, NationalNfseHttpResult } from "./national-nfse.http-client.js";
import { asRecord, parseUniqueJson, nationalNfseIssueEnvelope } from "./national-nfse.issue-envelope.js";
import { decodeNationalNfseQuery, type NationalQueryIssuer } from "./national-nfse.query-envelope.js";

import { NfseDispatchClosedError, type AssertNfseChannelOpen, type NfseCancelOutcome, type NfseNationalLookupResult } from "../../nfse-issuer.port.js";
import { readNationalDpsXmlIdentity } from "./national-nfse.fiscal-xml.js";
import {
  decodeNationalCancellation,
  encodeNationalCancellation,
  type NationalCancellationIssuer,
} from "./national-nfse.cancel-envelope.js";

export type PreparedNationalDps = {
  readonly dpsId: string;
  readonly xml: string;
};

type Confirmation = {
  readonly kind: "confirmed";
  readonly accessKey: string;
  readonly number: string;
  readonly xml: string;
};

export type NationalNfseQueryResult =
  | Confirmation
  | { readonly kind: "unknown"; readonly code: typeof NATIONAL_ERROR_CODE_UNKNOWN };

type IssueConfirmation = Confirmation & { readonly dpsId?: string };
type IssueUnknown =
  | { readonly kind: "unknown"; readonly reason?: undefined; readonly ruleCode?: never }
  | { readonly kind: "unknown"; readonly reason: "reconciliation_required"; readonly ruleCode?: string };

export type NationalNfseIssueResult =
  | Confirmation
  | { readonly kind: "rejected"; readonly code: typeof NATIONAL_ERROR_CODE_REJECTED }
  | (IssueUnknown & { readonly code: typeof NATIONAL_ERROR_CODE_UNKNOWN });

export interface NationalNfseIssueEnvelope {
  encode(dps: PreparedNationalDps): string;
  // Só uma rejeição definitiva do emissor pode ser classificada como rejected.
  decode(response: Extract<NationalNfseHttpResult, { kind: "response" }>, dps: PreparedNationalDps):
    IssueConfirmation | { readonly kind: "rejected" } | IssueUnknown;
  // A F0 verifica a abertura da raiz. O verificador confere o documento inteiro e o vínculo com a DPS.
  verifyConfirmation(dps: PreparedNationalDps, confirmation: IssueConfirmation): boolean;
}

const UNKNOWN = Object.freeze({ kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN });
const REJECTED = Object.freeze({ kind: "rejected", code: NATIONAL_ERROR_CODE_REJECTED });

export class NationalNfseAdapter {
  constructor(
    private readonly client: Pick<NationalNfseHttpClient, "issue"> &
      Partial<Pick<NationalNfseHttpClient, "lookup" | "headDps" | "lookupByAccessKey" | "cancel" | "lookupCancellationEvent">>,
    private readonly envelope: NationalNfseIssueEnvelope = nationalNfseIssueEnvelope,
    private readonly assertChannelOpen?: AssertNfseChannelOpen,
  ) {}

  async issue(dps: PreparedNationalDps): Promise<NationalNfseIssueResult> {
    try {
      assertSupportedContractDocument(dps.xml);
      const body = this.envelope.encode(dps);
      if (this.assertChannelOpen) await this.assertChannelOpen();
      const response = await this.client.issue(body, this.assertChannelOpen);
      if (response.kind === "unknown" || !response.body.trim()) return UNKNOWN;

      const result = this.envelope.decode(response, dps);
      if (result.kind === "unknown") return { ...result, code: NATIONAL_ERROR_CODE_UNKNOWN };
      if (result.kind === "rejected") return REJECTED;
      if (response.status < 200 || response.status >= 300) return UNKNOWN;

      const { accessKey, number, xml } = result;
      assertValidAccessKey(accessKey);
      if (typeof number !== "string" || !number.trim() || typeof xml !== "string") return UNKNOWN;
      assertSupportedContractDocument(xml);

      const confirmation: Confirmation = { kind: "confirmed", accessKey, number, xml };
      return this.envelope.verifyConfirmation(dps, result) === true ? confirmation : UNKNOWN;
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw error;
      // A emissão pode ter ocorrido. O chamador deve reconciliar a DPS antes de qualquer reenvio.
      return UNKNOWN;
    }
  }

  /** GET /dps devolve a chave; a confirmação sempre vem do XML fiscal da nota. */
  async lookupDps(dps: PreparedNationalDps): Promise<NfseNationalLookupResult> {
    const unknown = { found: false } as const;
    try {
      const { id, environment } = readNationalDpsXmlIdentity(dps.xml);
      if (id !== dps.dpsId) return unknown;
      if (this.assertChannelOpen) await this.assertChannelOpen();
      const lookup = await this.client.lookup?.(id, "GET", this.assertChannelOpen);
      if (lookup?.kind !== "response") return unknown;

      const body = asRecord(parseUniqueJson(lookup.body));
      if (!body || body.tipoAmbiente !== Number(environment) ||
          typeof body.versaoAplicativo !== "string" || !body.versaoAplicativo.trim() ||
          typeof body.dataHoraProcessamento !== "string" ||
          !Number.isFinite(Date.parse(body.dataHoraProcessamento))) return unknown;

      // O Swagger v1.02 distingue ausência (404 ResponseErro) de DPS inválida (400).
      if (lookup.status === 404) {
        const error = asRecord(body.erro);
        if (typeof error?.codigo !== "string" || !/^E[0-9]{4}$/.test(error.codigo) ||
            "idDps" in body || "chaveAcesso" in body) return unknown;
        // O HEAD confirma ausência sem depender do acesso do ator à chave da nota.
        if (this.assertChannelOpen) await this.assertChannelOpen();
        const existence = await this.client.headDps?.(id, this.assertChannelOpen);
        return existence?.kind === "response" && existence.status === 404
          ? { kind: "not_found", dpsId: id }
          : unknown;
      }
      if (lookup.status !== 200 || body.idDps !== id || !isValidAccessKey(body.chaveAcesso)) return unknown;

      if (this.assertChannelOpen) await this.assertChannelOpen();
      const note = await this.client.lookupByAccessKey?.(body.chaveAcesso, this.assertChannelOpen);
      if (note?.kind !== "response" || note.status !== 200) return unknown;
      const result = decodeNationalNfseQuery(note.body, {
        dpsId: id, environment, dpsXml: dps.xml,
      });
      if (!result || result.accessKey !== body.chaveAcesso) return unknown;
      return { ...result, dpsId: id };
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw error;
      return unknown;
    }
  }

  async cancel(
    accessKey: string,
    issuer: NationalCancellationIssuer,
    reason: string,
    signedXml: string,
    onConnected?: () => void,
  ): Promise<NfseCancelOutcome> {
    try {
      const body = encodeNationalCancellation(accessKey, issuer, reason, signedXml);
      await this.assertChannelOpen?.();
      const result = await this.client.cancel?.(accessKey, body, this.assertChannelOpen, onConnected);
      return decodeNationalCancellation(result, 201, accessKey, issuer, reason);
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw error;
      return { kind: "unknown" };
    }
  }

  async queryCancellation(accessKey: string, issuer: NationalCancellationIssuer): Promise<NfseCancelOutcome> {
    try {
      if (this.assertChannelOpen) await this.assertChannelOpen();
      const result = await this.client.lookupCancellationEvent?.(accessKey, this.assertChannelOpen);
      return decodeNationalCancellation(result, 200, accessKey, issuer);
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw error;
      return { kind: "unknown" };
    }
  }

  /** Recupera o documento fiscal. O estado de cancelamento é conciliado pela consulta de eventos. */
  async query(accessKey: string, originalIssuer: NationalQueryIssuer): Promise<NationalNfseQueryResult> {
    try {
      assertValidAccessKey(accessKey);
      if (this.assertChannelOpen) await this.assertChannelOpen();
      const response = await this.client.lookupByAccessKey?.(accessKey, this.assertChannelOpen);
      if (response?.kind !== "response" || response.status !== 200) return UNKNOWN;

      const confirmation = decodeNationalNfseQuery(response.body, originalIssuer);
      if (!confirmation || confirmation.accessKey !== accessKey) return UNKNOWN;
      return confirmation;
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw error;
      return UNKNOWN;
    }
  }
}
