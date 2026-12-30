import type { NfseIssueRequest } from "../../nfse-issuer.port.js";
import { PrivateNfseAdapter } from "../private/private-nfse.adapter.js";
import type { PrivateNfseDependencies } from "../private/private-nfse.contract.js";
import { PrivateNfseFailure, privateNfseRateFraction } from "../private/private-nfse.contract.js";
import type { FiscalDocument } from "../../fiscal-document.types.js";
import { validateTaxProfileBeforeNetwork } from "../../../subscription-billing/providers/tax/nfse-route.rules.js";
import { ibsCbsPayloadFor } from "../../../subscription-billing/providers/tax/ibs-cbs.rules.js";

export class FocusNfseIssuer extends PrivateNfseAdapter {
  constructor(deps: PrivateNfseDependencies) { super(deps, "FOCUSNFE"); }
  protected issueBody(input: NfseIssueRequest, value: string, document?: FiscalDocument) {
    const { issuer, recipient: r, service: s } = input;
    if (this.deps.binding.route === "national") {
      const p = this.deps.binding.taxProfile;
      if (!p?.regimeTributario || !p.codigoOpcaoSimplesNacional || !p.regimeEspecialTributacao || !p.tributacaoIss || !s.nationalServiceCode || !/^\d{6}$/.test(s.nationalServiceCode)
        || !document?.dpsNumber || !document.dpsSeries || !/^\d{1,15}$/.test(document.dpsNumber) || !/^\d{1,5}$/.test(document.dpsSeries)) throw new PrivateNfseFailure("private_fiscal_data_incomplete");
      let ibsCbs: ReturnType<typeof ibsCbsPayloadFor>;
      try {
        validateTaxProfileBeforeNetwork({ ...p, nfseRoute: "nacional" }, s.businessDate);
        ibsCbs = ibsCbsPayloadFor({ competenceDate: s.businessDate, regimeTributario: p.regimeTributario, ibsCbs: p.ibsCbs });
      } catch { throw new PrivateNfseFailure("private_fiscal_data_incomplete"); }
      return {
      data_emissao: s.businessDate, data_competencia: s.businessDate,
      serie_dps: document.dpsSeries, numero_dps: document.dpsNumber, emitente_dps: 1,
      cnpj_prestador: issuer.document, [r.documentType === "CPF" ? "cpf_tomador" : "cnpj_tomador"]: r.documentKey,
      codigo_municipio_emissora: issuer.municipalityCode, codigo_municipio_prestacao: s.provisionMunicipalityCode,
      codigo_opcao_simples_nacional: p.codigoOpcaoSimplesNacional, regime_especial_tributacao: p.regimeEspecialTributacao,
      tributacao_iss: p.tributacaoIss, codigo_tributacao_nacional_iss: s.nationalServiceCode,
      descricao_servico: s.description, valor_servico: Number(value),
      ...(ibsCbs ? { ibs_cbs: { cst: ibsCbs.cst, c_class_trib: ibsCbs.cClassTrib, indicador_destinatario: ibsCbs.indicadorDestinatario, finalidade_emissao: ibsCbs.finalidadeEmissao } } : {}),
      };
    }
    const registration = this.deps.binding.taxProfile?.municipalRegistration;
    if (!registration || typeof s.isWithheld !== "boolean") throw new PrivateNfseFailure("private_fiscal_data_incomplete");
    return { data_emissao: s.businessDate,
      prestador: { cnpj: issuer.document, inscricao_municipal: registration, codigo_municipio: issuer.municipalityCode },
      tomador: { [r.documentType === "CPF" ? "cpf" : "cnpj"]: r.documentKey, razao_social: r.displayName,
        endereco: { logradouro: r.street, numero: r.number, bairro: r.neighborhood, codigo_municipio: r.ibgeCode, uf: r.state, cep: r.postalCode } },
      servico: { discriminacao: s.description, item_lista_servico: s.municipalServiceCode, valor_servicos: Number(value), aliquota: privateNfseRateFraction(s.ratePercent), iss_retido: s.isWithheld, codigo_municipio: s.provisionMunicipalityCode } };
  }
}
