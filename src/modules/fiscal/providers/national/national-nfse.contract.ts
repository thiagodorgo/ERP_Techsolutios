// B-NFSE-NACIONAL · F0 — contrato do Emissor Público Nacional da NFS-e (Sefin Nacional), versão canônica.
//
// Fixa, de forma fail-closed, a versão do contrato (1.02), o namespace único aceito, os limites
// congelados (chave de acesso de 50 caracteres, identificador DPS composto, corpo máximo) e o mapa
// interno de erros. Nenhuma rede, nenhum certificado, nenhuma dependência nova.
//
// MARKER-DE-ENVELOPE: os nomes de elemento das fixtures desta fatia são sintéticos e servem para
// fixar a CASCATA DE VALIDAÇÃO (versão/namespace/limites/erros) — não o leiaute fiscal oficial.
// O NAMESPACE, porém, é o OFICIAL do leiaute nacional v1.02 (targetNamespace de DPS_v1.02.xsd,
// medido no pacote público esquemas-xsd-v1.02-20261208.zip) desde o conserto G2 da junta
// (j1dpsxml-2712): a DPS construída na F2 e as fixtures usam o mesmo namespace validado contra o
// XSD. O plano B-NFSE-NACIONAL §3 veda adivinhar nomes de envelope, códigos de cancelamento e
// canonicalização antes de implementar o adaptador; a reconciliação desses nomes com o
// Swagger/XSD oficial v1.02 acontece no adaptador (F5). O que F0 entrega e é testado aqui é a
// REGRA: v1.02 passa, v1.01/desconhecido falha fechado.

import type { FiscalDocument } from "../../fiscal-document.types.js";
import type { NfseCancelOutcome, NfseStatusResult } from "../../nfse-issuer.port.js";

/** Transição fiscal compartilhada pelo refresh e pela reconciliação do evento nacional. */
export function applyFiscalCancellationStatus(
  document: FiscalDocument,
  providerStatus: NfseStatusResult,
  now: Date,
): FiscalDocument {
  if (document.status !== "CANCELLING") return document;

  // Na NFS-e nacional, só o resultado explícito do evento decide o cancelamento.
  const isNational = document.providerCode === "NATIONAL";

  switch (providerStatus.kind) {
    case "processing": return document;
    case "confirmed":
    case "cancelled":
      if (isNational && providerStatus.kind === "confirmed") return document;
      return { ...document, status: "CANCELLED", cancelledAt: now, updatedAt: now };
    case "cancel_refused": return { ...document, status: "CONFIRMED", cancelFailureCode: providerStatus.code, updatedAt: now };
    case "rejected":
      if (isNational) return document;
      return { ...document, status: "CONFIRMED", cancelFailureCode: providerStatus.code ?? "cancel_refused", updatedAt: now };
    case "other":
      if (isNational) return document;
      return { ...document, failureCode: providerStatus.text, updatedAt: now };
  }
}

/** Aplica um evento de cancelamento nacional já interpretado ao documento original. */
export function applyNationalCancellationEvent(
  document: FiscalDocument,
  event: NfseCancelOutcome,
  now: Date,
): FiscalDocument {
  switch (event.kind) {
    case "accepted": return applyFiscalCancellationStatus(document, { kind: "cancelled" }, now);
    case "rejected": return applyFiscalCancellationStatus(document, { kind: "cancel_refused", code: event.code }, now);
    case "unknown": return applyFiscalCancellationStatus(document, { kind: "processing" }, now);
  }
}

/** Versão canônica do contrato. Âncora de M-NAC-01: rebaixar/aceitar outra versão mata T-NAC-01. */
export const CONTRACT_VERSION = "1.02" as const;

/** Namespace único do contrato v1.02 — OFICIAL do leiaute nacional (targetNamespace de DPS_v1.02.xsd). */
export const NFS_E_NATIONAL_V102_NAMESPACE = "http://www.sped.fazenda.gov.br/nfse" as const;

/** Limites congelados do contrato (plano §3 e §4.1). */
export const NATIONAL_ACCESS_KEY_LENGTH = 50 as const;
export const NATIONAL_MAX_REQUEST_BODY_BYTES = 1_000_000 as const;

/** Tipo/inscrição federal suportada no identificador da DPS. */
export type NationalRegistrationType = "cnpj" | "cpf";

/**
 * Identificador da DPS: composto por município emissor, tipo/inscrição federal, série e número
 * (plano §3). A regra congelada é a
 * composição obrigatória dos quatro componentes, validada por `assertValidDpsIdentifier`.
 */
export type NationalDpsIdentifier = {
  readonly municipalityCode: string;
  readonly registrationType: NationalRegistrationType;
  readonly registration: string;
  readonly series: string;
  readonly number: string;
};

export type NationalContractFailureKind =
  | "unsupported_version"
  | "unknown_namespace"
  | "malformed_dps_identifier"
  | "invalid_access_key"
  | "payload_too_large"
  | "prohibited_xml";

/** Falha do contrato, sempre fail-closed. Carrega `kind` para asserção precisa e código seguro. */
export class NationalContractError extends Error {
  readonly kind: NationalContractFailureKind;

  constructor(kind: NationalContractFailureKind, message: string) {
    super(message);
    this.name = "NationalContractError";
    this.kind = kind;
  }
}

/** Códigos internos estáveis de erro (do ERP, não do emissor). Nunca ecoam XML/segredo. */
export const NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY = "national_issuer_unavailable_for_municipality";
export const NATIONAL_ERROR_CODE_REJECTED = "national_issuer_rejected";
export const NATIONAL_ERROR_CODE_UNKNOWN = "national_issuer_unknown";

/** Catálogo por nome — para conferência nominal (C-01/K-01). */
export const NATIONAL_ERROR_CODES: readonly string[] = [
  NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY,
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
];

export function isKnownContractVersion(version: unknown): version is typeof CONTRACT_VERSION {
  return version === CONTRACT_VERSION;
}

/** Falha fechado para qualquer versão que não seja a canônica (inclusive ausente). */
export function assertContractVersion(version: string | null | undefined): asserts version is typeof CONTRACT_VERSION {
  if (version !== CONTRACT_VERSION) {
    throw new NationalContractError(
      "unsupported_version",
      `contrato nacional: versão "${version ?? ""}" não suportada (esperada "${CONTRACT_VERSION}")`,
    );
  }
}

/** XML com DTD/entidade externa é recusado ANTES de qualquer leitura (parser seguro, sem dependência). */
export function assertXmlFreeOfProhibitedConstructs(xml: string): void {
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new NationalContractError("prohibited_xml", "contrato nacional: DTD/entidade externa proibida");
  }
}

/** Limite de corpo do contrato (plano §4.1 "limite de corpo" / C-06 "corpo excessivo"). */
export function assertPayloadWithinLimit(xml: string): void {
  if (Buffer.byteLength(xml, "utf8") > NATIONAL_MAX_REQUEST_BODY_BYTES) {
    throw new NationalContractError(
      "payload_too_large",
      `contrato nacional: corpo excede ${NATIONAL_MAX_REQUEST_BODY_BYTES} bytes`,
    );
  }
}

/**
 * Devolve a tag de abertura do elemento raiz, pulando prólogo XML e comentários, sem dependência.
 * Não tenta interpretar conteúdo além do atributo de versão e do namespace (escopo de F0).
 */
function rootStartTag(xml: string): string | null {
  let i = 0;
  const len = xml.length;
  while (i < len) {
    if (xml[i] !== "<") {
      i += 1;
      continue;
    }
    if (xml.startsWith("<?", i) || xml.startsWith("<!", i)) {
      const end = xml.indexOf(">", i);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    const end = xml.indexOf(">", i);
    if (end < 0) return null;
    return xml.slice(i, end + 1);
  }
  return null;
}

function attributeOf(startTag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = startTag.match(new RegExp(`\\b${escaped}\\s*=\\s*"([^"]*)"`));
  return match?.[1] ?? null;
}

/** Namespace padrão (`xmlns`) do elemento raiz, ou `null` se ausente. */
export function extractRootNamespace(xml: string): string | null {
  assertXmlFreeOfProhibitedConstructs(xml);
  const tag = rootStartTag(xml);
  if (tag === null) return null;
  return attributeOf(tag, "xmlns");
}

/** Versão declarada no elemento raiz (`versao="..."`), ou `null` se ausente. */
export function readContractVersion(xml: string): string | null {
  assertXmlFreeOfProhibitedConstructs(xml);
  const tag = rootStartTag(xml);
  if (tag === null) return null;
  return attributeOf(tag, "versao");
}

/**
 * Validação única do contrato para um documento fiscal (DPS, NFS-e ou evento): veta XML proibido,
 * corpo excessivo, versão divergente (inclusive 1.01) e namespace desconhecido. É o gate fail-closed
 * que T-NAC-01 exercita nos dois sentidos.
 */
export function assertSupportedContractDocument(xml: string): void {
  assertXmlFreeOfProhibitedConstructs(xml);
  assertPayloadWithinLimit(xml);
  const version = readContractVersion(xml);
  assertContractVersion(version);
  const namespace = extractRootNamespace(xml);
  if (namespace !== NFS_E_NATIONAL_V102_NAMESPACE) {
    throw new NationalContractError(
      "unknown_namespace",
      `contrato nacional: namespace "${namespace ?? ""}" desconhecido (esperado "${NFS_E_NATIONAL_V102_NAMESPACE}")`,
    );
  }
}

/** Chave de acesso nacional: exatos 50 caracteres alfanuméricos (plano §3). */
export function isValidAccessKey(key: unknown): key is string {
  return typeof key === "string" && new RegExp(`^[A-Za-z0-9]{${NATIONAL_ACCESS_KEY_LENGTH}}$`).test(key);
}

export function assertValidAccessKey(key: unknown): asserts key is string {
  if (!isValidAccessKey(key)) {
    throw new NationalContractError(
      "invalid_access_key",
      `contrato nacional: chave de acesso inválida (esperados ${NATIONAL_ACCESS_KEY_LENGTH} caracteres alfanuméricos)`,
    );
  }
}

/**
 * Valida a composição do identificador da DPS: os quatro componentes presentes e coerentes.
 * Nenhum campo pode faltar; não há valor default nem estado "sem a informação" aceito.
 */
export function assertValidDpsIdentifier(id: NationalDpsIdentifier): void {
  const fail = (part: string): never => {
    throw new NationalContractError("malformed_dps_identifier", `contrato nacional: identificador DPS sem ${part} válido`);
  };

  if (typeof id.municipalityCode !== "string" || !/^\d+$/.test(id.municipalityCode)) fail("municipalityCode");
  if (id.registrationType !== "cnpj" && id.registrationType !== "cpf") fail("registrationType");
  if (typeof id.registration !== "string" || !/^\d+$/.test(id.registration) || id.registration.length === 0) {
    fail("registration");
  }
  if (typeof id.series !== "string" || id.series.length === 0 || !/^[A-Za-z0-9]+$/.test(id.series)) fail("series");
  if (typeof id.number !== "string" || !/^\d+$/.test(id.number) || id.number.length === 0) fail("number");
}

// Padrão compartilhado entre a seleção no PostgreSQL e o emissor.
export const NATIONAL_DPS_ID_PATTERN = "^DPS[0-9]{7}(1000[0-9]{11}|2[0-9]{14})[0-9]{20}$";
const nationalDpsIdPattern = new RegExp(NATIONAL_DPS_ID_PATTERN);

export function hasNationalDpsIdentity(document: {
  readonly providerCode?: string | null;
  readonly providerConnectionId?: string | null;
  readonly provider?: string | null;
  readonly providerSource?: string | null;
  readonly providerContractVersion?: string | null;
  readonly dpsId?: string | null;
  readonly dpsSeries?: string | null;
  readonly dpsNumber?: string | null;
}): document is typeof document & { readonly dpsId: string } {
  const { dpsId, dpsSeries, dpsNumber } = document;
  return typeof dpsId === "string" && dpsId.length === 45 && nationalDpsIdPattern.test(dpsId) &&
    dpsId.slice(-15) !== "000000000000000" &&
    (dpsSeries == null || (/^[0-9]{1,5}$/.test(dpsSeries) && dpsSeries.padStart(5, "0") === dpsId.slice(-20, -15))) &&
    (dpsNumber == null || dpsNumber === dpsId.slice(-15).replace(/^0+/, "")) &&
    (document.providerCode == null || document.providerCode === "NATIONAL") &&
    document.providerConnectionId == null && document.provider == null && document.providerSource == null &&
    (document.providerContractVersion == null || document.providerContractVersion === CONTRACT_VERSION);
}

/** Serializa os componentes validados da DPS v1.02 para persistência e futura emissão. */
export function formatNationalDpsIdentifier(id: NationalDpsIdentifier): string {
  assertValidDpsIdentifier(id);
  const { municipalityCode, registrationType, registration, series, number } = id;
  if (!/^\d{7}$/.test(municipalityCode) ||
      registration.length !== (registrationType === "cpf" ? 11 : 14) ||
      !/^\d{1,5}$/.test(series) || !/^[1-9]\d{0,14}$/.test(number)) {
    throw new NationalContractError("malformed_dps_identifier", "contrato nacional: identificação da DPS inválida");
  }
  const type = registrationType === "cpf" ? "1" : "2";
  return `DPS${municipalityCode}${type}${registration.padStart(14, "0")}${series.padStart(5, "0")}${number.padStart(15, "0")}`;
}

/**
 * Rejeição do emissor reduzida a mensagem segura: remove qualquer conteúdo que se pareça com XML
 * ("nenhum XML cru na resposta", plano §4.3) e limita o tamanho. Nunca ecoa o documento recebido.
 */
export function sanitizeRejection(rawMessage: string): string {
  const cleaned = rawMessage.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  const safe = cleaned.length > 0 ? cleaned : "emissor nacional rejeitou o documento";
  return safe.slice(0, 500);
}