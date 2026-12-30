import { ClosedNfseIssuer, type NfseIssuerPort } from "./nfse-issuer.port.js";
import { PRIVATE_NFSE_CONTRACTS, privateNfseProfileReady, type PrivateNfseBinding } from "./providers/private/private-nfse.contract.js";

/** Nunca escolhe outro fornecedor após erro. A versão do documento é a autoridade. */
export function createNfseIssuerRegistry(deps: {
  readonly enabled: boolean;
  readonly national: NfseIssuerPort;
  readonly createPrivate: (binding: PrivateNfseBinding) => NfseIssuerPort;
}) {
  return {
    resolve(binding?: PrivateNfseBinding): NfseIssuerPort {
      if (!binding) return deps.national;
      if (!deps.enabled || !binding.active || !binding.tenantId || !binding.issuerSettingId || !binding.credentialSecretRef
        || !privateNfseProfileReady(binding)
        || PRIVATE_NFSE_CONTRACTS[binding.providerCode] !== binding.contractVersion
        || (binding.providerCode === "NFEIO" && !binding.emitterId)) return new ClosedNfseIssuer();
      return deps.createPrivate(Object.freeze({ ...binding }));
    },
  };
}
