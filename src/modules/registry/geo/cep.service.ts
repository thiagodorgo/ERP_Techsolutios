import { env } from "../../../config/env.js";
import { ViaCepProvider, type CepProvider } from "./cep.provider.js";
import { CepError, type CepAddress } from "./cep.types.js";

export class CepService {
  constructor(private readonly provider: CepProvider) {}

  async lookupByCep(rawCep: string): Promise<CepAddress> {
    const cep = parseCep(rawCep);
    const result = await this.provider.lookup(cep);
    if (result.status === "not_found") {
      throw new CepError(404, "CEP_NOT_FOUND", "not_found", "CEP não encontrado.");
    }
    if (result.status === "unavailable") {
      throw new CepError(503, "CEP_PROVIDER_UNAVAILABLE", "provider_unavailable", "Consulta de CEP indisponível; digite o endereço à mão.");
    }
    return result.address;
  }
}

export function parseCep(rawCep: unknown): string {
  const normalized = typeof rawCep === "string" ? rawCep.replace(/\D/g, "") : "";
  if (!/^[0-9]{8}$/.test(normalized)) {
    throw new CepError(400, "CEP_INVALID", "invalid_cep", "CEP deve ter 8 dígitos.");
  }
  return normalized;
}

let defaultServicePromise: Promise<CepService> | undefined;

export function createCepService(provider: CepProvider): CepService {
  return new CepService(provider);
}

export async function createDefaultCepService(): Promise<CepService> {
  defaultServicePromise ??= createViaCepService();
  return defaultServicePromise;
}

async function createViaCepService(): Promise<CepService> {
  return new CepService(
    new ViaCepProvider({
      baseUrl: env.CEP_PROVIDER_BASE_URL,
      timeoutMs: env.CEP_TIMEOUT_MS,
    }),
  );
}