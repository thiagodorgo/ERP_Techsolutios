// B-NFSE-NACIONAL · F3 — fixture OFICIAL v1.02 do evento de cancelamento (valores sintéticos, nenhum dado real).
//
// Fontes oficiais congeladas ANTES do código (plano :94; observação O-1 da crítica crity5b-2812):
// 1. Envelopes HTTP — Swagger Sefin Nacional Ambiente 2 v1.02, snapshot público versionado
//    github.com/Fm-s/open-nfse commit 8726d2cbc06596b44a0ec29c82c2b3190814db05,
//    specs/sefin-nacional-v2.openapi.json (mesma fonte aprovada em d1ncancelamentonacional-2712 :27):
//    - Eventos_Post POST /nfse/{chaveAcesso}/eventos — pedido EventosPostRequest
//      {pedidoRegistroEventoXmlGZipB64}; 201 EventosPostResponseSucesso {tipoAmbiente,
//      versaoAplicativo, dataHoraProcessamento, eventoXmlGZipB64} (todos required);
//      400/401 ResponseErro {tipoAmbiente, versaoAplicativo, dataHoraProcessamento,
//      erro: MensagemProcessamento {codigo, descricao, complemento}}.
//    - Eventos_Get GET /nfse/{chaveAcesso}/eventos/{tipoEvento}/{numSeqEvento} — 200 com o MESMO
//      EventosPostResponseSucesso; 404 "Nenhum evento encontrado para a NFS-e" com ResponseErro.
// 2. Leiaute XML — GOV.BR Anexo II v1.02 de 08/12/2026 (anexo-ii-sefin-adn-pedregevt-evt-snnfse-
//    v1.02-20261208.xlsx), aba LEIAUTE EVENTO_PED.REG.EVENTO linhas 2–28: evento@versao;
//    infEvento Id=EVT+chave(50)+tipo(6)+seq(3) (62c), verAplic(1-20), ambGer(1|2), nSeqEvento(3d),
//    dhProc(UTC), nDFSe(1-13), pedRegEvento@versao; infPedReg Id=PRE+chave+tipo (59c), tpAmb(1|2),
//    verAplic, dhEvento, CNPJAutor(14)/CPFAutor(11), chNFSe(50), e101101 {xDesc "Cancelamento de
//    NFS-e", cMotivo enum {1,2,9}, xMotivo(15-255)}. Aba TIPO EVENTOS linha 2: 101101, autor =
//    Emite, assinatura digital obrigatória, evento único. Aba RN EVENTO_PED.REG.EVENTO linhas
//    32–36 e 41: recusas definitivas E0820/E0822/E0823/E0824/E0827/E0844 (duplicidade E0802/E1805
//    e evento já vinculado E0840 NÃO são definitivas — reconciliam pela consulta).
// 3. Identidade do evento (tpEvento 101101, nSeqEvento 001, PRE/EVT) — congelada na base em
//    national-nfse.cancel-evidence.ts (Anexo II v1.02).
// Valores internos sintéticos e assinatura sintética — mesmo regime das fixtures existentes do bloco.
import { gzipSync } from "node:zlib";

export const EVENTO_NS = "http://www.sped.fazenda.gov.br/nfse";
export const XMLDSIG_NS = "http://www.w3.org/2000/09/xmldsig#";

/** Chaves sintéticas de 50 caracteres na estrutura oficial do Anexo II (válidas para a evidência pura). */
export const EVENTO_ACCESS_KEY = "355030812000000000000010000000000042261200001ABCD0";
export const EVENTO_OTHER_ACCESS_KEY = "355030812000000000000010000000000043261200001ABCD1";

export const EVENTO_CANCELLATION_TYPE = "101101";
export const EVENTO_CANCELLATION_SEQUENCE = "001";

export type EventoIssuerFixture = {
  readonly documentType: "CPF" | "CNPJ";
  readonly documentKey: string;
  readonly environment: "1" | "2";
};

/** Emissor original sintético (autor = Emite, aba TIPO EVENTOS linha 2). */
export const eventoIssuer: EventoIssuerFixture = {
  documentType: "CNPJ",
  documentKey: "00000000000001",
  environment: "2",
};

/** Metadados do envelope JSON (EventosPostResponseSucesso / ResponseErro do Swagger v1.02). */
export const EVENTO_METADATA = {
  tipoAmbiente: 2,
  versaoAplicativo: "fixture",
  dataHoraProcessamento: "2026-12-28T12:00:00+00:00",
} as const;

export function cancelRequestId(accessKey: string = EVENTO_ACCESS_KEY): string {
  return "PRE" + accessKey + EVENTO_CANCELLATION_TYPE;
}

export function cancelEventId(
  accessKey: string = EVENTO_ACCESS_KEY,
  sequence: string = EVENTO_CANCELLATION_SEQUENCE,
): string {
  return "EVT" + accessKey + EVENTO_CANCELLATION_TYPE + sequence;
}

/** Assinatura XMLDSig sintética (mesmo regime da fixture de consulta: valores fictícios). */
export function syntheticSignature(reference: string): string {
  return `<Signature xmlns="${XMLDSIG_NS}"><SignedInfo>` +
    '<CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>' +
    '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmlsig-more#rsa-sha256"/>' +
    `<Reference URI="#${reference}"><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>` +
    "<DigestValue>c2ludGV0aWNv</DigestValue></Reference></SignedInfo>" +
    "<SignatureValue>c2ludGV0aWNv</SignatureValue></Signature>";
}

export type CancelRequestFixture = {
  readonly accessKey?: string;
  readonly issuer?: EventoIssuerFixture;
  readonly reason?: string;
  readonly applicationVersion?: string;
  readonly dhEvento?: string;
  readonly cMotivo?: string;
  readonly xDesc?: string;
  readonly requestId?: string;
  readonly signature?: string | null;
};

/** pedRegEvento v1.02 oficial (LEIAUTE linhas 15–27), assinado com assinatura sintética. */
export function signedCancelRequestXml(options: CancelRequestFixture = {}): string {
  const accessKey = options.accessKey ?? EVENTO_ACCESS_KEY;
  const issuer = options.issuer ?? eventoIssuer;
  const reason = options.reason ?? "Erro na emissao da NFS-e sintetica";
  const applicationVersion = options.applicationVersion ?? "fixture";
  const dhEvento = options.dhEvento ?? "2026-12-28T11:00:00+00:00";
  const cMotivo = options.cMotivo ?? "9";
  const xDesc = options.xDesc ?? "Cancelamento de NFS-e";
  const requestId = options.requestId ?? cancelRequestId(accessKey);
  const author = issuer.documentType === "CPF" ? "CPFAutor" : "CNPJAutor";
  const signature = options.signature === undefined
    ? syntheticSignature(requestId)
    : options.signature;
  return `<pedRegEvento xmlns="${EVENTO_NS}" versao="1.02">` +
    `<infPedReg Id="${requestId}"><tpAmb>${issuer.environment}</tpAmb>` +
    `<verAplic>${applicationVersion}</verAplic><dhEvento>${dhEvento}</dhEvento>` +
    `<${author}>${issuer.documentKey}</${author}><chNFSe>${accessKey}</chNFSe>` +
    `<e101101><xDesc>${xDesc}</xDesc><cMotivo>${cMotivo}</cMotivo><xMotivo>${reason}</xMotivo></e101101>` +
    "</infPedReg>" + (signature ?? "") + "</pedRegEvento>";
}

export type CancelEventFixture = CancelRequestFixture & {
  readonly sequence?: string;
  readonly eventId?: string;
  readonly verAplic?: string;
  readonly ambGer?: string;
  readonly nDFSe?: string;
  readonly dhProc?: string;
  readonly requestXml?: string;
  readonly eventSignature?: string | null;
};

/** evento v1.02 registrado (LEIAUTE linhas 2–15): infEvento + pedido assinado embutido + assinatura. */
export function cancelEventXml(options: CancelEventFixture = {}): string {
  const accessKey = options.accessKey ?? EVENTO_ACCESS_KEY;
  const sequence = options.sequence ?? EVENTO_CANCELLATION_SEQUENCE;
  const eventId = options.eventId ?? cancelEventId(accessKey, sequence);
  const requestXml = options.requestXml ?? signedCancelRequestXml(options);
  const eventSignature = options.eventSignature === undefined
    ? syntheticSignature(eventId)
    : options.eventSignature;
  return `<evento xmlns="${EVENTO_NS}" versao="1.02">` +
    `<infEvento Id="${eventId}"><verAplic>${options.verAplic ?? "fixture"}</verAplic>` +
    `<ambGer>${options.ambGer ?? "2"}</ambGer><nSeqEvento>${sequence}</nSeqEvento>` +
    `<dhProc>${options.dhProc ?? "2026-12-28T12:00:00+00:00"}</dhProc>` +
    `<nDFSe>${options.nDFSe ?? "42"}</nDFSe>${requestXml}</infEvento>` +
    (eventSignature ?? "") + "</evento>";
}

/** EventosPostResponseSucesso: envelope JSON com o XML do evento gZip+base64 (Swagger v1.02). */
export function eventoSuccessEnvelope(
  eventXml: string = cancelEventXml(),
  metadata: Partial<typeof EVENTO_METADATA> = {},
): string {
  return JSON.stringify({
    ...EVENTO_METADATA,
    ...metadata,
    eventoXmlGZipB64: gzipSync(eventXml).toString("base64"),
  });
}

/** ResponseErro: envelope JSON de erro com MensagemProcessamento (Swagger v1.02). */
export function eventoErrorEnvelope(
  codigo: string,
  descricao: string = "Recusa sintetica",
  metadata: Partial<typeof EVENTO_METADATA> = {},
): string {
  return JSON.stringify({
    ...EVENTO_METADATA,
    ...metadata,
    erro: { codigo, descricao },
  });
}
