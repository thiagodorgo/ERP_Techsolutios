// B-NFSE-NACIONAL · F2 — builder local da DPS v1.02 (função pura, sem chamada ao emissor).
//
// Leiaute medido no XSD OFICIAL v1.02 do Padrão Nacional da NFS-e ("esquemas-xsd-v1.02-20261208.zip",
// documentação pública gov.br/nfse, publicado em 2026-12-08): DPS_v1.02.xsd (raiz DPS, tipo TCDPS),
// tiposComplexos_v1.02.xsd (TCInfDPS, TCInfoPrestador, TCRegTrib, TCInfoPessoa, TCEndereco, TCEnderNac,
// TCServ, TCLocPrest, TCCServ, TCInfoValores, TCVServPrest) e tiposSimples_v1.02.xsd (TSIdDPS, TVerNFSe,
// TSTipoAmbiente, TSDateTimeUTC, TSVerAplic, TSSerieDPS, TSNumDPS, TSData, TSCodMunIBGE, TSCodTribNac,
// TSCEP, TSCPF, TSCNPJ, TSInscMun, TSNomeRazaoSocial, TSLogradouro, TSNumeroEndereco,
// TSComplementoEndereco, TSBairro, TSDesc2000, TSDec15V2, TSOpSimpNac, TSRegimeApuracaoSimpNac,
// TSRegEspTrib, TSRTCFinNFSe, TSRTCIndDest). As facets abaixo são transcritas desses tipos.
//
// NAMESPACE: o XSD oficial declara "http://www.sped.fazenda.gov.br/nfse"; o contrato F0 do repositório
// congela "urn:nfse:nacional:v1.02" como marcador e o mandato desta fatia manda PRESERVAR o namespace do
// contrato (o arquivo do contrato está fora do PERMITIDO). A reconciliação do namespace fica registrada
// no diário do bloco (## REGISTRO PENDENTE) — nomes, ordem e facets já são os oficiais v1.02.
//
// Dinheiro: valores monetários viajam e saem como STRING decimal; nenhuma conversão para binário de
// ponto flutuante é usada neste módulo (vServ é derivado de centavos por aritmética de string).
import {
  assertSupportedContractDocument,
  assertValidDpsIdentifier,
  CONTRACT_VERSION,
  formatNationalDpsIdentifier,
  NationalContractError,
  NFS_E_NATIONAL_V102_NAMESPACE,
  type NationalDpsIdentifier,
} from "./national-nfse.contract.js";

/** Falha de dado inconsistente recebido pelo builder. `field` nomeia o campo no vocabulário do XSD. */
export class NationalDpsXmlError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "NationalDpsXmlError";
    this.field = field;
  }
}

/** Identificação nacional persistida (F1): componentes + o `dpsId` reservado que eles compõem. */
export type NationalDpsReservedIdentification = NationalDpsIdentifier & { readonly dpsId: string };

/** Endereço nacional (TCEndereco + TCEnderNac do XSD v1.02). */
export type NationalDpsAddress = {
  readonly street: string;
  readonly number: string;
  readonly complement?: string;
  readonly neighborhood: string;
  readonly municipalityCode: string;
  readonly postalCode: string;
};

/** Regimes de tributação do prestador (TCRegTrib): resolvidos no servidor, nunca inventados aqui. */
export type NationalDpsTaxRegime = {
  readonly simplesNacional: "1" | "2" | "3";
  readonly simplesApuration?: "1" | "2" | "3";
  readonly specialRegime: "0" | "1" | "2" | "3" | "4" | "5" | "6" | "9";
};

/** Prestador (TCInfoPrestador). O documento TEM de coincidir com a inscrição da identificação reservada. */
export type NationalDpsIssuer = {
  readonly documentType: "CPF" | "CNPJ";
  readonly documentKey: string;
  readonly name?: string;
  readonly municipalRegistration?: string;
  readonly address?: NationalDpsAddress;
  readonly taxRegime: NationalDpsTaxRegime;
};

/** Tomador (TCInfoPessoa). CA-02: tomador existente — nome e endereço são obrigatórios no fluxo ERP. */
export type NationalDpsRecipient = {
  readonly documentType: "CPF" | "CNPJ";
  readonly documentKey: string;
  readonly name: string;
  readonly municipalRegistration?: string;
  readonly address: NationalDpsAddress;
};

/** Serviço prestado (TCServ/TCLocPrest/TCCServ), já resolvido no servidor. */
export type NationalDpsService = {
  readonly provisionMunicipalityCode: string;
  readonly nationalTaxCode: string;
  readonly description: string;
};

/**
 * Entrada do builder: dados fiscais JÁ RESOLVIDOS no servidor (plano §4.1). Nada aqui consulta banco,
 * rede ou configuração; quem chama resolve identificação reservada, ambiente, datas, partes, serviço e o
 * total decimal validado da cobrança (em centavos canônicos, string).
 */
export type NationalDpsBuildInput = {
  readonly identification: NationalDpsReservedIdentification;
  readonly environment: "1" | "2";
  readonly emittedAt: Date;
  readonly applicationVersion: string;
  readonly competenceDate: string;
  readonly issuer: NationalDpsIssuer;
  readonly recipient: NationalDpsRecipient;
  readonly service: NationalDpsService;
  readonly amountCents: string;
};

/** TSEmitenteDPS: a DPS do ERP é emitida pelo prestador (enum 1 do XSD). */
export const DPS_EMITIDO_PELO_PRESTADOR = "1";
/** TSRTCFinNFSe v1.02: o único valor do enum é "0" (NFS-e regular). */
export const DPS_FINALIDADE_REGULAR = "0";
/** TSRTCIndDest: no fluxo ERP o destinatário é o próprio tomador (enum 0 do XSD). */
export const DPS_DESTINATARIO_E_TOMADOR = "0";

// Facets transcritas de tiposSimples_v1.02.xsd (comentário em cada uma nomeia o tipo oficial).
const RE_SERIE_DPS = /^(?:[0-9]{1,4}|[0-8][0-9]{4})$/; // TSSerieDPS
const RE_NUM_DPS = /^[1-9][0-9]{0,14}$/; // TSNumDPS
const RE_COD_MUN_IBGE = /^[0-9]{7}$/; // TSCodMunIBGE
const RE_COD_TRIB_NAC = /^[0-9]{6}$/; // TSCodTribNac
const RE_CEP = /^[0-9]{8}$/; // TSCEP
const RE_CPF = /^[0-9]{11}$/; // TSCPF
const RE_CNPJ = /^[0-9A-Z]{14}$/; // TSCNPJ
const RE_CENTAVOS_CANONICOS = /^(?:0|[1-9][0-9]{0,16})$/; // centavos do ERP -> TSDec15V2
const RE_DATA_UTC =
  /^(?:(?:20(?:[02468][048]|[13579][26])-02-29)|(?:20[0-9][0-9])-(?:(?:(?:0[1-9]|1[0-2])-(?:0[1-9]|1[0-9]|2[0-8]))|(?:(?:0[13578]|1[02])-31)|(?:(?:0[13-9]|1[0-2])-(?:29|30))))$/; // TSData
const RE_DATA_HORA_UTC =
  /^(?:(?:20(?:[02468][048]|[13579][26])-02-29)|(?:20[0-9][0-9])-(?:(?:(?:0[1-9]|1[0-2])-(?:0[1-9]|1[0-9]|2[0-8]))|(?:(?:0[13578]|1[02])-31)|(?:(?:0[13-9]|1[0-2])-(?:29|30))))T(?:2[0-3]|[01][0-9]):[0-5][0-9]:[0-5][0-9](?:[-+](?:0[0-9]|1[01]):00|\+12:00)$/; // TSDateTimeUTC
const RE_TS_STRING = /^[!-ÿ](?:[ -ÿ]*[!-ÿ])?$/; // TSString: sem espacejamento nas bordas, miolo Latin-1
const RE_CARACTERES_PROIBIDOS_XML = /[\u0000-\u001F\u007F]/; // XML 1.0: caracteres de controle ilegais
const RE_PROIBIDOS_EXCETO_DESCRICAO = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/; // descrição admite \t \n \r (TSStringComQuebraDeLinha)

function fail(field: string, message: string): never {
  throw new NationalDpsXmlError(field, `dps v1.02: ${field}: ${message}`);
}

/** Escapa os cinco caracteres XML em textos e atributos (& < > " '). */
export function escapeNationalDpsXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function assertEnumField(field: string, value: string, allowed: readonly string[]): string {
  if (typeof value !== "string" || !allowed.includes(value)) {
    fail(field, `valor fora do enum do XSD v1.02 (permitidos: ${allowed.join(" | ")})`);
  }
  return value;
}

function assertPatternField(field: string, value: string, pattern: RegExp, facet: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail(field, `viola a facet ${facet} do XSD v1.02`);
  }
  return value;
}

function assertTsStringField(field: string, value: string, max: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max) {
    fail(field, `comprimento fora de 1..${max} do XSD v1.02`);
  }
  if (RE_CARACTERES_PROIBIDOS_XML.test(value) || !RE_TS_STRING.test(value)) {
    fail(field, "TSString: sem espacejamento nas bordas, sem controle e sem caracteres fora da faixa Latin-1");
  }
  return value;
}

function assertNameField(field: string, value: string, max: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max) {
    fail(field, `comprimento fora de 1..${max} do XSD v1.02`);
  }
  if (RE_CARACTERES_PROIBIDOS_XML.test(value)) {
    fail(field, "caracteres de controle não são aceitos");
  }
  return value;
}

function assertDescriptionField(field: string, value: string, max: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > max) {
    fail(field, `comprimento fora de 1..${max} do XSD v1.02`);
  }
  if (RE_PROIBIDOS_EXCETO_DESCRICAO.test(value)) {
    fail(field, "caracteres de controle ilegais em XML (tab e quebra de linha são admitidos)");
  }
  if (!/\S/.test(value)) {
    fail(field, "exige ao menos um caractere não-espaço (pattern da TSDesc2000)");
  }
  return value;
}

function assertDateField(field: string, value: string): string {
  return assertPatternField(field, value, RE_DATA_UTC, "TSData (AAAA-MM-DD, ano 20xx, calendário válido)");
}

/** dhEmi no formato UTC oficial (TSDateTimeUTC): fuso sempre +00:00, determinístico a partir da data. */
function formatUtcDateTimeField(field: string, date: Date): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    fail(field, "requer uma data válida");
  }
  const two = (value: number): string => String(value).padStart(2, "0");
  const formatted = `${String(date.getUTCFullYear()).padStart(4, "0")}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`
    + `T${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}+00:00`;
  return assertPatternField(field, formatted, RE_DATA_HORA_UTC, "TSDateTimeUTC (AAAA-MM-DDThh:mm:ss+00:00, ano 20xx)");
}

/**
 * Total da cobrança (centavos canônicos, string) -> valor monetário decimal TSDec15V2, sempre com
 * dois decimais. Aritmética de string, sem ponto flutuante: dinheiro não passa por binário.
 */
export function formatNationalDpsDecimalAmount(amountCents: string): string {
  if (typeof amountCents !== "string" || !RE_CENTAVOS_CANONICOS.test(amountCents)) {
    fail("amountCents", "requer centavos canônicos (0 ou [1-9][0-9]{0,16}) para compor o vServ TSDec15V2");
  }
  const padded = amountCents.padStart(3, "0");
  const integerPart = padded.slice(0, -2).replace(/^0+(?=[0-9])/, "");
  const decimalPart = padded.slice(-2);
  if (!/^[0-9]{1,15}$/.test(integerPart)) {
    fail("amountCents", "a parte inteira do vServ excede 15 dígitos (TSDec15V2)");
  }
  return `${integerPart}.${decimalPart}`;
}

/**
 * Reusa as validações da fonte do contrato (assertValidDpsIdentifier/formatNationalDpsIdentifier,
 * national-nfse.contract.ts:186-211) e REJEITA identificação divergente: o identificador recomposto
 * a partir dos componentes tem de ser o mesmo `dpsId` persistido na reserva (F1).
 */
export function assertNationalDpsReservedIdentification(
  identification: NationalDpsReservedIdentification,
): NationalDpsIdentifier {
  if (!identification || typeof identification !== "object") {
    fail("infDPS.Id", "requer a identificação nacional reservada");
  }
  const { dpsId, ...components } = identification;
  assertValidDpsIdentifier(components);
  if (typeof dpsId !== "string" || formatNationalDpsIdentifier(components) !== dpsId) {
    throw new NationalContractError(
      "malformed_dps_identifier",
      "contrato nacional: identificação DPS divergente da reserva persistida",
    );
  }
  return components;
}

function textElement(tag: string, value: string): string[] {
  return [`<${tag}>${escapeNationalDpsXmlText(value)}</${tag}>`];
}

function element(tag: string, children: readonly string[], attributes = ""): string[] {
  const suffix = attributes === "" ? "" : ` ${attributes}`;
  return [`<${tag}${suffix}>`, ...children.map((child) => `  ${child}`), `</${tag}>`];
}

function partyDocumentElements(prefix: string, documentType: string, documentKey: string): string[] {
  if (documentType === "CPF") {
    return textElement("CPF", assertPatternField(`${prefix}.CPF`, documentKey, RE_CPF, "TSCPF ([0-9]{11})"));
  }
  if (documentType === "CNPJ") {
    return textElement("CNPJ", assertPatternField(`${prefix}.CNPJ`, documentKey, RE_CNPJ, "TSCNPJ ([0-9A-Z]{14})"));
  }
  return fail(`${prefix}.documentType`, "tipo de inscrição deve ser CPF ou CNPJ no fluxo ERP");
}

/** TCEndereco nacional: endNac (cMun, CEP) seguido de xLgr, nro, xCpl?, xBairro — ordem do XSD. */
function addressElements(prefix: string, address: NationalDpsAddress | undefined, required: boolean): string[] {
  if (!address || typeof address !== "object") {
    if (required) fail(`${prefix}.end`, "endereço nacional é obrigatório");
    return [];
  }
  const cMun = assertPatternField(`${prefix}.end.cMun`, address.municipalityCode, RE_COD_MUN_IBGE, "TSCodMunIBGE ([0-9]{7})");
  const cep = assertPatternField(`${prefix}.end.CEP`, address.postalCode, RE_CEP, "TSCEP ([0-9]{8})");
  const xLgr = assertTsStringField(`${prefix}.end.xLgr`, address.street, 255);
  const nro = assertTsStringField(`${prefix}.end.nro`, address.number, 60);
  const xBairro = assertTsStringField(`${prefix}.end.xBairro`, address.neighborhood, 60);
  const xCpl = address.complement === undefined
    ? []
    : textElement("xCpl", assertTsStringField(`${prefix}.end.xCpl`, address.complement, 156));
  return element("end", [
    ...element("endNac", [...textElement("cMun", cMun), ...textElement("CEP", cep)]),
    ...textElement("xLgr", xLgr),
    ...textElement("nro", nro),
    ...xCpl,
    ...textElement("xBairro", xBairro),
  ]);
}

/** TCInfoPrestador: (CNPJ|CPF), IM?, xNome?, end?, regTrib — ordem do XSD v1.02. */
function issuerElements(issuer: NationalDpsIssuer): string[] {
  const regime = issuer.taxRegime;
  if (!regime || typeof regime !== "object") {
    fail("prest.regTrib", "requer os regimes de tributação do prestador resolvidos no servidor");
  }
  return element("prest", [
    ...partyDocumentElements("prest", issuer.documentType, issuer.documentKey),
    ...(issuer.municipalRegistration === undefined
      ? []
      : textElement("IM", assertNameField("prest.IM", issuer.municipalRegistration, 15))),
    ...(issuer.name === undefined ? [] : textElement("xNome", assertNameField("prest.xNome", issuer.name, 300))),
    ...addressElements("prest", issuer.address, false),
    ...element("regTrib", [
      ...textElement("opSimpNac", assertEnumField("opSimpNac", regime.simplesNacional, ["1", "2", "3"])),
      ...(regime.simplesApuration === undefined
        ? []
        : textElement("regApTribSN", assertEnumField("regApTribSN", regime.simplesApuration, ["1", "2", "3"]))),
      ...textElement("regEspTrib", assertEnumField("regEspTrib", regime.specialRegime, ["0", "1", "2", "3", "4", "5", "6", "9"])),
    ]),
  ]);
}

/** TCInfoPessoa do tomador: (CNPJ|CPF), IM?, xNome, end — nome e endereço obrigatórios no fluxo ERP. */
function recipientElements(recipient: NationalDpsRecipient): string[] {
  if (!recipient || typeof recipient !== "object") {
    fail("toma", "requer o tomador");
  }
  return element("toma", [
    ...partyDocumentElements("toma", recipient.documentType, recipient.documentKey),
    ...(recipient.municipalRegistration === undefined
      ? []
      : textElement("IM", assertNameField("toma.IM", recipient.municipalRegistration, 15))),
    ...textElement("xNome", assertNameField("toma.xNome", recipient.name, 300)),
    ...addressElements("toma", recipient.address, true),
  ]);
}

/** TCServ: locPrest, cServ (cTribNac, xDescServ) — grupos opcionais sem fonte resolvida não são emitidos. */
function serviceElements(service: NationalDpsService): string[] {
  if (!service || typeof service !== "object") {
    fail("serv", "requer o serviço prestado");
  }
  const cLocPrestacao = assertPatternField("cLocPrestacao", service.provisionMunicipalityCode, RE_COD_MUN_IBGE, "TSCodMunIBGE ([0-9]{7})");
  const cTribNac = assertPatternField("cTribNac", service.nationalTaxCode, RE_COD_TRIB_NAC, "TSCodTribNac ([0-9]{6})");
  const xDescServ = assertDescriptionField("xDescServ", service.description, 2000);
  return element("serv", [
    ...element("locPrest", [...textElement("cLocPrestacao", cLocPrestacao)]),
    ...element("cServ", [...textElement("cTribNac", cTribNac), ...textElement("xDescServ", xDescServ)]),
  ]);
}

/** TCInfoValores: vServPrest/vServ com o total decimal validado da cobrança (TSDec15V2). */
function valuesElements(amountCents: string): string[] {
  return element("valores", [
    ...element("vServPrest", [...textElement("vServ", formatNationalDpsDecimalAmount(amountCents))]),
  ]);
}

/**
 * Constrói o XML da DPS v1.02 assinável — função pura e determinística: a mesma entrada produz os
 * mesmos bytes, antes da assinatura e do envio (o mesmo documento fiscal gera a mesma declaração).
 * Sequência TCInfDPS do XSD oficial: tpAmb, dhEmi, verAplic, serie, nDPS, dCompet, tpEmit, finNFSe,
 * cLocEmi, prest, toma, indDest, serv, valores. Grupos opcionais sem fonte resolvida no ERP (subst,
 * dest, interm, IBSCBS, trib, comExt, obra, atvEvento, infoCompl) não são emitidos — o XSD admite a
 * ausência. Nenhuma chamada ao emissor; o portão final é o contrato F0: todo XML gerado passa por
 * assertSupportedContractDocument (versão, namespace, limites e XML proibido).
 */
export function buildNationalDpsXml(input: NationalDpsBuildInput): string {
  if (!input || typeof input !== "object") {
    fail("dps", "requer a entrada resolvida pelo servidor");
  }
  const identification = assertNationalDpsReservedIdentification(input.identification);

  const tpAmb = assertEnumField("tpAmb", input.environment, ["1", "2"]);
  const dhEmi = formatUtcDateTimeField("dhEmi", input.emittedAt);
  const verAplic = assertTsStringField("verAplic", input.applicationVersion, 20);
  const serie = assertPatternField("serie", identification.series, RE_SERIE_DPS, "TSSerieDPS ([0-9]{1,4}|[0-8][0-9]{4})");
  const nDPS = assertPatternField("nDPS", identification.number, RE_NUM_DPS, "TSNumDPS ([1-9][0-9]{0,14})");
  const dCompet = assertDateField("dCompet", input.competenceDate);
  const cLocEmi = assertPatternField("cLocEmi", identification.municipalityCode, RE_COD_MUN_IBGE, "TSCodMunIBGE ([0-9]{7})");

  const issuer = input.issuer;
  if (!issuer || typeof issuer !== "object") {
    fail("prest", "requer o prestador");
  }
  const expectedType = identification.registrationType === "cpf" ? "CPF" : "CNPJ";
  if (issuer.documentType !== expectedType) {
    fail("issuer.documentType", `tipo do emitente divergente da identificação reservada (esperado ${expectedType})`);
  }
  if (issuer.documentKey !== identification.registration) {
    fail("issuer.documentKey", "documento do emitente divergente da inscrição da identificação reservada");
  }

  const infDps = element("infDPS", [
    ...textElement("tpAmb", tpAmb),
    ...textElement("dhEmi", dhEmi),
    ...textElement("verAplic", verAplic),
    ...textElement("serie", serie),
    ...textElement("nDPS", nDPS),
    ...textElement("dCompet", dCompet),
    ...textElement("tpEmit", DPS_EMITIDO_PELO_PRESTADOR),
    ...textElement("finNFSe", DPS_FINALIDADE_REGULAR),
    ...textElement("cLocEmi", cLocEmi),
    ...issuerElements(issuer),
    ...recipientElements(input.recipient),
    ...textElement("indDest", DPS_DESTINATARIO_E_TOMADOR),
    ...serviceElements(input.service),
    ...valuesElements(input.amountCents),
  ], `Id="${escapeNationalDpsXmlText(input.identification.dpsId)}"`);

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    ...element("DPS", [...infDps], `xmlns="${NFS_E_NATIONAL_V102_NAMESPACE}" versao="${CONTRACT_VERSION}"`),
  ].join("\n");
  assertSupportedContractDocument(xml);
  return xml;
}
