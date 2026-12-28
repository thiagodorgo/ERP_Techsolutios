import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import {
  NATIONAL_CANCELLATION_EVENT_SEQUENCE,
  NATIONAL_CANCELLATION_EVENT_TYPE,
  NATIONAL_ERROR_CODE_UNKNOWN,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
  NationalContractError,
  assertPayloadWithinLimit,
  assertValidAccessKey,
} from "./national-nfse.contract.js";

// Ambiente 2 · leiaute 1.02. Caminhos verificados no Swagger da Sefin Nacional.
const BASE_URL = "https://sefin.nfse.gov.br/v2";
const DEFAULT_TIMEOUT_MS = 15_000;

export type NationalNfseTransportRequest = {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly body?: string;
  readonly redirect: RequestRedirect;
  readonly signal: AbortSignal;
};

/** A porta faz uma única tentativa, respeita redirect/signal e entrega o corpo como fluxo. */
export type NationalNfseTransport = (request: NationalNfseTransportRequest) => Promise<Response>;

export type NationalNfseHttpLogEntry = {
  readonly operation: "issue" | "lookup" | "lookup_nfse" | "lookup_events" | "cancel";
  readonly status: number | null;
  readonly latencyMs: number;
  readonly requestId: string;
};

export type NationalNfseHttpResult =
  | { readonly kind: "response"; readonly status: number; readonly body: string }
  | { readonly kind: "unknown"; readonly code: typeof NATIONAL_ERROR_CODE_UNKNOWN };

type ClientOptions = {
  readonly timeoutMs?: number;
  readonly log?: (entry: NationalNfseHttpLogEntry) => void;
};

const UNKNOWN: NationalNfseHttpResult = Object.freeze({
  kind: "unknown",
  code: NATIONAL_ERROR_CODE_UNKNOWN,
});

async function readBody(body: Response["body"], signal: AbortSignal): Promise<string> {
  if (!body) return "";

  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text = "";
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > NATIONAL_MAX_REQUEST_BODY_BYTES) {
        throw new NationalContractError("payload_too_large", "contrato nacional: resposta excede o limite de bytes");
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (!signal.aborted) cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

/** Cliente interno do emissor. O transporte concreto e o envelope fiscal são injetados pela integração. */
export class NationalNfseHttpClient {
  readonly #transport: NationalNfseTransport;
  readonly #timeoutMs: number;
  readonly #log: ClientOptions["log"];

  constructor(transport: NationalNfseTransport, options: ClientOptions = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new RangeError("Emissor nacional: prazo HTTP inválido");
    }
    this.#transport = transport;
    this.#timeoutMs = timeoutMs;
    this.#log = options.log;
  }

  async issue(body: string): Promise<NationalNfseHttpResult> {
    assertPayloadWithinLimit(body);
    return this.#send("issue", "POST", "/nfse", body);
  }

  async lookup(dpsId: string): Promise<NationalNfseHttpResult> {
    // O parser de URL normaliza segmentos de ponto, inclusive quando codificados.
    if (!dpsId || dpsId === "." || dpsId === "..") {
      throw new NationalContractError("malformed_dps_identifier", "Emissor nacional: segmento DPS inválido");
    }
    return this.#send("lookup", "GET", "/dps/" + encodeURIComponent(dpsId));
  }

  async lookupByAccessKey(key: string): Promise<NationalNfseHttpResult> {
    assertValidAccessKey(key);
    return this.#send("lookup_nfse", "GET", "/nfse/" + key);
  }

  async lookupEventsByAccessKey(key: string): Promise<NationalNfseHttpResult> {
    assertValidAccessKey(key);
    return this.#send("lookup_events", "GET", "/nfse/" + key + "/eventos");
  }

  /**
   * GET /nfse/{chaveAcesso}/eventos/{tipoEvento}/{numSeqEvento} — Eventos_Get do Swagger oficial
   * v1.02 (snapshot público 8726d2c): 200 devolve o MESMO EventosPostResponseSucesso do POST;
   * 404 (ResponseErro) = nenhum evento encontrado. O GET de coleção acima NÃO tem forma de
   * resposta definida no snapshot oficial (divergência registrada no diário da F3 — emenda
   * B-NFSE-NACIONAL-2812: variante não provada fica em crítica, nunca adivinhada).
   */
  async lookupCancellationEvent(key: string): Promise<NationalNfseHttpResult> {
    assertValidAccessKey(key);
    return this.#send(
      "lookup_events",
      "GET",
      "/nfse/" + key + "/eventos/" + NATIONAL_CANCELLATION_EVENT_TYPE + "/" + Number(NATIONAL_CANCELLATION_EVENT_SEQUENCE),
    );
  }

  async cancel(key: string, body: string): Promise<NationalNfseHttpResult> {
    assertValidAccessKey(key);
    assertPayloadWithinLimit(body);
    return this.#send("cancel", "POST", "/nfse/" + key + "/eventos", body);
  }

  async #send(
    operation: NationalNfseHttpLogEntry["operation"],
    method: NationalNfseTransportRequest["method"],
    path: string,
    body?: string,
  ): Promise<NationalNfseHttpResult> {
    const requestId = randomUUID();
    const start = performance.now();
    let status: number | null = null;
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = new Promise<NationalNfseHttpResult>((resolve) => {
      signal.addEventListener("abort", () => resolve(UNKNOWN), { once: true });
    });
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);

    const exchange = async (): Promise<NationalNfseHttpResult> => {
      const response = await this.#transport({
        method, url: BASE_URL + path, body, redirect: "manual", signal,
      });
      const { status: received } = response;
      status = received;
      const isResponse = (received >= 200 && received < 300) || (received >= 400 && received < 500);
      if (signal.aborted || response.redirected || !isResponse || received === 408 || received === 429) {
        void response.body?.cancel().catch(() => {});
        return UNKNOWN;
      }
      return { kind: "response", status: received, body: await readBody(response.body, signal) };
    };

    try {
      return await Promise.race([deadline, exchange()]);
    } catch {
      return UNKNOWN;
    } finally {
      clearTimeout(timer);
      try {
        this.#log?.({ operation, status, latencyMs: Math.round(performance.now() - start), requestId });
      } catch {
        // A telemetria não altera o resultado de uma comunicação fiscal.
      }
    }
  }
}
