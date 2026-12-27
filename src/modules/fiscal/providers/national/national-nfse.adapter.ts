import {
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
  assertSupportedContractDocument,
  assertValidAccessKey,
} from "./national-nfse.contract.js";
import type { NationalNfseHttpClient, NationalNfseHttpResult } from "./national-nfse.http-client.js";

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

export type NationalNfseIssueResult =
  | Confirmation
  | { readonly kind: "rejected"; readonly code: typeof NATIONAL_ERROR_CODE_REJECTED }
  | { readonly kind: "unknown"; readonly code: typeof NATIONAL_ERROR_CODE_UNKNOWN };

export interface NationalNfseIssueEnvelope {
  encode(dps: PreparedNationalDps): string;
  // Só uma rejeição definitiva do emissor pode ser classificada como rejected.
  decode(response: Extract<NationalNfseHttpResult, { kind: "response" }>):
    Confirmation | { readonly kind: "rejected" } | { readonly kind: "unknown" };
  // A F0 verifica a abertura da raiz. O verificador confere o documento inteiro e o vínculo com a DPS.
  verifyConfirmation(dps: PreparedNationalDps, confirmation: Confirmation): boolean;
}

const UNKNOWN = Object.freeze({ kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN });
const REJECTED = Object.freeze({ kind: "rejected", code: NATIONAL_ERROR_CODE_REJECTED });

export class NationalNfseAdapter {
  constructor(
    private readonly client: Pick<NationalNfseHttpClient, "issue">,
    private readonly envelope: NationalNfseIssueEnvelope,
  ) {}

  async issue(dps: PreparedNationalDps): Promise<NationalNfseIssueResult> {
    try {
      assertSupportedContractDocument(dps.xml);
      const response = await this.client.issue(this.envelope.encode(dps));
      if (response.kind === "unknown" || !response.body.trim()) return UNKNOWN;

      const result = this.envelope.decode(response);
      if (result.kind === "rejected") return REJECTED;
      if (result.kind !== "confirmed" || response.status < 200 || response.status >= 300) return UNKNOWN;

      const { accessKey, number, xml } = result;
      assertValidAccessKey(accessKey);
      if (typeof number !== "string" || !number.trim() || typeof xml !== "string") return UNKNOWN;
      assertSupportedContractDocument(xml);

      const confirmation: Confirmation = { kind: "confirmed", accessKey, number, xml };
      return this.envelope.verifyConfirmation(dps, confirmation) === true ? confirmation : UNKNOWN;
    } catch {
      // A emissão pode ter ocorrido. O chamador deve reconciliar a DPS antes de qualquer reenvio.
      return UNKNOWN;
    }
  }
}
