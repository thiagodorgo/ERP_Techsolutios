export type CepAddress = {
  readonly cep: string;
  readonly logradouro: string;
  readonly complemento: string;
  readonly bairro: string;
  readonly cidade: string;
  readonly uf: string;
  readonly ibge: string;
};

export interface CepProvider {
  lookup(cep: string): Promise<CepAddress | undefined>;
}

export class CepError extends Error {
  constructor(readonly statusCode: number, readonly reason: string, message: string) {
    super(message);
    this.name = "CepError";
  }
}

export class ViaCepProvider implements CepProvider {
  async lookup(cep: string): Promise<CepAddress | undefined> {
    let response: Response;
    try {
      response = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(3_000) });
    } catch {
      throw new CepError(503, "cep_provider_unavailable", "Serviço de CEP indisponível; digite o endereço manualmente.");
    }
    if (!response.ok) throw new CepError(503, "cep_provider_unavailable", "Serviço de CEP indisponível; digite o endereço manualmente.");
    let body: Record<string, unknown>;
    try {
      body = await response.json() as Record<string, unknown>;
    } catch {
      throw new CepError(503, "cep_provider_unavailable", "Serviço de CEP indisponível; digite o endereço manualmente.");
    }
    if (body.erro === true || body.erro === "true") return undefined;
    return {
      cep,
      logradouro: text(body.logradouro),
      complemento: text(body.complemento),
      bairro: text(body.bairro),
      cidade: text(body.localidade),
      uf: text(body.uf).toUpperCase(),
      ibge: text(body.ibge),
    };
  }
}

export class CepService {
  private readonly cache = new Map<string, CepAddress>();
  constructor(private readonly provider: CepProvider = new ViaCepProvider()) {}

  async lookup(rawCep: string): Promise<CepAddress> {
    const cep = rawCep.replace(/\D/g, "");
    if (!/^\d{8}$/.test(cep)) throw new CepError(400, "invalid_cep", "CEP deve ter 8 dígitos.");
    const cached = this.cache.get(cep);
    if (cached) return cached;
    const address = await this.provider.lookup(cep);
    if (!address) throw new CepError(404, "cep_not_found", "CEP não encontrado.");
    this.cache.set(cep, address);
    return address;
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
