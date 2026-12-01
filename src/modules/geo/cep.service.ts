import { CepError, type CepAddress, type CepProvider } from "./cep.types.js";

// B-LEG-M12-11 — serviço único de CEP: valida 8 dígitos, consulta o provedor uma vez por CEP (cache
// em memória) e traduz a queda do provedor em 503 com a instrução de digitar o endereço à mão.
export class CepService {
  private readonly cache = new Map<string, CepAddress>();

  constructor(private readonly provider: CepProvider) {}

  async lookup(rawCep: unknown): Promise<CepAddress> {
    const cep = normalizeCep(rawCep);
    const cached = this.cache.get(cep);
    if (cached) return cached;

    try {
      const address = await this.provider.lookup(cep);
      this.cache.set(cep, address);
      return address;
    } catch (error) {
      if (error instanceof CepError) throw error;
      throw new CepError(503, "CEP_UNAVAILABLE", "cep_provider_unavailable", "Não foi possível consultar o CEP agora. Digite o endereço manualmente.");
    }
  }
}

export function normalizeCep(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new CepError(400, "INVALID_CEP", "invalid_cep", "O CEP deve ter 8 dígitos.");
  }
  const digits = raw.replace(/\D/g, "");
  if (!/^\d{8}$/.test(digits)) {
    throw new CepError(400, "INVALID_CEP", "invalid_cep", "O CEP deve ter 8 dígitos.");
  }
  return digits;
}
