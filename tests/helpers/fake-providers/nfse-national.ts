// B-NFSE-NACIONAL · F0 — emissor falso do Padrão Nacional e fixtures sintéticas v1.02 (sem dado real).
//
// Só `node:http` em `127.0.0.1` (loopback), reusando `shared.ts`. Nenhuma chamada a host real. As
// fixtures congelam a CASCATA do contrato (versão 1.02 + namespace + limites); os valores internos
// são "sintéticos" e os nomes de elemento são marcadores, reconciliados com o XSD oficial na F2
// (plano §3: não adivinhar envelope/código antes da implementação do adaptador).
import { startFakeServer, scenarioOf, sendJson, type FakeHandler, type FakeServer } from "./shared.js";
import {
  CONTRACT_VERSION,
  NATIONAL_ACCESS_KEY_LENGTH,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "../../../src/modules/fiscal/providers/national/national-nfse.contract.js";

export const NS = NFS_E_NATIONAL_V102_NAMESPACE;

/** Chave de acesso sintética de exatos 50 caracteres (limite do contrato). */
export const FIXTURE_ACCESS_KEY_V102 = ("SR20261226" + "0".repeat(NATIONAL_ACCESS_KEY_LENGTH - 10) + "17A").slice(
  0,
  NATIONAL_ACCESS_KEY_LENGTH,
);

/** DPS v1.02 sintética — dados fictícios, nenhum valor real. */
export const FIXTURE_DPS_V102 = `<?xml version="1.0" encoding="UTF-8"?>
<Dps xmlns="${NS}" versao="${CONTRACT_VERSION}">
  <IdentificacaoDps>
    <Municipio>9999999</Municipio>
    <TipoInscricao>cnpj</TipoInscricao>
    <Inscricao>11111111000191</Inscricao>
    <Serie>1</Serie>
    <Numero>1</Numero>
  </IdentificacaoDps>
  <Servico>SERVICO SINTETICO DE FIXTURE</Servico>
  <Valor>100.00</Valor>
</Dps>`;

/** NFS-e v1.02 sintética — confirmada pelo falso, dados fictícios. */
export const FIXTURE_NFSE_V102 = `<?xml version="1.0" encoding="UTF-8"?>
<Nfse xmlns="${NS}" versao="${CONTRACT_VERSION}">
  <ChaveAcesso>${FIXTURE_ACCESS_KEY_V102}</ChaveAcesso>
  <Numero>42</Numero>
  <Emissao>2026-12-26T00:00:00-03:00</Emissao>
  <Situacao>autorizada</Situacao>
</Nfse>`;

/** Pedido de evento v1.02 sintético (cancelamento); o envelope da mensagem é JSON com o XML fiscal (plano §3). */
export const FIXTURE_EVENT_REQUEST_V102 = `<?xml version="1.0" encoding="UTF-8"?>
<PedidoEvento xmlns="${NS}" versao="${CONTRACT_VERSION}">
  <ChaveAcesso>${FIXTURE_ACCESS_KEY_V102}</ChaveAcesso>
  <TipoEvento>cancelamento</TipoEvento>
</PedidoEvento>`;

/** Envelope JSON congelado de evento v1.02 — o XML fiscal viaja dentro do JSON (plano §3). */
export function eventEnvelopeV102(xml: string = FIXTURE_EVENT_REQUEST_V102): string {
  return JSON.stringify({ envelope: "evento", versao: CONTRACT_VERSION, xml });
}

function xml(reqBody: string): string {
  // O envelope de evento carrega o XML no corpo JSON; tudo o mais chega já em XML bruto.
  const trimmed = reqBody.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { xml?: unknown };
      if (typeof parsed.xml === "string") return parsed.xml;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/** Handlers de cenário do falso, por cabeçalho `x-fake-scenario` (padrão `ok`). */
export function resetNfseNationalFakeState(): void {
  // Estado por cenário é imutável nesta fatia; guarda o gancho para as faturas seguintes.
}

type Stored = { readonly dpsId: string; readonly accessKey: string };

/** Falso local do emissor nacional: rotas documentadas em §3, servidas em loopback. */
export async function startNfseNationalFake(
  handler?: FakeHandler,
): Promise<FakeServer & { readonly accessKey: string }> {
  const issued = new Map<string, Stored>();
  const defaultHandler: FakeHandler = async (req, res, body) => {
    const scenario = scenarioOf(req);
    const path = req.url ?? "/";
    const method = req.method ?? "GET";

    if (path === "/nfse" && method === "POST") {
      if (scenario === "unavailable") {
        sendJson(res, 422, { code: "national_issuer_unavailable_for_municipality" });
        return;
      }
      if (scenario === "reject") {
        sendJson(res, 422, { code: "reject", message: "<Detalhes>corpo bruto de rejeição</Detalhes>" });
        return;
      }
      const bodyXml = xml(body);
      issued.set("dps-1", { dpsId: "dps-1", accessKey: FIXTURE_ACCESS_KEY_V102 });
      sendJson(res, 200, {
        dpsId: "dps-1",
        xml: bodyXml ? FIXTURE_NFSE_V102 : "",
        accessKey: FIXTURE_ACCESS_KEY_V102,
      });
      return;
    }

    const dpsMatch = path.match(/^\/dps\/([^/]+)$/);
    if (dpsMatch && (method === "GET" || method === "HEAD")) {
      const stored = issued.get(dpsMatch[1]);
      if (!stored) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(method === "HEAD" ? "" : JSON.stringify({ accessKey: stored.accessKey }));
      return;
    }

    const nfseMatch = path.match(/^\/nfse\/([A-Za-z0-9]{50})(\/eventos)?$/);
    if (nfseMatch && method === "GET") {
      if (nfseMatch[2]) {
        sendJson(res, 200, { eventos: [{ tipo: "cancelamento", situacao: "aceito" }] });
        return;
      }
      sendJson(res, 200, { xml: FIXTURE_NFSE_V102 });
      return;
    }

    if (nfseMatch && nfseMatch[2] && method === "POST") {
      sendJson(res, 200, { situacao: "aceito", accessKey: FIXTURE_ACCESS_KEY_V102 });
      return;
    }

    res.statusCode = 404;
    res.end();
  };

  const server = await startFakeServer(handler ?? defaultHandler);
  return { ...server, accessKey: FIXTURE_ACCESS_KEY_V102 };
}