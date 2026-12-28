import { gunzipSync, gzipSync } from "node:zlib";

import type { NfseCancelOutcome } from "../../nfse-issuer.port.js";
import {
  CONTRACT_VERSION,
  NATIONAL_ACCESS_KEY_STRUCTURE,
  NATIONAL_CANCELLATION_DEFINITIVE_REFUSALS,
  NATIONAL_CANCELLATION_EVENT_TYPE,
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NFS_E_NATIONAL_V102_NAMESPACE,
  assertContractVersion,
  assertPayloadWithinLimit,
  assertSupportedContractDocument,
  assertValidAccessKey,
} from "./national-nfse.contract.js";
import {
  reconcileNationalCancelEvidence,
  type DecodedNationalCancelEvidence,
} from "./national-nfse.cancel-evidence.js";
import type { NationalNfseHttpClient, NationalNfseHttpResult } from "./national-nfse.http-client.js";
import { nationalNfseIssueEnvelope } from "./national-nfse.issue-envelope.js";
import { decodeNationalNfseQuery, type NationalQueryIssuer } from "./national-nfse.query-envelope.js";
import { escapeNationalDpsXmlText } from "./national-nfse.xml.js";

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

export type NationalNfseQueryResult =
  | Confirmation
  | { readonly kind: "unknown"; readonly code: typeof NATIONAL_ERROR_CODE_UNKNOWN };

type IssueConfirmation = Confirmation & { readonly dpsId?: string };
type IssueUnknown =
  | { readonly kind: "unknown"; readonly reason?: undefined; readonly ruleCode?: never }
  | { readonly kind: "unknown"; readonly reason: "reconciliation_required"; readonly ruleCode?: string };

export type NationalNfseIssueResult =
  | Confirmation
  | { readonly kind: "rejected"; readonly code: typeof NATIONAL_ERROR_CODE_REJECTED }
  | (IssueUnknown & { readonly code: typeof NATIONAL_ERROR_CODE_UNKNOWN });

export interface NationalNfseIssueEnvelope {
  encode(dps: PreparedNationalDps): string;
  // Só uma rejeição definitiva do emissor pode ser classificada como rejected.
  decode(response: Extract<NationalNfseHttpResult, { kind: "response" }>, dps: PreparedNationalDps):
    IssueConfirmation | { readonly kind: "rejected" } | IssueUnknown;
  // A F0 verifica a abertura da raiz. O verificador confere o documento inteiro e o vínculo com a DPS.
  verifyConfirmation(dps: PreparedNationalDps, confirmation: IssueConfirmation): boolean;
}

const UNKNOWN = Object.freeze({ kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN });
const REJECTED = Object.freeze({ kind: "rejected", code: NATIONAL_ERROR_CODE_REJECTED });

// ---------------------------------------------------------------------------
// F3 · evento de cancelamento v1.02 — leitor estrito e envelope oficial.
// Fontes congeladas ANTES do código (plano :94, crítica crity5b-2812 O-1):
// - Swagger Sefin Nacional Ambiente 2 v1.02, snapshot público versionado Fm-s/open-nfse
//   commit 8726d2cbc06596b44a0ec29c82c2b3190814db05 (specs/sefin-nacional-v2.openapi.json):
//   Eventos_Post (201 EventosPostResponseSucesso {tipoAmbiente, versaoAplicativo,
//   dataHoraProcessamento, eventoXmlGZipB64}; 400 ResponseErro {…, erro{codigo}}),
//   Eventos_Get (200 mesmo envelope de sucesso; 404 ResponseErro) e EventosPostRequest
//   {pedidoRegistroEventoXmlGZipB64}.
// - GOV.BR Anexo II v1.02 de 08/12/2026: LEIAUTE EVENTO_PED.REG.EVENTO linhas 2–28,
//   TIPO EVENTOS linha 2 (101101, autor = Emite, assinatura obrigatória, evento único) e
//   RN EVENTO_PED.REG.EVENTO linhas 32–36/41 (recusas definitivas) — nacional-nfse.contract.ts.
// O leitor XML abaixo é o MESMO leitor estrito de national-nfse.fiscal-xml.ts (privado naquele
// módulo; o PERMITIDO da F3 cobre apenas adapter/contract/http-client/porta — cópia com fonte).
// ---------------------------------------------------------------------------

const XML_SIGNATURE_NAMESPACE = "http://www.w3.org/2000/09/xmldsig#";
const SINGLE_LINE_TEXT = /^[^\u0000-\u001F\u007F]+$/u;

type XmlElement = {
  name: string;
  namespace: string;
  attributes: Map<string, string>;
  namespaces: ReadonlyMap<string, string>;
  children: XmlElement[];
  text: string;
};

function invalidEventXml(): never {
  throw new Error("NATIONAL_EVENT_XML_INVALID");
}

const XML_ENTITIES = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
]);

function decodeXmlText(value: string): string {
  return value.replace(/&(?:([^&;<\s]+);)?/g, (_match, entity: string | undefined) => {
    if (!entity) return invalidEventXml();
    const predefined = XML_ENTITIES.get(entity);
    if (predefined !== undefined) return predefined;

    const reference = /^#(?:(\d+)|x([\da-fA-F]+))$/.exec(entity);
    if (!reference) return invalidEventXml();
    const codePoint = reference[1] ? Number(reference[1]) : Number.parseInt(reference[2], 16);
    if (codePoint === 9 || codePoint === 10 || codePoint === 13 ||
        (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
        (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
        (codePoint >= 0x10000 && codePoint <= 0x10ffff)) {
      return String.fromCodePoint(codePoint);
    }
    return invalidEventXml();
  });
}

function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const attribute = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  while (attribute.lastIndex < source.length) {
    const offset = attribute.lastIndex;
    const match = attribute.exec(source);
    if (!match) {
      if (source.slice(offset).trim()) return invalidEventXml();
      break;
    }
    if (attributes.has(match[1])) return invalidEventXml();
    attributes.set(match[1], decodeXmlText(match[2] ?? match[3]));
  }
  return attributes;
}

/** Lê a estrutura do documento dentro do limite do contrato, sem resolver DTDs ou entidades externas. */
function readXmlRoot(xml: string): XmlElement {
  const token = /<!--([\s\S]*?)-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/?[A-Za-z_][\w.:-]*(?:[^<>"']|"[^"<]*"|'[^'<]*')*>|[^<]+/y;
  const tag = /^<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)([\s\S]*?)(\/?)>$/;
  const stack: { qualifiedName: string; element: XmlElement; namespaces: Map<string, string> }[] = [];
  let root: XmlElement | undefined;
  while (token.lastIndex < xml.length) {
    const match = token.exec(xml);
    if (!match) return invalidEventXml();
    const [raw, comment, cdata] = match;
    const parent = stack.at(-1);

    if (comment !== undefined || raw.startsWith("<?")) continue;
    if (cdata !== undefined || !raw.startsWith("<")) {
      if (parent) parent.element.text += cdata ?? decodeXmlText(raw);
      else if (cdata !== undefined || raw.trim()) return invalidEventXml();
      continue;
    }

    const parts = tag.exec(raw);
    if (!parts) return invalidEventXml();
    const [, closing, qualifiedName, attributeSource, selfClosing] = parts;
    if (closing) {
      if (attributeSource.trim() || selfClosing || stack.pop()?.qualifiedName !== qualifiedName) return invalidEventXml();
      continue;
    }

    const attributes = readAttributes(attributeSource);
    let namespaces = parent?.namespaces ?? new Map<string, string>();
    for (const [name, value] of attributes) {
      if (name === "xmlns" || name.startsWith("xmlns:")) {
        if (namespaces === parent?.namespaces) namespaces = new Map(namespaces);
        namespaces.set(name === "xmlns" ? "" : name.slice(6), value);
      }
    }
    const [prefix, localName] = qualifiedName.split(":");
    const namespace = namespaces.get(localName ? prefix : "");
    if (localName && !namespace) return invalidEventXml();
    const element: XmlElement = {
      name: localName ?? prefix, namespace: namespace ?? "", attributes, namespaces, children: [], text: "",
    };
    if (parent) parent.element.children.push(element);
    else if (root) return invalidEventXml();
    else root = element;
    if (!selfClosing) stack.push({ qualifiedName, element, namespaces });
  }
  if (!root || stack.length !== 0) return invalidEventXml();
  return root;
}

function child(parent: XmlElement, name: string, namespace: string = NFS_E_NATIONAL_V102_NAMESPACE): XmlElement | undefined {
  const matches = parent.children.filter((node) => node.name === name);
  const [element] = matches;
  if (matches.length > 1 || (element && element.namespace !== namespace)) return invalidEventXml();
  return element;
}

function requiredChild(parent: XmlElement, name: string, namespace?: string): XmlElement {
  return child(parent, name, namespace) ?? invalidEventXml();
}

function optionalText(parent: XmlElement, name: string, namespace?: string): string | null {
  const element = child(parent, name, namespace);
  if (!element) return null;
  const text = element.text.trim();
  if (!text || element.children.length) return invalidEventXml();
  return text;
}

function requiredText(parent: XmlElement, name: string, namespace?: string): string {
  return optionalText(parent, name, namespace) ?? invalidEventXml();
}

function assertSignatureContent(signature: XmlElement): void {
  requiredText(signature, "SignatureValue", XML_SIGNATURE_NAMESPACE);
  const signedInfo = requiredChild(signature, "SignedInfo", XML_SIGNATURE_NAMESPACE);
  const references = signedInfo.children.filter(
    (node) => node.name === "Reference" && node.namespace === XML_SIGNATURE_NAMESPACE,
  );
  if (!references.length) return invalidEventXml();
  for (const reference of references) requiredText(reference, "DigestValue", XML_SIGNATURE_NAMESPACE);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

// Mesmo leitor de chaves JSON únicas de national-nfse.issue-envelope.ts (privado naquele módulo):
// chave duplicada (inclusive via escape Unicode) é resposta ambígua → unknown.
function parseUniqueJson(body: string): unknown {
  const value: unknown = JSON.parse(body);
  const objectKeys: Set<string>[] = [];
  for (const [token] of body.matchAll(/"(?:[^"\\]|\\[\s\S])*"(?:[ \t\r\n]*:)?|[{}]/g)) {
    if (token === "{") {
      objectKeys.push(new Set());
    } else if (token === "}") {
      objectKeys.pop();
    } else if (token.endsWith(":")) {
      const key: string = JSON.parse(token.slice(0, -1));
      const keys = objectKeys[objectKeys.length - 1];
      if (keys.has(key)) throw new Error("NATIONAL_DUPLICATE_JSON_KEY");
      keys.add(key);
    }
  }
  return value;
}

/** Identidade do emissor original do evento — Anexo II TIPO EVENTOS linha 2: autor = Emite. */
export type NationalCancelIssuer = {
  readonly documentType: "CPF" | "CNPJ";
  readonly documentKey: string;
  readonly environment: "1" | "2";
};

/** Motivo livre do cancelamento (xMotivo, Anexo II LEIAUTE linha 27): 15–255 caracteres, linha única. */
export function isNationalCancellationReason(reason: string): boolean {
  return reason.length >= 15 && reason.length <= 255 && reason === reason.trim() &&
    SINGLE_LINE_TEXT.test(reason);
}

/**
 * Monta o pedido pedRegEvento v1.02 SEM assinatura (Anexo II LEIAUTE linhas 15–27; cMotivo 9
 * "Outros" para o texto livre do ERP). A assinatura XMLDSig é externa — o certificado nunca passa
 * pelo adaptador; o pedido chega assinado em `cancel`.
 */
export function buildNationalCancellationRequest(
  accessKey: string,
  issuer: NationalCancelIssuer,
  reason: string,
  applicationVersion: string,
  at: Date,
): { readonly requestId: string; readonly xml: string } {
  const author = issuer.documentType === "CPF" ? "CPFAutor" : "CNPJAutor";
  const authorFormat = author === "CPFAutor" ? /^[0-9]{11}$/ : /^[0-9]{14}$/;
  if (!NATIONAL_ACCESS_KEY_STRUCTURE.test(accessKey) || !authorFormat.test(issuer.documentKey) ||
      (issuer.environment !== "1" && issuer.environment !== "2") ||
      !isNationalCancellationReason(reason) ||
      !applicationVersion.trim() || applicationVersion.length > 20 || !SINGLE_LINE_TEXT.test(applicationVersion)) {
    throw new Error("NATIONAL_CANCELLATION_INVALID");
  }
  const requestId = "PRE" + accessKey + NATIONAL_CANCELLATION_EVENT_TYPE;
  const eventTime = at.toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const xml = '<pedRegEvento xmlns="' + NFS_E_NATIONAL_V102_NAMESPACE + '" versao="' + CONTRACT_VERSION + '">' +
    '<infPedReg Id="' + requestId + '"><tpAmb>' + issuer.environment + '</tpAmb>' +
    '<verAplic>' + escapeNationalDpsXmlText(applicationVersion) + '</verAplic><dhEvento>' + eventTime + '</dhEvento>' +
    '<' + author + '>' + issuer.documentKey + '</' + author + '><chNFSe>' + accessKey + '</chNFSe>' +
    '<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>9</cMotivo><xMotivo>' +
    escapeNationalDpsXmlText(reason) + '</xMotivo></e101101></infPedReg></pedRegEvento>';
  return { requestId, xml };
}

/** Lê o pedido de cancelamento (LEIAUTE linhas 15–27) validando autor, ambiente, chave e motivo. */
function readCancellationRequest(request: XmlElement, issuer: NationalCancelIssuer) {
  if (request.name !== "pedRegEvento" || request.namespace !== NFS_E_NATIONAL_V102_NAMESPACE ||
      request.children.length !== 2) return invalidEventXml();
  assertContractVersion(request.attributes.get("versao"));
  const [info, signature] = request.children;
  if (info !== requiredChild(request, "infPedReg") ||
      signature !== requiredChild(request, "Signature", XML_SIGNATURE_NAMESPACE)) return invalidEventXml();
  assertSignatureContent(signature);
  const author = issuer.documentType === "CPF" ? "CPFAutor" : "CNPJAutor";
  const otherAuthor = author === "CPFAutor" ? "CNPJAutor" : "CPFAutor";
  const cancellation = requiredChild(info, "e" + NATIONAL_CANCELLATION_EVENT_TYPE);
  // cMotivo: enum oficial {1 Erro na Emissão, 2 Serviço não Prestado, 9 Outros} (LEIAUTE linha 26).
  if (requiredText(info, author) !== issuer.documentKey || child(info, otherAuthor) ||
      requiredText(info, "tpAmb") !== issuer.environment ||
      info.children.length !== 6 || cancellation.children.length !== 3 ||
      !["1", "2", "9"].includes(requiredText(cancellation, "cMotivo")) ||
      requiredText(cancellation, "xDesc") !== "Cancelamento de NFS-e") return invalidEventXml();
  const accessKey = requiredText(info, "chNFSe");
  const requestId = info.attributes.get("Id");
  const reason = requiredText(cancellation, "xMotivo");
  if (!requestId || requestId !== "PRE" + accessKey + NATIONAL_CANCELLATION_EVENT_TYPE ||
      reason.length < 15 || reason.length > 255 ||
      !requiredText(info, "verAplic") || !Number.isFinite(Date.parse(requiredText(info, "dhEvento")))) {
    return invalidEventXml();
  }
  return { accessKey, requestId, reason };
}

/** Valida o pedido assinado ANTES de qualquer contato: chave, emissor original, motivo e leiaute. */
function assertNationalCancellationRequest(
  xml: string,
  accessKey: string,
  issuer: NationalCancelIssuer,
  reason: string,
): void {
  if (!NATIONAL_ACCESS_KEY_STRUCTURE.test(accessKey) || !isNationalCancellationReason(reason)) {
    return invalidEventXml();
  }
  assertSupportedContractDocument(xml);
  const request = readCancellationRequest(readXmlRoot(xml), issuer);
  if (request.accessKey !== accessKey || request.reason !== reason) return invalidEventXml();
}

/**
 * Lê o evento registrado (LEIAUTE linhas 2–15) e devolve a evidência decodificada para a política
 * pura. Só existe evento REGISTRADO aceito — recusa nunca gera evento (vem do ResponseErro do POST).
 */
function readNationalCancellationEvent(
  bytes: Uint8Array,
  issuer: NationalCancelIssuer,
  expectedReason?: string,
): Extract<DecodedNationalCancelEvidence, { kind: "accepted" }> {
  if (bytes.byteLength > NATIONAL_MAX_REQUEST_BODY_BYTES) return invalidEventXml();
  const xml = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  assertSupportedContractDocument(xml);
  const root = readXmlRoot(xml);
  if (root.name !== "evento" || root.namespace !== NFS_E_NATIONAL_V102_NAMESPACE ||
      root.children.length !== 2) return invalidEventXml();
  assertContractVersion(root.attributes.get("versao"));
  const [info, signature] = root.children;
  if (info !== requiredChild(root, "infEvento") ||
      signature !== requiredChild(root, "Signature", XML_SIGNATURE_NAMESPACE)) return invalidEventXml();
  assertSignatureContent(signature);
  const eventId = info.attributes.get("Id");
  const sequence = requiredText(info, "nSeqEvento");
  const request = readCancellationRequest(requiredChild(info, "pedRegEvento"), issuer);
  if (!eventId || (expectedReason !== undefined && request.reason !== expectedReason) ||
      !requiredText(info, "verAplic") ||
      !/^[1-9][0-9]*$/.test(requiredText(info, "nDFSe")) ||
      !/^[12]$/.test(requiredText(info, "ambGer")) ||
      !Number.isFinite(Date.parse(requiredText(info, "dhProc")))) return invalidEventXml();
  return {
    kind: "accepted", eventType: NATIONAL_CANCELLATION_EVENT_TYPE, eventId, sequence,
    accessKey: request.accessKey, requestId: request.requestId,
  };
}

/**
 * Decodifica o envelope JSON oficial (EventosPostResponseSucesso / ResponseErro). A DECISÃO de
 * aceite é SEMPRE da política pura reconcileNationalCancelEvidence — o decodificador só produz a
 * evidência correlacionada com o emissor original; sem evento reconhecido, unknown (CANCELLING).
 */
function decodeNationalCancellation(
  response: NationalNfseHttpResult | undefined,
  successStatus: 200 | 201,
  accessKey: string,
  issuer: NationalCancelIssuer,
  expectedReason?: string,
): NfseCancelOutcome {
  if (response?.kind !== "response" ||
      (response.status !== successStatus && !(successStatus === 201 && response.status === 400))) {
    return { kind: "unknown" };
  }
  const body = asRecord(parseUniqueJson(response.body));
  if (!body || body.tipoAmbiente !== Number(issuer.environment) ||
      typeof body.versaoAplicativo !== "string" || !body.versaoAplicativo.trim() ||
      typeof body.dataHoraProcessamento !== "string" ||
      !Number.isFinite(Date.parse(body.dataHoraProcessamento))) return { kind: "unknown" };
  if (response.status === 400) {
    const code = asRecord(body.erro)?.codigo;
    return !("eventoXmlGZipB64" in body) && typeof code === "string" &&
      NATIONAL_CANCELLATION_DEFINITIVE_REFUSALS.includes(code)
      ? { kind: "rejected", code }
      : { kind: "unknown" };
  }
  const compressedXml = body.eventoXmlGZipB64;
  if (typeof compressedXml !== "string" || !compressedXml || "erro" in body) return { kind: "unknown" };
  const compressed = Buffer.from(compressedXml, "base64");
  if (compressed.toString("base64") !== compressedXml) return { kind: "unknown" };
  const bytes = gunzipSync(compressed, { maxOutputLength: NATIONAL_MAX_REQUEST_BODY_BYTES });
  const evidence = readNationalCancellationEvent(bytes, issuer, expectedReason);
  return reconcileNationalCancelEvidence(accessKey, [evidence]) === "accepted"
    ? { kind: "accepted", providerEventId: evidence.eventId }
    : { kind: "unknown" };
}

export class NationalNfseAdapter {
  constructor(
    private readonly client: Pick<NationalNfseHttpClient, "issue"> &
      Partial<Pick<NationalNfseHttpClient, "lookupByAccessKey" | "cancel" | "lookupCancellationEvent">>,
    private readonly envelope: NationalNfseIssueEnvelope = nationalNfseIssueEnvelope,
  ) {}

  async issue(dps: PreparedNationalDps): Promise<NationalNfseIssueResult> {
    try {
      assertSupportedContractDocument(dps.xml);
      const response = await this.client.issue(this.envelope.encode(dps));
      if (response.kind === "unknown" || !response.body.trim()) return UNKNOWN;

      const result = this.envelope.decode(response, dps);
      if (result.kind === "unknown") return { ...result, code: NATIONAL_ERROR_CODE_UNKNOWN };
      if (result.kind === "rejected") return REJECTED;
      if (response.status < 200 || response.status >= 300) return UNKNOWN;

      const { accessKey, number, xml } = result;
      assertValidAccessKey(accessKey);
      if (typeof number !== "string" || !number.trim() || typeof xml !== "string") return UNKNOWN;
      assertSupportedContractDocument(xml);

      const confirmation: Confirmation = { kind: "confirmed", accessKey, number, xml };
      return this.envelope.verifyConfirmation(dps, result) === true ? confirmation : UNKNOWN;
    } catch {
      // A emissão pode ter ocorrido. O chamador deve reconciliar a DPS antes de qualquer reenvio.
      return UNKNOWN;
    }
  }

  /**
   * POST /nfse/{chaveAcesso}/eventos (Eventos_Post, Swagger v1.02): cancela com o pedido assinado
   * pelo emissor original. Aceite SOMENTE pelo evento oficial correlacionado (EVT+chave+101101+001,
   * decidido pela política pura); recusa definitiva (Anexo II RN linhas 32–36/41) devolve apenas o
   * código oficial; todo o resto permanece recuperável (unknown). O adaptador NÃO altera estado —
   * quem aplica é a FSM fiscal (applyNationalCancellationEvent), fora da transação de rede.
   */
  async cancel(
    accessKey: string,
    issuer: NationalCancelIssuer,
    reason: string,
    signedXml: string,
  ): Promise<NfseCancelOutcome> {
    try {
      // O pedido é validado ANTES de qualquer contato: inválido não toca a rede.
      assertNationalCancellationRequest(signedXml, accessKey, issuer, reason);
      const body = JSON.stringify({ pedidoRegistroEventoXmlGZipB64: gzipSync(signedXml).toString("base64") });
      assertPayloadWithinLimit(body);
      const response = await this.client.cancel?.(accessKey, body);
      return decodeNationalCancellation(response, 201, accessKey, issuer, reason);
    } catch {
      // Pedido inválido ou resposta ambígua: o cancelamento pode ter ocorrido; reconciliar pelo GET.
      return { kind: "unknown" };
    }
  }

  /**
   * GET /nfse/{chaveAcesso}/eventos/101101/1 (Eventos_Get, Swagger v1.02): reconcilia o
   * cancelamento SEM repetir o POST. Ausência oficial (404) ou evento não reconhecido conservam a
   * incerteza (unknown → CANCELLING), como a evidência pura: ausência conserva incerteza.
   */
  async queryCancellation(accessKey: string, issuer: NationalCancelIssuer): Promise<NfseCancelOutcome> {
    try {
      if (!NATIONAL_ACCESS_KEY_STRUCTURE.test(accessKey)) return { kind: "unknown" };
      const response = await this.client.lookupCancellationEvent?.(accessKey);
      return decodeNationalCancellation(response, 200, accessKey, issuer);
    } catch {
      return { kind: "unknown" };
    }
  }

  /** Recupera o documento fiscal. O estado de cancelamento é conciliado por `queryCancellation`. */
  async query(accessKey: string, originalIssuer: NationalQueryIssuer): Promise<NationalNfseQueryResult> {
    try {
      assertValidAccessKey(accessKey);
      const response = await this.client.lookupByAccessKey?.(accessKey);
      if (response?.kind !== "response" || response.status !== 200) return UNKNOWN;

      const confirmation = decodeNationalNfseQuery(response.body, originalIssuer);
      if (!confirmation || confirmation.accessKey !== accessKey) return UNKNOWN;
      return confirmation;
    } catch {
      return UNKNOWN;
    }
  }
}
