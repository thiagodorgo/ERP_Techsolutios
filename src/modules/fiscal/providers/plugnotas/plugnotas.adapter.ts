import type { NfseIssueRequest } from "../../nfse-issuer.port.js";
import { PrivateNfseAdapter } from "../private/private-nfse.adapter.js";
import type { PrivateNfseDependencies } from "../private/private-nfse.contract.js";
import { PrivateNfseFailure } from "../private/private-nfse.contract.js";

export class PlugNotasNfseIssuer extends PrivateNfseAdapter {
  constructor(deps: PrivateNfseDependencies) { super(deps, "PLUGNOTAS"); }
  protected issueBody(input: NfseIssueRequest, value: string) {
    const r = input.recipient;
    const profile = this.deps.binding.taxProfile;
    if (!profile?.issTipoTributacao || !profile.issExigibilidade || typeof input.service.isWithheld !== "boolean") throw new PrivateNfseFailure("private_fiscal_data_incomplete");
    return [{ idIntegracao: input.stableKey, prestador: { cpfCnpj: input.issuer.document },
      tomador: { cpfCnpj: r.documentKey, razaoSocial: r.displayName,
        endereco: { logradouro: r.street, numero: r.number, bairro: r.neighborhood, codigoCidade: r.ibgeCode, estado: r.state, cep: r.postalCode } },
      servico: [{ codigo: input.service.municipalServiceCode, discriminacao: input.service.description,
        valor: { servico: Number(value) }, iss: { aliquota: Number(input.service.ratePercent), tipoTributacao: Number(profile.issTipoTributacao), exigibilidade: Number(profile.issExigibilidade), retido: input.service.isWithheld } }] }];
  }
}
