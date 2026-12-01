import { CepError, type CepAddress, type CepProvider } from "./cep.types.js";

// B-LEG-M12-11 — provedor ViaCEP. O timeout (3 s) e o parse do corpo ficam aqui: a rede real só é
// exercida quando o app usa o provedor default; os testes injetam um provedor falso (nenhuma chamada
// real em CI). `fetchImpl` é injetável para medir o comportamento sem rede.

export type FetchResponseLike = {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
};

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<FetchResponseLike>;

export type ViaCepProviderOptions = {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: FetchLike;
};

const DEFAULT_BASE_URL = "https://viacep.com.br/ws";
const DEFAULT_TIMEOUT_MS = 3000;

export class ViaCepProvider implements CepProvider {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: ViaCepProviderOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  async lookup(cep: string): Promise<CepAddress> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/${cep}/json/`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: FetchResponseLike;
    try {
      response = await this.fetchImpl(url, {
        headers: { Accept: "application/json", "User-Agent": "erp-techsolutions" },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new CepError(503, "CEP_UNAVAILABLE", "cep_provider_unavailable", "Não foi possível consultar o CEP agora. Digite o endereço manualmente.");
    }

    const body = await response.json() as Record<string, unknown>;
    if (body.erro === "true" || body.erro === true) {
      throw new CepError(404, "CEP_NOT_FOUND", "cep_not_found", "CEP não encontrado.");
    }

    return {
      cep,
      logradouro: readText(body.logradouro),
      complemento: readText(body.complemento),
      bairro: readText(body.bairro),
      cidade: readText(body.localidade),
      uf: readText(body.uf).toUpperCase(),
      ibge: readText(body.ibge),
    };
  }
}

function readText(value: unknown): string {
  return typeof value === "string" ? value : "";
}
