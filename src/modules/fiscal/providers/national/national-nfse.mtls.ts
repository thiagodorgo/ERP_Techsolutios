import { X509Certificate } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { request as requestHttps, type RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { checkServerIdentity, createSecureContext, type SecureContext } from "node:tls";

import { NfseDispatchClosedError } from "../../nfse-issuer.port.js";
import type { NationalNfseTransport, NationalNfseTransportRequest } from "./national-nfse.http-client.js";

const ALLOWED_ORIGIN = "https://sefin.nfse.gov.br";
const ALLOWED_PATH_PREFIX = "/v2/";

export type FiscalTlsCredential = {
  readonly available: boolean;
  readonly certPem: string;
  readonly keyPem: string;
};

export interface FiscalCertificatePort {
  /** A porta indica indisponibilidade, inclusive quando detecta revogação do certificado. */
  getTlsCredential(signal: AbortSignal): Promise<FiscalTlsCredential | null>;
}

type MtlsRequestOptions = RequestOptions & { readonly secureContext: SecureContext };

type HttpsConnection = (
  options: MtlsRequestOptions,
  onResponse: (response: IncomingMessage) => void,
) => {
  once(event: "error" | "close", listener: () => void): unknown;
  once(event: "socket", listener: (socket: Socket) => void): unknown;
  end(body?: string): unknown;
};

class NationalNfseMtlsError extends Error {
  constructor() {
    super("Falha no transporte da NFS-e nacional.");
    this.name = "NationalNfseMtlsError";
  }
}

function streamingResponse(message: IncomingMessage): Response {
  const status = message.statusCode;
  if (status === undefined || status < 200 || status > 599) {
    throw new NationalNfseMtlsError();
  }
  if (status === 204 || status === 205 || status === 304) {
    message.destroy();
    return new Response(null, { status });
  }

  // O cliente S3 lê e limita os bytes. O adaptador só solicita o próximo chunk sob demanda.
  const reader = Readable.toWeb(message, { strategy: { highWaterMark: 0 } }).getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch {
        controller.error(new NationalNfseMtlsError());
      }
    },
    async cancel() {
      try {
        await reader.cancel();
      } catch {
        throw new NationalNfseMtlsError();
      }
    },
  }, { highWaterMark: 0 });
  return new Response(body, { status });
}

function exchange(
  connect: HttpsConnection,
  options: MtlsRequestOptions,
  { body, onConnected }: NationalNfseTransportRequest,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new NationalNfseMtlsError());
    const request = connect(options, (message) => {
      try {
        options.signal?.throwIfAborted();
        resolve(streamingResponse(message));
      } catch {
        message.destroy();
        fail();
      }
    });
    if (onConnected) {
      request.once("socket", (socket) => socket.once("secureConnect", onConnected));
    }
    request.once("error", fail);
    request.once("close", fail);
    request.end(body);
  });
}

/** Validação local compartilhada com a prontidão; não abre conexão nem retém material. */
export function createNationalNfseTlsContext(credential: FiscalTlsCredential | null): SecureContext {
  try {
    if (!credential || credential.available !== true || !credential.keyPem) throw new NationalNfseMtlsError();
    const certificate = new X509Certificate(credential.certPem);
    const now = Date.now();
    if (!(Date.parse(certificate.validFrom) <= now && now < Date.parse(certificate.validTo))) {
      throw new NationalNfseMtlsError();
    }
    return createSecureContext({ cert: credential.certPem, key: credential.keyPem });
  } catch {
    throw new NationalNfseMtlsError();
  }
}

/** Uma tentativa HTTPS com credencial fiscal e sem reaproveitar conexões entre credenciais. */
export function createNationalNfseMtlsTransport({
  enabled,
  certificates,
  connect = requestHttps,
}: {
  readonly enabled: boolean;
  readonly certificates: FiscalCertificatePort;
  readonly connect?: HttpsConnection;
}): NationalNfseTransport {
  return async (request) => {
    try {
      const { method, signal, body } = request;
      signal.throwIfAborted();
      if (!enabled || request.redirect !== "manual") throw new NationalNfseMtlsError();

      const url = new URL(request.url);
      if (url.origin !== ALLOWED_ORIGIN || !url.pathname.startsWith(ALLOWED_PATH_PREFIX)
          || url.username || url.password || url.hash) {
        throw new NationalNfseMtlsError();
      }

      const credential = await certificates.getTlsCredential(signal);
      signal.throwIfAborted();
      const secureContext = createNationalNfseTlsContext(credential);
      // A credencial pode ter sido obtida enquanto o canal fechava.
      if (request.assertChannelOpen) {
        try {
          await request.assertChannelOpen();
        } catch {
          throw new NfseDispatchClosedError();
        }
      }
      signal.throwIfAborted();
      return await exchange(connect, {
        protocol: "https:",
        hostname: url.hostname,
        servername: url.hostname,
        path: url.pathname + url.search,
        method,
        headers: body === undefined ? undefined : {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        agent: false,
        rejectUnauthorized: true,
        checkServerIdentity,
        secureContext,
        signal,
      }, request);
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw new NfseDispatchClosedError();
      // Erros do runtime, da porta e do handshake podem conter material sensível.
      throw new NationalNfseMtlsError();
    }
  };
}
