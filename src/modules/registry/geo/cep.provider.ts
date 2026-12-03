import type { CepAddress } from "./cep.types.js";

export type CepProviderResult =
  | { readonly status: "found"; readonly address: CepAddress }
  | { readonly status: "not_found" }
  | { readonly status: "unavailable" };

export type CepProvider = {
  lookup(cep: string): Promise<CepProviderResult>;
};

type FetchResponseLike = { readonly ok: boolean; readonly status: number; json(): Promise<unknown> };
type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<FetchResponseLike>;

export type ViaCepProviderOptions = {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: FetchLike;
};

// B-LEG-M12-01 (emenda ENDERECO-E-CEP, item 1) — provedor único de CEP no backend. Consulta o
// ViaCEP com tempo-limite (default 3 s) e cache por CEP. `fetchImpl` é injetável para teste sem rede
// (nada de chamada real no CI). Fora do CEP, nenhum dado sai do servidor.
export class ViaCepProvider implements CepProvider {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly cache = new Map<string, CepProviderResult>();
  private readonly inflight = new Map<string, Promise<CepProviderResult>>();

  constructor(options: ViaCepProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  async lookup(cep: string): Promise<CepProviderResult> {
    const cached = this.cache.get(cep);
    if (cached) return cached;

    const pending = this.inflight.get(cep);
    if (pending) return pending;

    const task = this.fetchOnce(cep)
      .then((result) => {
        // Indisponibilidade e transitória (rede/timeout): NAO fica em cache — o CEP volta a ser
        // consultado quando o provedor se recuperar. found/not_found sao estaveis e podem ser cacheados.
        if (result.status !== "unavailable") this.cache.set(cep, result);
        return result;
      })
      .finally(() => {
        this.inflight.delete(cep);
      });
    this.inflight.set(cep, task);
    return task;
  }

  private async fetchOnce(cep: string): Promise<CepProviderResult> {
    const url = `${this.baseUrl}/ws/${encodeURIComponent(cep)}/json/`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: FetchResponseLike;
    try {
      response = await this.withTimeout(
        this.fetchImpl(url, { signal: controller.signal }),
      );
    } catch {
      return { status: "unavailable" };
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) return { status: "unavailable" };

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { status: "unavailable" };
    }

    const record = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    if (record.erro === "true") return { status: "not_found" };

    const address = parseViaCepAddress(record, cep);
    return address ? { status: "found", address } : { status: "not_found" };
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("cep_timeout")), this.timeoutMs + 100);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
}

function parseViaCepAddress(record: Record<string, unknown>, fallbackCep: string): CepAddress | null {
  const cep = readString(record, ["cep"]) ?? fallbackCep;
  const logradouro = readString(record, ["logradouro"]);
  const cidade = readString(record, ["localidade"]);
  const uf = readString(record, ["uf"]);
  const ibge = readString(record, ["ibge"]);
  if (!logradouro || !cidade || !uf || !ibge) return null;
  return {
    cep,
    logradouro,
    complemento: readString(record, ["complemento"]) ?? "",
    bairro: readString(record, ["bairro"]) ?? "",
    cidade,
    uf,
    ibge,
  };
}

function readString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}