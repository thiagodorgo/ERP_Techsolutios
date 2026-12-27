import { assertSupportedContractDocument } from "./national-nfse.contract.js";
import { buildNationalDpsXml, type NationalDpsBuildInput } from "./national-nfse.xml.js";

export type DpsSigningRequest = {
  readonly xml: string;
  readonly dpsId: string;
};

export interface DpsSigningPort {
  signDps(request: DpsSigningRequest): Promise<string>;
}

export type SignedDps = {
  readonly xml: string;
  readonly dpsId: string;
};

type NationalDpsSigningFailure = "invalid_dps" | "signing_failed" | "invalid_signed_xml";

export class NationalDpsSigningError extends Error {
  readonly reason: NationalDpsSigningFailure;

  constructor(reason: NationalDpsSigningFailure) {
    super("Falha ao preparar a DPS para assinatura.");
    this.name = "NationalDpsSigningError";
    this.reason = reason;
  }
}

/** A porta devolve o XML da DPS fornecida. A validação aqui cobre o contrato do documento. */
export async function buildSignedDps(input: NationalDpsBuildInput, signer: DpsSigningPort): Promise<SignedDps> {
  let request: DpsSigningRequest;
  try {
    const xml = buildNationalDpsXml(input);
    request = { xml, dpsId: input.identification.dpsId };
  } catch {
    throw new NationalDpsSigningError("invalid_dps");
  }

  const { dpsId } = request;
  let signedXml: string;
  try {
    signedXml = await signer.signDps(request);
  } catch {
    throw new NationalDpsSigningError("signing_failed");
  }

  try {
    assertSupportedContractDocument(signedXml);
  } catch {
    throw new NationalDpsSigningError("invalid_signed_xml");
  }

  return { xml: signedXml, dpsId };
}
