import {
  assertContractVersion,
  assertSupportedContractDocument,
  assertValidAccessKey,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "./national-nfse.contract.js";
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
type NationalIssueIdentity = {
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

function child(parent: XmlElement, name: string, namespace = NFS_E_NATIONAL_V102_NAMESPACE): XmlElement | undefined {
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

function readAddress(address: XmlElement, locality: DanfseAddress["locality"]): DanfseAddress {
  return {
    street: requiredText(address, "xLgr"),
    number: requiredText(address, "nro"),
    complement: optionalText(address, "xCpl"),
    neighborhood: requiredText(address, "xBairro"),
    locality,
  };
}

function readDomesticLocality(address: XmlElement) {
  return {
    municipalityCode: requiredText(address, "cMun"),
    state: optionalText(address, "UF"),
    postalCode: requiredText(address, "CEP"),
  };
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

function assertNfseIdentity(nfse: XmlElement, id: string, accessKey: string): void {
  const identity = NFSE_ID.exec(id);
  const number = fiscalText(nfse, "nNFSe");
  const status = fiscalText(nfse, "cStat");
  if (id !== "NFS" + accessKey || identity?.[0] !== id ||
      !number || !/^[1-9][0-9]{0,12}$/.test(number) || number.padStart(13, "0") !== identity[1] ||
      !status || !AUTHORIZED_STATUS.has(status)) return invalidXml();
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
      assertNfseIdentity(nfse, id, expectedIdentity.accessKey);
      if ("dpsId" in expectedIdentity) {
        if (dps.attributes.get("Id") !== expectedIdentity.dpsId ||
            readDpsEnvironment(dps) !== expectedIdentity.environment) return invalidXml();
        const sent = unsignedDps(readNationalDpsXmlRoot(expectedIdentity.dpsXml));
        if (!sameDpsContent(sent, unsignedDps(dpsEnvelope))) return invalidXml();
        requiredText(dps, "serie");
        requiredText(dps, "nDPS");
        requiredText(dps, "cLocEmi");
        readIdentification(requiredChild(dps, "prest"), ["CNPJ", "CPF", "NIF", "cNaoNIF"]);
        requiredChild(dps, "toma");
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
  } catch {
    // O contrato pode citar atributos recebidos. Só sai o código estável.
    return invalidXml();
  }
}
