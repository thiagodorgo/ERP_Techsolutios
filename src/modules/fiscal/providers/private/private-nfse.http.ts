import { PROVIDER_CATALOG } from "../../../subscription-billing/providers/provider.catalog.js";
import { NfseDispatchClosedError } from "../../nfse-issuer.port.js";
import { PrivateNfseFailure, type PrivateNfseRequest, type PrivateNfseResponse } from "./private-nfse.contract.js";

/** Transporte inerte por padrão. Sem redirecionamento, retry ou URL fornecida pelo provedor. */
export function createPrivateNfseTransport(options: { readonly enabled?: boolean; readonly fetch?: typeof globalThis.fetch } = {}) {
  return async (request: PrivateNfseRequest): Promise<PrivateNfseResponse> => {
    if (options.enabled !== true) throw new NfseDispatchClosedError();
    const code = { FOCUSNFE: "focusnfe", NFEIO: "nfeio", PLUGNOTAS: "plugnotas" }[request.provider] as "focusnfe" | "nfeio" | "plugnotas";
    if (!code || !["sandbox", "production"].includes(request.environment)
      || !/^\/[a-zA-Z0-9_/?=&.%:-]+$/.test(request.path) || request.path.startsWith("//") || request.path.includes("..")) throw new PrivateNfseFailure("private_request_invalid");
    const base = PROVIDER_CATALOG[code].hosts[request.environment];
    const artifact = request.provider === "FOCUSNFE" && request.path.startsWith("/arquivos");
    const url = new URL(`${artifact ? new URL(base).origin : base}${request.path}`);
    if (url.protocol !== "https:" || url.origin !== new URL(base).origin) throw new PrivateNfseFailure("private_request_invalid");
    try {
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        method: request.method, headers: { ...request.headers, Accept: "application/json, application/pdf, application/xml", ...(request.body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        redirect: "manual", signal: AbortSignal.timeout(15_000),
      });
      if (response.status >= 300 && response.status < 400) throw new PrivateNfseFailure("private_provider_unavailable");
      if (response.status === 429) {
        const value = response.headers.get("retry-after") ?? "";
        const seconds = /^\d{1,6}$/.test(value) ? Number(value) : undefined;
        return { status: 429, ...(seconds === undefined ? {} : { retryAfterMs: seconds * 1000 }) };
      }
      // Focus distingue referência já usada de rejeição fiscal no corpo do 422.
      // O adaptador classifica a resposta; a leitura continua limitada abaixo.
      if (response.status >= 400 && !(request.provider === "FOCUSNFE" && response.status === 422)) return { status: response.status };
      const limit = 10 * 1024 * 1024;
      const length = Number(response.headers.get("content-length"));
      if (length > limit) throw new PrivateNfseFailure("private_response_too_large");
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (reader) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) { await reader.cancel(); throw new PrivateNfseFailure("private_response_too_large"); }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      const contentType = response.headers.get("content-type") ?? "";
      const location = response.headers.get("location");
      const receipt = location ? { location } : {};
      if (bytes.length === 0) return { status: response.status, ...receipt };
      if (contentType.split(";")[0].trim().toLowerCase() === "application/json") {
        return { status: response.status, ...receipt, body: JSON.parse(Buffer.from(bytes).toString("utf8")) };
      }
      return { status: response.status, ...receipt, bytes, contentType };
    } catch (error) {
      if (error instanceof PrivateNfseFailure) throw error;
      throw new PrivateNfseFailure("private_provider_unavailable");
    }
  };
}
