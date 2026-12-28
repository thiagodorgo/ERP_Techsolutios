import {
  assertSupportedContractDocument,
  CONTRACT_VERSION,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "./national-nfse.contract.js";
import { buildNationalDpsXml, type NationalDpsBuildInput } from "./national-nfse.xml.js";

export type DpsSigningRequest = {
  readonly xml: string;
  readonly dpsId: string;
};

export interface DpsSigningPort {
  signDps(request: DpsSigningRequest): Promise<string>;
}

export type SignedDps = {
  readonly xml: string;
  readonly dpsId: string;
};

type NationalDpsSigningFailure = "invalid_dps" | "signing_failed" | "invalid_signed_xml";

export class NationalDpsSigningError extends Error {
  readonly reason: NationalDpsSigningFailure;

  constructor(reason: NationalDpsSigningFailure) {
    super("Falha ao preparar a DPS para assinatura.");
    this.name = "NationalDpsSigningError";
    this.reason = reason;
  }
}

function readAttributes(source: string): Map<string, string> | undefined {
  const attributes = new Map<string, string>();
  for (const [, name, doubleQuoted, singleQuoted] of source.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if (attributes.has(name)) return undefined;
    attributes.set(name, doubleQuoted ?? singleQuoted);
  }
  return attributes;
}

/** Lê a identidade do envelope do construtor: DPS com um único filho fiscal infDPS. */
function readSignedDpsId(xml: string): string | undefined {
  const elements: string[] = [];
  let offset = 0;
  let rootSeen = false;
  let id: string | undefined;

  // Comentários, instruções e CDATA são tokens próprios para não contar seu conteúdo como elementos.
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/([A-Za-z_][\w.:-]*)\s*>|<([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/g;
  for (const { 0: token, 1: closing, 2: opening, 3: attributes, 4: selfClosing, index } of xml.matchAll(tokens)) {
    if (index !== offset) return undefined;
    offset += token.length;

    if (closing) {
      if (elements.pop() !== closing) return undefined;
    } else if (opening) {
      if (elements.length === 0) {
        if (rootSeen || opening !== "DPS") return undefined;
        const root = readAttributes(attributes);
        if (root?.get("xmlns") !== NFS_E_NATIONAL_V102_NAMESPACE || root.get("versao") !== CONTRACT_VERSION) {
          return undefined;
        }
        rootSeen = true;
      } else if (elements.length === 1 && opening.split(":").at(-1) === "infDPS") {
        if (id !== undefined || opening !== "infDPS" || selfClosing) return undefined;
        const info = readAttributes(attributes);
        const namespace = info?.get("xmlns") ?? NFS_E_NATIONAL_V102_NAMESPACE;
        id = info?.get("Id");
        if (!id || namespace !== NFS_E_NATIONAL_V102_NAMESPACE) return undefined;
      }
      if (!selfClosing) elements.push(opening);
    } else if (elements.length === 0 && !token.startsWith("<!--") && !token.startsWith("<?") && token.trim()) {
      return undefined;
    }
  }

  return offset === xml.length && elements.length === 0 ? id : undefined;
}

/** A porta devolve o XML da DPS fornecida, com o mesmo identificador reservado. */
export async function buildSignedDps(input: NationalDpsBuildInput, signer: DpsSigningPort): Promise<SignedDps> {
  let request: DpsSigningRequest;
  try {
    const xml = buildNationalDpsXml(input);
    request = { xml, dpsId: input.identification.dpsId };
  } catch {
    throw new NationalDpsSigningError("invalid_dps");
  }

  const { dpsId } = request;
  let signedXml: string;
  try {
    signedXml = await signer.signDps(request);
  } catch {
    throw new NationalDpsSigningError("signing_failed");
  }

  let signedDpsId: string | undefined;
  try {
    assertSupportedContractDocument(signedXml);
    signedDpsId = readSignedDpsId(signedXml);
  } catch {
    throw new NationalDpsSigningError("invalid_signed_xml");
  }

  if (signedDpsId === undefined || signedDpsId !== dpsId) {
    throw new NationalDpsSigningError("invalid_signed_xml");
  }

  return { xml: signedXml, dpsId };
}
