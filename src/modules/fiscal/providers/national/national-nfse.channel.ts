import { env } from "../../../../config/env.js";
import { createNationalNfseMtlsTransport, createNationalNfseTlsContext, type FiscalCertificatePort } from "./national-nfse.mtls.js";
import { NationalNfseHttpClient } from "./national-nfse.http-client.js";
import type { DpsSigningPort } from "./national-nfse.signer.js";
import type {
  NationalCancellationIssuer,
} from "./national-nfse.cancel-envelope.js";
import { buildNationalCancellationRequest } from "./national-nfse.cancel-envelope.js";
import type { NationalDpsIssuer } from "./national-nfse.xml.js";
import type { NationalMunicipalityEvidence } from "../../fiscal-nfse-issue.js";
import type { FiscalDocument } from "../../fiscal-document.types.js";
import type { NfseIssuerContext } from "../../nfse-issuer.port.js";

/**
 * B-NFSE-NACIONAL (CA-05/CA-Y5-NAC-5) — fábrica de produção do canal nacional.
 *
 * A fábrica monta os ports de produção (transporte mTLS, cliente HTTP, emissor e evidência municipal)
 * num único objeto INERTE: `channelEnabled()` só devolve verdadeiro com a flag ligada E o certificado
 * disponível/íntegro. Sem certificado, signer, identidade fiscal aprovada ou autorização do contador,
 * o canal nasce DESLIGADO e nenhuma consulta de rede, job ou reserva acontece. Instanciar a fábrica
 * NÃO abre o canal nem resolve credencial real.
 */

export type NationalNfseEnvironment = "1" | "2";

/** Identidade fiscal do emitente mais o código de tributo nacional resolvido no servidor. */
export type NationalNfseProductionIssuer = NationalDpsIssuer & {
  readonly nationalTaxCode: string;
};

export type NationalNfseChannelDeps = {
  readonly enabled: boolean;
  readonly environment: NationalNfseEnvironment;
  readonly applicationVersion: string;
  /** Porta do certificado mTLS. Devolve `null` quando não há credencial (canal fechado). */
  readonly certificates: FiscalCertificatePort;
  readonly signer: DpsSigningPort;
  readonly signCancellation: (request: ReturnType<typeof buildNationalCancellationRequest>) => Promise<string>;
  /** Resolve a identidade fiscal + código nacional a partir da nota reservada. `undefined` fecha o canal. */
  readonly resolveIssuer: (document: FiscalDocument) => Promise<NationalNfseProductionIssuer | undefined>;
  readonly resolveActionIssuer: (context: NfseIssuerContext & { readonly tenantId: string }) => Promise<NationalCancellationIssuer | undefined>;
  readonly listActiveOrganizations: () => Promise<string[]>;
  readonly municipalityEvidence: NationalMunicipalityEvidence;
};

/** O que o bootstrap do worker de jobs espera receber de `resolveNationalNfseChannel`. */
export type NationalNfseWorkerChannel = {
  readonly channelEnabled: () => boolean | Promise<boolean>;
  readonly listActiveOrganizations: () => Promise<string[]>;
  readonly issuer: {
    readonly resolveDps: (document: FiscalDocument) => Promise<{
      readonly environment: NationalNfseEnvironment;
      readonly applicationVersion: string;
      readonly issuer: NationalDpsIssuer;
      readonly nationalTaxCode: string;
      readonly client: NationalNfseHttpClient;
      readonly signer: DpsSigningPort;
    } | undefined>;
    readonly resolveAction: (context: NfseIssuerContext & { readonly tenantId: string }) => Promise<
      NationalCancellationIssuer & {
        readonly applicationVersion: string;
        readonly client: NationalNfseHttpClient;
        readonly signCancellation: (request: ReturnType<typeof buildNationalCancellationRequest>) => Promise<string>;
      } | undefined
    >;
  };
  readonly municipalityEvidence: NationalMunicipalityEvidence;
};

export function createNationalNfseChannel(deps: NationalNfseChannelDeps): NationalNfseWorkerChannel {
  const client = new NationalNfseHttpClient(
    createNationalNfseMtlsTransport({ enabled: deps.enabled, certificates: deps.certificates }),
  );

  const channelEnabled = async (): Promise<boolean> => {
    if (!deps.enabled) return false;
    const controller = new AbortController();
    try {
      const credential = await deps.certificates.getTlsCredential(controller.signal);
      createNationalNfseTlsContext(credential);
      return true;
    } catch {
      return false;
    } finally {
      controller.abort();
    }
  };

  return {
    channelEnabled,
    listActiveOrganizations: deps.listActiveOrganizations,
    issuer: {
      async resolveDps(document) {
        const issuer = await deps.resolveIssuer(document);
        if (!issuer) return undefined;
        return {
          environment: deps.environment,
          applicationVersion: deps.applicationVersion,
          issuer,
          nationalTaxCode: issuer.nationalTaxCode,
          client,
          signer: deps.signer,
        };
      },
      async resolveAction(context) {
        const issuer = await deps.resolveActionIssuer(context);
        if (!issuer) return undefined;
        return {
          ...issuer,
          applicationVersion: deps.applicationVersion,
          client,
          signCancellation: deps.signCancellation,
        };
      },
    },
    municipalityEvidence: deps.municipalityEvidence,
  };
}

/** Certificado de produção: ainda não há credencial aprovada — a porta devolve `null` e o canal fica fechado. */
const closedProductionCertificatePort: FiscalCertificatePort = {
  async getTlsCredential() {
    return null;
  },
};

/**
 * Composição de produção. Fica INERTE enquanto não houver certificado, signer e identidade fiscal
 * aprovada (trabalho com o contador). Com a flag OFF, devolve `undefined` — o bootstrap nem tenta subir
 * o worker nacional. Com a flag ON mas sem certificado, devolve um canal cujo `channelEnabled()` é falso.
 */
export async function resolveNationalNfseProductionChannel(): Promise<NationalNfseWorkerChannel | undefined> {
  if (!env.NFSE_NATIONAL_ENABLED) return undefined;
  // Sem certificado/assinatura/identidade aprovada não há emissão: nenhuma chamada externa, nenhum job.
  return createNationalNfseChannel({
    enabled: true,
    environment: env.NODE_ENV === "production" ? "1" : "2",
    applicationVersion: "1.0.0",
    certificates: closedProductionCertificatePort,
    signer: {
      async signDps() {
        throw new Error("nfse_national_signer_unavailable");
      },
    },
    signCancellation: async () => {
      throw new Error("nfse_national_signer_unavailable");
    },
    resolveIssuer: async () => undefined,
    resolveActionIssuer: async () => undefined,
    listActiveOrganizations: async () => [],
    municipalityEvidence: { requiredParameterNames: [], port: { lookup: async () => null } },
  });
}