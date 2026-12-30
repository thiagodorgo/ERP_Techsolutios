import type { NfseIssueRequest } from "../../nfse-issuer.port.js";
import { PrivateNfseAdapter } from "../private/private-nfse.adapter.js";
import type { PrivateNfseDependencies } from "../private/private-nfse.contract.js";

export class NfeIoNfseIssuer extends PrivateNfseAdapter {
  constructor(deps: PrivateNfseDependencies) { super(deps, "NFEIO"); }
  protected issueBody(input: NfseIssueRequest, value: string) {
    const r = input.recipient;
    return { externalId: input.stableKey, cityServiceCode: input.service.municipalServiceCode,
      description: input.service.description, servicesAmount: Number(value),
      borrower: { federalTaxNumber: r.documentKey, name: r.displayName,
        address: { street: r.street, number: r.number, district: r.neighborhood, city: { code: r.ibgeCode, name: r.city }, state: r.state, postalCode: r.postalCode } } };
  }
}
