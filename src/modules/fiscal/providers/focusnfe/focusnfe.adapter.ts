import type { NfseIssueRequest } from "../../nfse-issuer.port.js";
import { PrivateNfseAdapter } from "../private/private-nfse.adapter.js";
import type { PrivateNfseDependencies } from "../private/private-nfse.contract.js";

export class FocusNfseIssuer extends PrivateNfseAdapter {
  constructor(deps: PrivateNfseDependencies) { super(deps, "FOCUSNFE"); }
  protected issueBody(input: NfseIssueRequest, value: string) {
    const { issuer, recipient: r, service: s } = input;
    if (this.deps.binding.route === "national") return {
      data_emissao: s.businessDate, data_competencia: s.competence,
      cnpj_prestador: issuer.document, cnpj_tomador: r.documentKey,
      codigo_municipio_emissora: issuer.municipalityCode, codigo_municipio_prestacao: s.provisionMunicipalityCode,
      codigo_tributacao_nacional_iss: s.serviceCode, descricao_servico: s.description, valor_servico: value,
    };
    return { data_emissao: s.businessDate,
      prestador: { cnpj: issuer.document, codigo_municipio: issuer.municipalityCode },
      tomador: { [r.documentType === "CPF" ? "cpf" : "cnpj"]: r.documentKey, razao_social: r.displayName,
        endereco: { logradouro: r.street, numero: r.number, bairro: r.neighborhood, codigo_municipio: r.ibgeCode, uf: r.state, cep: r.postalCode } },
      servico: { discriminacao: s.description, item_lista_servico: s.municipalServiceCode, valor_servicos: value, aliquota: s.ratePercent, codigo_municipio: s.provisionMunicipalityCode } };
  }
}
