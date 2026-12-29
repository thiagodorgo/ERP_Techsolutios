import {
  assertContractVersion,
  assertSupportedContractDocument,
  assertValidAccessKey,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "./national-nfse.contract.js";
import { CANCELLATION_EVENT_TYPE, type DecodedNationalCancelEvidence } from "./national-nfse.cancel-evidence.js";
import type { NationalDpsIssuer } from "./national-nfse.xml.js";

const XML_SIGNATURE_NAMESPACE = "http://www.w3.org/2000/09/xmldsig#";
const NFSE_ID = /^NFS[0-9]{9}[0-9A-Z]{14}([0-9]{13})[0-9]{9}[0-9A-Z]{4}[0-9]$/;
const AUTHORIZED_STATUS = new Set(["100", "102", "103", "107"]);

export type NationalQueryIssuer = Pick<NationalDpsIssuer, "documentType" | "documentKey" | "municipalRegistration">;

export interface NationalFiscalIdentity {
  readonly accessKey: string;
  readonly originalIssuer: NationalQueryIssuer;
}

type NationalDpsEnvironment = "1" | "2";
export type NationalIssueIdentity = {
  readonly accessKey: string;
  readonly dpsId: string;
  readonly environment: NationalDpsEnvironment;
  readonly dpsXml: string;
};

type DanfseAddress = {
  readonly street: string;
  readonly number: string;
  readonly complement: string | null;
  readonly neighborhood: string;
  readonly locality:
    | { readonly municipalityCode: string; readonly state: string | null; readonly postalCode: string }
    | { readonly countryCode: string; readonly city: string; readonly region: string; readonly postalCode: string };
};

type DanfseParty = {
  readonly identification: { readonly type: "CNPJ" | "CPF" | "NIF" | "cNaoNIF"; readonly value: string };
  readonly municipalRegistration: string | null;
  readonly name: string | null;
  readonly address: DanfseAddress | null;
};

export interface NationalNfseFiscalFields {
  readonly accessKey: string;
  readonly number: string;
  readonly issuedAt: string;
  readonly processedAt: string;
  readonly competenceDate: string;
  readonly issuer: DanfseParty;
  readonly recipient: DanfseParty | null;
  readonly service: {
    readonly description: string;
    readonly nationalTaxCode: string;
    readonly municipalTaxCode: string | null;
    readonly nationalTaxDescription: string;
    readonly provisionMunicipalityCode: string | null;
    readonly provisionCountryCode: string | null;
    readonly provisionLocality: string;
  };
  readonly values: { readonly service: string; readonly net: string; readonly totalRetained: string | null };
  readonly iss: { readonly base: string | null; readonly rate: string | null; readonly amount: string | null };
}

type XmlElement = {
  name: string;
  namespace: string;
  attributes: Map<string, string>;
  namespaces: ReadonlyMap<string, string>;
  children: XmlElement[];
  text: string;
};

function invalidXml(): never {
  throw new Error("DANFSE_XML_INVALID");
}

export class NationalIssueCorrelationError extends Error {
  constructor(readonly ruleCode: string) {
    super("NATIONAL_ISSUE_CORRELATION_FAILED");
  }
}

function assertIssueRule(ruleCode: string, satisfied: boolean): void {
  if (!satisfied) throw new NationalIssueCorrelationError(ruleCode);
}

const XML_ENTITIES = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
]);

function decodeXmlText(value: string): string {
  return value.replace(/&(?:([^&;<\s]+);)?/g, (_match, entity: string | undefined) => {
    if (!entity) return invalidXml();
    const predefined = XML_ENTITIES.get(entity);
    if (predefined !== undefined) return predefined;

    const reference = /^#(?:(\d+)|x([\da-fA-F]+))$/.exec(entity);
    if (!reference) return invalidXml();
    const codePoint = reference[1] ? Number(reference[1]) : Number.parseInt(reference[2], 16);
    if (codePoint === 9 || codePoint === 10 || codePoint === 13 ||
        (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
        (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
        (codePoint >= 0x10000 && codePoint <= 0x10ffff)) {
      return String.fromCodePoint(codePoint);
    }
    return invalidXml();
  });
}

function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const attribute = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  while (attribute.lastIndex < source.length) {
    const offset = attribute.lastIndex;
    const match = attribute.exec(source);
    if (!match) {
      if (source.slice(offset).trim()) return invalidXml();
      break;
    }
    if (attributes.has(match[1])) return invalidXml();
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
    if (!match) return invalidXml();
    const [raw, comment, cdata] = match;
    const parent = stack.at(-1);

    if (comment !== undefined || raw.startsWith("<?")) continue;
    if (cdata !== undefined || !raw.startsWith("<")) {
      if (parent) parent.element.text += cdata ?? decodeXmlText(raw);
      else if (cdata !== undefined || raw.trim()) return invalidXml();
      continue;
    }

    const parts = tag.exec(raw);
    if (!parts) return invalidXml();
    const [, closing, qualifiedName, attributeSource, selfClosing] = parts;
    if (closing) {
      if (attributeSource.trim() || selfClosing || stack.pop()?.qualifiedName !== qualifiedName) return invalidXml();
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
    if (localName && !namespace) return invalidXml();
    const element: XmlElement = {
      name: localName ?? prefix, namespace: namespace ?? "", attributes, namespaces, children: [], text: "",
    };
    if (parent) parent.element.children.push(element);
    else if (root) return invalidXml();
    else root = element;
    if (!selfClosing) stack.push({ qualifiedName, element, namespaces });
  }
  if (!root || stack.length !== 0) return invalidXml();
  return root;
}

/** Lê uma NFS-e v1.02 completa para a projeção fiscal e a consulta do emissor. */
function readNationalFiscalXmlRoot(xml: string): XmlElement {
  assertSupportedContractDocument(xml);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(xml)) return invalidXml();
  const root = readXmlRoot(xml);
  if (root.name !== "NFSe" || root.namespace !== NFS_E_NATIONAL_V102_NAMESPACE) return invalidXml();
  assertContractVersion(root.attributes.get("versao"));
  return root;
}

function child(parent: XmlElement, name: string, namespace: string = NFS_E_NATIONAL_V102_NAMESPACE): XmlElement | undefined {
  const matches = parent.children.filter((node) => node.name === name);
  const [element] = matches;
  if (matches.length > 1 || (element && element.namespace !== namespace)) return invalidXml();
  return element;
}

function readDpsEnvironment(dps: XmlElement): NationalDpsEnvironment {
  const environment = fiscalText(dps, "tpAmb");
  return environment === "1" || environment === "2" ? environment : invalidXml();
}

function readNationalDpsXmlRoot(xml: string): XmlElement {
  assertSupportedContractDocument(xml);
  const root = readXmlRoot(xml);
  if (root.name !== "DPS" || root.namespace !== NFS_E_NATIONAL_V102_NAMESPACE) return invalidXml();
  return root;
}

/** Lê a identidade fiscal do pedido sem reconstruir a DPS assinada. */
export function readNationalDpsXmlIdentity(xml: string): { id: string; environment: NationalDpsEnvironment } {
  const dps = requiredChild(readNationalDpsXmlRoot(xml), "infDPS");
  const id = dps.attributes.get("Id");
  if (!id) return invalidXml();
  return { id, environment: readDpsEnvironment(dps) };
}

function requiredChild(parent: XmlElement, name: string, namespace?: string): XmlElement {
  return child(parent, name, namespace) ?? invalidXml();
}

function optionalText(parent: XmlElement, name: string, namespace?: string): string | null {
  const element = child(parent, name, namespace);
  if (!element) return null;
  const text = element.text.trim();
  if (!text || element.children.length) return invalidXml();
  return text;
}

function requiredText(parent: XmlElement, name: string, namespace?: string): string {
  return optionalText(parent, name, namespace) ?? invalidXml();
}

export type NationalCancellationIssuer = Pick<NationalQueryIssuer, "documentType" | "documentKey"> & {
  readonly environment: NationalDpsEnvironment;
};

function readCancellationRequest(request: XmlElement, issuer: NationalCancellationIssuer) {
  if (request.name !== "pedRegEvento" || request.namespace !== NFS_E_NATIONAL_V102_NAMESPACE ||
      request.children.length !== 2) return invalidXml();
  assertContractVersion(request.attributes.get("versao"));
  const [info, signature] = request.children;
  if (info !== requiredChild(request, "infPedReg") ||
      signature !== requiredChild(request, "Signature", XML_SIGNATURE_NAMESPACE)) return invalidXml();
  assertSignatureContent(signature);
  const author = issuer.documentType === "CPF" ? "CPFAutor" : "CNPJAutor";
  const otherAuthor = author === "CPFAutor" ? "CNPJAutor" : "CPFAutor";
  const cancellation = requiredChild(info, "e" + CANCELLATION_EVENT_TYPE);
  if (requiredText(info, author) !== issuer.documentKey || child(info, otherAuthor) ||
      requiredText(info, "tpAmb") !== issuer.environment ||
      info.children.length !== 6 || cancellation.children.length !== 3 ||
      !["1", "2", "9"].includes(requiredText(cancellation, "cMotivo")) ||
      requiredText(cancellation, "xDesc") !== "Cancelamento de NFS-e") return invalidXml();
  const accessKey = requiredText(info, "chNFSe");
  const requestId = info.attributes.get("Id");
  const reason = requiredText(cancellation, "xMotivo");
  if (requestId !== "PRE" + accessKey + CANCELLATION_EVENT_TYPE ||
      reason.length < 15 || reason.length > 255 ||
      !requiredText(info, "verAplic") || !Number.isFinite(Date.parse(requiredText(info, "dhEvento")))) return invalidXml();
  return { accessKey, requestId, reason };
}

export function assertNationalCancellationRequest(
  xml: string, accessKey: string, issuer: NationalCancellationIssuer, reason: string,
): void {
  assertSupportedContractDocument(xml);
  const request = readCancellationRequest(readXmlRoot(xml), issuer);
  if (request.accessKey !== accessKey || request.reason !== reason) return invalidXml();
}

export function readNationalCancellationEvent(
  bytes: Uint8Array, issuer: NationalCancellationIssuer, expectedReason?: string,
): Extract<DecodedNationalCancelEvidence, { kind: "accepted" }> {
  if (bytes.byteLength > NATIONAL_MAX_REQUEST_BODY_BYTES) return invalidXml();
  const xml = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  assertSupportedContractDocument(xml);
  const root = readXmlRoot(xml);
  if (root.name !== "evento" || root.namespace !== NFS_E_NATIONAL_V102_NAMESPACE ||
      root.children.length !== 2) return invalidXml();
  assertContractVersion(root.attributes.get("versao"));
  const [info, signature] = root.children;
  if (info !== requiredChild(root, "infEvento") ||
      signature !== requiredChild(root, "Signature", XML_SIGNATURE_NAMESPACE)) return invalidXml();
  assertSignatureContent(signature);
  const eventId = info.attributes.get("Id");
  const sequence = requiredText(info, "nSeqEvento");
  const request = readCancellationRequest(requiredChild(info, "pedRegEvento"), issuer);
  if (!eventId || (expectedReason !== undefined && request.reason !== expectedReason) ||
      !requiredText(info, "verAplic") ||
      !/^[1-9][0-9]*$/.test(requiredText(info, "nDFSe")) ||
      !/^[12]$/.test(requiredText(info, "ambGer")) ||
      !Number.isFinite(Date.parse(requiredText(info, "dhProc")))) return invalidXml();
  return {
    kind: "accepted", eventType: CANCELLATION_EVENT_TYPE, eventId, sequence,
    accessKey: request.accessKey, requestId: request.requestId,
  };
}

function readAddress(address: XmlElement, locality: DanfseAddress["locality"]): DanfseAddress {
  return {
    street: requiredText(address, "xLgr"),
    number: requiredText(address, "nro"),
    complement: optionalText(address, "xCpl"),
    neighborhood: requiredText(address, "xBairro"),
    locality,
  };
}

// IBGE: os dois primeiros dígitos do código do município identificam a UF.
// https://www.ibge.gov.br/explica/codigos-dos-municipios.php
const IBGE_STATE_BY_PREFIX: Readonly<Record<string, string | undefined>> = {
  "11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO",
  "21": "MA", "22": "PI", "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL", "28": "SE", "29": "BA",
  "31": "MG", "32": "ES", "33": "RJ", "35": "SP",
  "41": "PR", "42": "SC", "43": "RS",
  "50": "MS", "51": "MT", "52": "GO", "53": "DF",
};

function readDomesticLocality(address: XmlElement) {
  const municipalityCode = requiredText(address, "cMun");
  const state = optionalText(address, "UF");
  if (state !== null && IBGE_STATE_BY_PREFIX[municipalityCode.slice(0, 2)] !== state) return invalidXml();

  return { municipalityCode, state, postalCode: requiredText(address, "CEP") };
}

function readRecipientAddress(address: XmlElement): DanfseAddress {
  const domestic = child(address, "endNac");
  const foreign = child(address, "endExt");
  if (domestic && !foreign) return readAddress(address, readDomesticLocality(domestic));
  if (!foreign || domestic) return invalidXml();
  return readAddress(address, {
    countryCode: requiredText(foreign, "cPais"),
    city: requiredText(foreign, "xCidade"),
    region: requiredText(foreign, "xEstProvReg"),
    postalCode: requiredText(foreign, "cEndPost"),
  });
}

function readIdentification(party: XmlElement, types: readonly DanfseParty["identification"]["type"][]) {
  const matches = types.filter((type) => child(party, type));
  if (matches.length !== 1) return invalidXml();
  const [identificationTag] = matches;
  return { type: identificationTag, value: requiredText(party, identificationTag) };
}

function readIssuer(issuer: XmlElement): DanfseParty {
  const address = requiredChild(issuer, "enderNac");
  return {
    identification: readIdentification(issuer, ["CNPJ", "CPF"]),
    municipalRegistration: optionalText(issuer, "IM"),
    name: requiredText(issuer, "xNome"),
    address: readAddress(address, readDomesticLocality(address)),
  };
}

function readRecipient(recipient: XmlElement): DanfseParty {
  const address = child(recipient, "end");
  return {
    identification: readIdentification(recipient, ["CNPJ", "CPF", "NIF", "cNaoNIF"]),
    municipalRegistration: optionalText(recipient, "IM"),
    name: optionalText(recipient, "xNome"),
    address: address ? readRecipientAddress(address) : null,
  };
}

// TSDec15V2 e TSDec1V2 do leiaute nacional; o texto fiscal mantém sua escala original.
const AMOUNT = /^(?:0|[1-9]\d{0,14})(?:\.\d{2})?$/;
const RATE = /^\d(?:\.\d{2})?$/;

function fiscalDecimal(parent: XmlElement, name: string, format = AMOUNT): string | null {
  const value = optionalText(parent, name);
  if (value !== null && !format.test(value)) return invalidXml();
  return value;
}

function fiscalText(parent: XmlElement, name: string): string | undefined {
  const node = child(parent, name);
  return node?.children.length === 0 ? node.text : undefined;
}

function matchesIssuer(party: XmlElement, issuer: NationalQueryIssuer): boolean {
  const documents = party.children.filter((node) => node.name === "CNPJ" || node.name === "CPF");
  if (documents.length !== 1 || documents[0].name !== issuer.documentType) return false;
  const document = fiscalText(party, issuer.documentType);
  const format = issuer.documentType === "CNPJ" ? /^\d{14}$/ : /^\d{11}$/;
  if (!document || !format.test(document) || document !== issuer.documentKey) return false;

  const registration = optionalText(party, "IM") ?? undefined;
  return registration === issuer.municipalRegistration;
}

function assertSignatureContent(signature: XmlElement): void {
  requiredText(signature, "SignatureValue", XML_SIGNATURE_NAMESPACE);
  const signedInfo = requiredChild(signature, "SignedInfo", XML_SIGNATURE_NAMESPACE);
  const references = signedInfo.children.filter(
    (node) => node.name === "Reference" && node.namespace === XML_SIGNATURE_NAMESPACE,
  );
  if (!references.length) return invalidXml();
  for (const reference of references) requiredText(reference, "DigestValue", XML_SIGNATURE_NAMESPACE);
}

function assertNfseIdentity(nfse: XmlElement, id: string, accessKey: string, issuing: boolean): void {
  const identity = NFSE_ID.exec(id);
  const number = fiscalText(nfse, "nNFSe");
  const status = fiscalText(nfse, "cStat");
  if (id !== "NFS" + accessKey || identity?.[0] !== id || !status || !AUTHORIZED_STATUS.has(status)) return invalidXml();
  const matchesNumber = !!number && /^[1-9][0-9]{0,12}$/.test(number) && number.padStart(13, "0") === identity[1];
  if (issuing) assertIssueRule("E1263", matchesNumber);
  else if (!matchesNumber) return invalidXml();
}

function assertExpectedIssuer(issuer: XmlElement, dps: XmlElement, originalIssuer: NationalQueryIssuer): void {
  const provider = child(dps, "prest");
  if (!provider || !matchesIssuer(issuer, originalIssuer) || !matchesIssuer(provider, originalIssuer)) {
    return invalidXml();
  }
}

// O XSD v1.02 (TCDPS) prevê infDPS integral e apenas uma assinatura opcional após ela.
function unsignedDps(root: XmlElement): XmlElement {
  const info = requiredChild(root, "infDPS");
  const [first, signature] = root.children;
  if (first !== info || root.children.length > 2 ||
      (signature && (signature.name !== "Signature" || signature.namespace !== XML_SIGNATURE_NAMESPACE))) {
    return invalidXml();
  }
  return { ...root, children: [info] };
}

function expandedAttributes(element: XmlElement): Map<string, string> {
  const expanded = new Map<string, string>();
  for (const [qualifiedName, value] of element.attributes) {
    if (qualifiedName === "xmlns" || qualifiedName.startsWith("xmlns:")) continue;
    const parts = qualifiedName.split(":");
    const name = parts.at(-1);
    const namespace = parts.length === 1 ? "" : parts[0] === "xml" ?
      "http://www.w3.org/XML/1998/namespace" : element.namespaces.get(parts[0]);
    if (!name || parts.length > 2 || namespace === undefined || (parts.length === 2 && !namespace)) {
      return invalidXml();
    }
    const key = JSON.stringify([namespace, name]);
    if (expanded.has(key)) return invalidXml();
    expanded.set(key, value);
  }
  return expanded;
}

function sameDpsContent(sent: XmlElement, returned: XmlElement): boolean {
  if (sent.name !== returned.name || sent.namespace !== returned.namespace ||
      sent.children.length !== returned.children.length) return false;

  const sentAttributes = expandedAttributes(sent);
  const returnedAttributes = expandedAttributes(returned);
  if (sentAttributes.size !== returnedAttributes.size) return false;
  for (const [name, value] of sentAttributes) {
    if (returnedAttributes.get(name) !== value) return false;
  }

  if (!sent.children.length) return sent.text === returned.text;
  // Em elementos com filhos, apenas a indentação XML pode variar. Folhas conservam o texto integral.
  if (/[^ \t\r\n]/.test(sent.text) || /[^ \t\r\n]/.test(returned.text)) return false;
  return sent.children.every((node, index) => sameDpsContent(node, returned.children[index]));
}

/** A porta de assinatura pode complementar a DPS, preservando os dados da reserva. */
export function assertSignedNationalDps(unsignedXml: string, signedXml: string): void {
  const unsigned = readNationalDpsXmlRoot(unsignedXml);
  const signed = readNationalDpsXmlRoot(signedXml);
  const signature = requiredChild(signed, "Signature", XML_SIGNATURE_NAMESPACE);
  assertSignatureContent(signature);
  if (!sameDpsContent(unsignedDps(unsigned), unsignedDps(signed))) return invalidXml();
}

function assertIssueDpsContent(sent: XmlElement, returned: XmlElement): void {
  const original = requiredChild(sent, "infDPS");
  const embedded = requiredChild(returned, "infDPS");
  const provider = requiredChild(original, "prest");
  const document = readIdentification(provider, ["CNPJ", "CPF"]);
  const municipality = optionalText(original, "cLocEmi") ?? "";
  const series = optionalText(original, "serie") ?? "";
  const number = optionalText(original, "nDPS") ?? "";
  const identifier = "DPS" + municipality + (child(provider, "CPF") ? "1" : "2") +
    document.value.padStart(14, "0") + series.padStart(5, "0") + number.padStart(15, "0");
  assertIssueRule("E0004", /^\d{7}$/.test(municipality) && /^\d{1,5}$/.test(series) &&
    /^\d{1,15}$/.test(number) && original.attributes.get("Id") === identifier);
  for (const field of ["serie", "nDPS", "cLocEmi"]) {
    const value = optionalText(original, field);
    assertIssueRule("E0004", value !== null && value === optionalText(embedded, field));
  }
  const competence = optionalText(original, "dCompet");
  assertIssueRule("E0015", competence !== null && /^\d{4}-\d{2}-\d{2}$/.test(competence) &&
    competence <= requiredText(original, "dhEmi").slice(0, 10) && competence === optionalText(embedded, "dCompet"));
  const recipient = child(original, "toma");
  const returnedRecipient = child(embedded, "toma");
  assertIssueRule("LEIAUTE-151", !!recipient && !!returnedRecipient && sameDpsContent(recipient, returnedRecipient));
  if (!sameDpsContent(sent, returned)) return invalidXml();
}

// Subconjunto correlacionável de TCInfNFSe, TCEmitente, TCEnderecoEmitente e TCValoresNFSe.
// A DPS e a assinatura seguem a validação própria. Campos fora do subconjunto exigem conciliação.
function assertIssueFields(
  element: XmlElement,
  leaves: readonly string[],
  groups: readonly string[],
  attribute?: "Id",
): void {
  const attributes = expandedAttributes(element);
  if (attributes.size !== Number(attribute !== undefined) ||
      (attribute && !element.attributes.has(attribute)) || element.text.trim()) return invalidXml();
  for (const node of element.children) {
    if (child(element, node.name) !== node) return invalidXml();
    if (leaves.includes(node.name)) {
      if (expandedAttributes(node).size || node.children.length || !node.text.trim()) return invalidXml();
    } else if (!groups.includes(node.name)) {
      return invalidXml();
    }
  }
}

function assertRepeatedFields(note: XmlElement, sent: XmlElement, fields: readonly string[]): void {
  for (const field of fields) {
    const value = optionalText(sent, field);
    if (optionalText(note, field) !== value) return invalidXml();
  }
}

function assertIssueIssuer(
  issuer: XmlElement,
  issuerAddress: XmlElement,
  provider: XmlElement,
  document: ReturnType<typeof readIdentification>,
  municipality: string,
): void {
  const identification = readIdentification(issuer, ["CPF", "CNPJ"]);
  if (identification.type !== document.type || identification.value !== document.value ||
      optionalText(issuer, "IM") !== optionalText(provider, "IM") ||
      requiredText(issuerAddress, "cMun") !== municipality) return invalidXml();
  if (optionalText(provider, "xNome") !== null) assertRepeatedFields(issuer, provider, ["xNome"]);
  assertRepeatedFields(issuer, provider, ["fone", "email"]);
  const address = child(provider, "end");
  if (address) {
    assertRepeatedFields(issuerAddress, address, ["xLgr", "nro", "xCpl", "xBairro"]);
    assertRepeatedFields(issuerAddress, requiredChild(address, "endNac"), ["cMun", "CEP"]);
  }
}

// TSIdNFSe e Anexo I, leiaute linha 5 e regra E1263. O mês na chave é o da geração da NFS-e.
// A competência e tpAmb são comprovados pela DPS integral e pelo tipoAmbiente do JSON.
function assertIssueAccessKey(
  accessKey: string,
  nfse: XmlElement,
  dps: XmlElement,
  municipality: string,
  document: ReturnType<typeof readIdentification>,
): void {
  const issuedMonth = /^(20\d\d)-(0[1-9]|1[0-2])-\d{2}T/.exec(requiredText(nfse, "dhProc"));
  const series = requiredText(dps, "serie");
  const isCpf = document.type === "CPF";
  const documentFormat = isCpf ? /^\d{11}$/ : /^[0-9A-Z]{14}$/;
  if (!issuedMonth || !/^\d{1,5}$/.test(series) || !/^\d{7}$/.test(municipality) ||
      !documentFormat.test(document.value)) return invalidXml();
  assertIssueRule("E1263", accessKey.slice(0, 7) === municipality &&
    accessKey[7] === requiredText(nfse, "ambGer") &&
    accessKey[8] === (isCpf ? "1" : "2") &&
    accessKey.slice(9, 23) === document.value.padStart(14, "0") &&
    accessKey.slice(36, 40) === issuedMonth[1].slice(2) + issuedMonth[2] &&
    accessKey.slice(40, 45) === series.padStart(5, "0"));
  // TSIdNFSe: módulo 11 sobre as 49 posições anteriores, com pesos 2 a 9 da direita
  // para a esquerda. A representação numérica alfanumérica usa o código ASCII menos 48.
  let sum = 0;
  for (let position = 48; position >= 0; position--) {
    sum += (accessKey.charCodeAt(position) - 48) * (2 + (48 - position) % 8);
  }
  const remainder = sum % 11;
  assertIssueRule("E1263", accessKey[49] === String(remainder < 2 ? 0 : 11 - remainder));
}

function issueCents(parent: XmlElement | undefined, name: string, format = AMOUNT): bigint | null {
  const value = parent ? fiscalDecimal(parent, name, format) : null;
  if (value === null) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(2, "0"));
}

// Anexo I, regras E1295, E1289, E1506 e E1508. O builder do ERP só envia vServ.
// Descontos e retenções explícitos são comparáveis. Ajustes e benefícios fora desse fluxo exigem conciliação.
function assertIssueValues(values: XmlElement, dps: XmlElement): void {
  const sentValues = requiredChild(dps, "valores");
  const service = issueCents(requiredChild(sentValues, "vServPrest"), "vServ") ?? invalidXml();
  const discounts = child(sentValues, "vDescCondIncond");
  const unconditional = issueCents(discounts, "vDescIncond") ?? 0n;
  const conditional = issueCents(discounts, "vDescCond") ?? 0n;
  const trib = child(sentValues, "trib");
  const local = trib && child(trib, "tribMun");
  const federal = trib && child(trib, "tribFed");
  const taxation = local ? requiredText(local, "tribISSQN") : null;
  const onlyNet = values.children.every((value) => value.name === "vLiq");
  const regime = requiredChild(requiredChild(dps, "prest"), "regTrib");
  // RN 54–57. A mesma condição decide a proibição e a obrigatoriedade dos valores.
  const exemptions = [
    ["E1303", taxation !== null && taxation !== "1"],
    ["E1302", requiredText(regime, "opSimpNac") === "2"],
    ["E1307", requiredText(regime, "regEspTrib") !== "0"],
    ["E1311", !!local && !!child(local, "exigSusp")],
  ] as const;
  for (const [rule, applies] of exemptions) assertIssueRule(rule, !applies || onlyNet);
  const calculatesIss = !exemptions.some(([, applies]) => applies);
  assertIssueFields(values, ["vBC", "pAliqAplic", "vISSQN", "vTotalRet", "vLiq"], []);
  if (child(sentValues, "vAjusteBC") || (local && child(local, "BM")) ||
      (federal && child(federal, "piscofins"))) return invalidXml();

  const base = issueCents(values, "vBC");
  const rate = issueCents(values, "pAliqAplic", RATE);
  const declaredRate = issueCents(local, "pAliq", RATE);
  const iss = issueCents(values, "vISSQN");
  // A apuração exige os três componentes mesmo quando o resultado é zero.
  assertIssueRule("E1295", !calculatesIss || base === service - unconditional);
  assertIssueRule("E1300", rate === null || rate <= 500n);
  assertIssueRule("LEIAUTE-47", !calculatesIss || declaredRate === null || rate === declaredRate);
  const retentionType = local ? requiredText(local, "tpRetISSQN") : "1";
  assertIssueRule("E1506", ["1", "2", "3"].includes(retentionType) && (retentionType === "1" || iss !== null));
  // Alíquota em centésimos de ponto percentual. O resultado fica em centavos, arredondado ao centavo.
  assertIssueRule("E1289", !calculatesIss ||
    (base !== null && rate !== null && iss === (base * rate + 5000n) / 10000n));
  const retained = (issueCents(federal, "vRetCP") ?? 0n) +
    (issueCents(federal, "vRetIRRF") ?? 0n) + (issueCents(federal, "vRetCSLL") ?? 0n) +
    (retentionType === "1" ? 0n : iss ?? 0n);
  const totalRetained = issueCents(values, "vTotalRet");
  assertIssueRule("E1506", totalRetained === retained || (totalRetained === null && retained === 0n));
  assertIssueRule("E1508", issueCents(values, "vLiq") === service - unconditional - conditional - retained);
}

// Anexo I, RN DPS_NFS-e 1.02, linhas 15–18, para DPS emitida pelo prestador.
const ISS_AT_PROVISION = new Set([
  "030401", "030402", "030403", "030501", "070201", "070202", "070401", "070501", "070502", "070901",
  "070902", "071001", "071101", "071102", "071201", "071601", "071701", "071801", "071901", "110101",
  "110102", "110201", "110301", "110401", "110402", "120101", "120201", "120301", "120401", "120501",
  "120601", "120701", "120801", "120901", "120902", "120903", "121001", "121101", "121201", "121401",
  "121501", "121601", "121701", "141401", "141402", "141403", "141404", "160101", "160102", "160103",
  "160104", "160201", "171001", "171002", "200201", "200301", "220101",
]);

function issueIncidence(dps: XmlElement, serviceCode: string, provision: string | null, issuerMunicipality: string) {
  if (serviceCode === "990101") return invalidXml();
  if (provision === "0000000" && serviceCode !== "200101") {
    return { municipality: issuerMunicipality, ruleCode: "E1313" };
  }
  if (ISS_AT_PROVISION.has(serviceCode)) return { municipality: provision, ruleCode: "E1317" };
  if (serviceCode === "170501") {
    // O ERP emite para o próprio tomador (indDest=0). Representação de destinatário distinto exige conciliação.
    if (requiredText(dps, "indDest") !== "0" || child(dps, "dest")) return invalidXml();
    const address = requiredChild(requiredChild(dps, "toma"), "end");
    return { municipality: requiredText(requiredChild(address, "endNac"), "cMun"), ruleCode: "E1321" };
  }
  return { municipality: issuerMunicipality, ruleCode: "E1325" };
}

function assertIssueEnvelope(nfse: XmlElement, dps: XmlElement, issuer: XmlElement, accessKey: string): void {
  assertIssueFields(nfse, [
    "xLocEmi", "xLocPrestacao", "nNFSe", "cLocIncid", "xLocIncid", "xTribNac", "xTribMun", "xNBS",
    "verAplic", "ambGer", "verCalcIBSCBS", "tpEmis", "procEmi", "cStat", "dhProc", "nDFSe", "xOutInf",
  ], ["emit", "valores", "DPS"], "Id");
  const address = requiredChild(issuer, "enderNac");
  const values = requiredChild(nfse, "valores");
  assertIssueFields(issuer, ["CNPJ", "CPF", "IM", "xNome", "xFant", "fone", "email"], ["enderNac"]);
  assertIssueFields(address, ["xLgr", "nro", "xCpl", "xBairro", "cMun", "UF", "CEP"], []);

  const process = optionalText(nfse, "procEmi");
  const processedAt = requiredText(nfse, "dhProc");
  if (requiredText(dps, "tpEmit") !== "1" || requiredText(nfse, "ambGer") !== "2" ||
      requiredText(nfse, "tpEmis") !== "1" || (process !== null && process !== "1") ||
      !/^\d{1,13}$/.test(requiredText(nfse, "nDFSe")) ||
      !/^[A-Z]{2}$/.test(requiredText(address, "UF")) ||
      !Number.isFinite(Date.parse(processedAt)) || Date.parse(processedAt) < Date.parse(requiredText(dps, "dhEmi"))) {
    return invalidXml();
  }
  requiredText(nfse, "verAplic");

  const municipality = requiredText(dps, "cLocEmi");
  const issuerLocality = requiredText(nfse, "xLocEmi");
  const serviceLocality = requiredText(nfse, "xLocPrestacao");
  const service = requiredChild(dps, "serv");
  const provision = optionalText(requiredChild(service, "locPrest"), "cLocPrestacao");
  if (provision === municipality && serviceLocality !== issuerLocality) return invalidXml();
  const incidence = optionalText(nfse, "cLocIncid");
  const incidenceLocality = optionalText(nfse, "xLocIncid");
  const serviceCode = requiredChild(service, "cServ");
  const trib = child(requiredChild(dps, "valores"), "trib");
  const municipalTax = trib && child(trib, "tribMun");
  const taxation = municipalTax && requiredText(municipalTax, "tribISSQN");
  if (taxation && !["1", "2", "3", "4"].includes(taxation)) return invalidXml();
  assertIssueRule("E1301", !taxation || taxation === "1" || (incidence === null && incidenceLocality === null));
  assertIssueRule("E1305", taxation !== "1" || (incidence !== null && incidenceLocality !== null));
  if (incidence !== null) {
    const expected = issueIncidence(dps, requiredText(serviceCode, "cTribNac"), provision, municipality);
    assertIssueRule(expected.ruleCode, incidence === expected.municipality);
  }
  assertIssueRule("E1327", incidence === null || incidenceLocality !== null);
  assertIssueRule("E1329", incidence !== null || incidenceLocality === null);
  if ((incidence === municipality && incidenceLocality !== issuerLocality) ||
      (incidence !== null && incidence === provision && incidenceLocality !== serviceLocality) ||
      (optionalText(nfse, "xTribMun") === null) !== (optionalText(serviceCode, "cTribMun") === null) ||
      (optionalText(nfse, "xNBS") === null) !== (optionalText(serviceCode, "cNBS") === null)) return invalidXml();

  const provider = requiredChild(dps, "prest");
  const document = readIdentification(provider, ["CNPJ", "CPF"]);
  assertIssueIssuer(issuer, address, provider, document, municipality);
  assertIssueAccessKey(accessKey, nfse, dps, municipality, document);
  assertIssueValues(values, dps);
}

/** Lê os bytes fiscais v1.02 para a consulta e a projeção do DANFSe. */
export function readNationalFiscalXml(
  xmlBytes: Uint8Array,
  expectedIdentity?: NationalFiscalIdentity | NationalIssueIdentity,
): { readonly xml: string; readonly fiscal: NationalNfseFiscalFields } {
  try {
    if (xmlBytes.byteLength > NATIONAL_MAX_REQUEST_BODY_BYTES) return invalidXml();
    const xml = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(xmlBytes);
    const root = readNationalFiscalXmlRoot(xml);

    const [nfse, signature] = root.children;
    if (root.children.length !== 2 ||
        nfse.name !== "infNFSe" || nfse.namespace !== NFS_E_NATIONAL_V102_NAMESPACE ||
        signature.name !== "Signature" || signature.namespace !== XML_SIGNATURE_NAMESPACE) return invalidXml();
    assertSignatureContent(signature);
    const id = nfse.attributes.get("Id");
    if (!id?.startsWith("NFS")) return invalidXml();
    const accessKey = id.slice(3);
    assertValidAccessKey(accessKey);

    const dpsEnvelope = requiredChild(nfse, "DPS");
    assertContractVersion(dpsEnvelope.attributes.get("versao"));
    const dps = requiredChild(dpsEnvelope, "infDPS");
    const issuer = requiredChild(nfse, "emit");
    if (expectedIdentity) {
      assertNfseIdentity(nfse, id, expectedIdentity.accessKey, "dpsId" in expectedIdentity);
      if ("dpsId" in expectedIdentity) {
        if (expandedAttributes(root).size !== 1 || root.text.trim()) return invalidXml();
        if (dps.attributes.get("Id") !== expectedIdentity.dpsId ||
            readDpsEnvironment(dps) !== expectedIdentity.environment) return invalidXml();
        const sent = unsignedDps(readNationalDpsXmlRoot(expectedIdentity.dpsXml));
        assertIssueDpsContent(sent, unsignedDps(dpsEnvelope));
        assertIssueEnvelope(nfse, requiredChild(sent, "infDPS"), issuer, accessKey);
      } else {
        assertExpectedIssuer(issuer, dps, expectedIdentity.originalIssuer);
      }
    }

    const recipient = child(dps, "toma");
    const service = requiredChild(dps, "serv");
    const location = requiredChild(service, "locPrest");
    const serviceCode = requiredChild(service, "cServ");
    const serviceValues = requiredChild(requiredChild(dps, "valores"), "vServPrest");
    const values = requiredChild(nfse, "valores");

    const fiscal: NationalNfseFiscalFields = {
      accessKey,
      number: requiredText(nfse, "nNFSe"),
      issuedAt: requiredText(dps, "dhEmi"),
      processedAt: requiredText(nfse, "dhProc"),
      competenceDate: requiredText(dps, "dCompet"),
      issuer: readIssuer(issuer),
      recipient: recipient ? readRecipient(recipient) : null,
      service: {
        description: requiredText(serviceCode, "xDescServ"),
        nationalTaxCode: requiredText(serviceCode, "cTribNac"),
        municipalTaxCode: optionalText(serviceCode, "cTribMun"),
        nationalTaxDescription: requiredText(nfse, "xTribNac"),
        provisionMunicipalityCode: optionalText(location, "cLocPrestacao"),
        provisionCountryCode: optionalText(location, "cPaisPrestacao"),
        provisionLocality: requiredText(nfse, "xLocPrestacao"),
      },
      values: {
        service: fiscalDecimal(serviceValues, "vServ") ?? invalidXml(),
        net: fiscalDecimal(values, "vLiq") ?? invalidXml(),
        totalRetained: fiscalDecimal(values, "vTotalRet"),
      },
      iss: {
        base: fiscalDecimal(values, "vBC"),
        rate: fiscalDecimal(values, "pAliqAplic", RATE),
        amount: fiscalDecimal(values, "vISSQN"),
      },
    };
    return { xml, fiscal };
  } catch (error) {
    if (error instanceof NationalIssueCorrelationError) throw error;
    // O contrato pode citar atributos recebidos. Só sai o código estável.
    return invalidXml();
  }
}
