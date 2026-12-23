import { isMockMode } from "../../../config/env";
import { apiData, ApiError } from "../../../services/api/client";
import type { CepAddress, CepApiContext, CepLookupResult } from "./cep.types";

// Consulta o serviço único de CEP do backend (GET /api/v1/geo/cep/:cep). Valida 8 dígitos
// localmente e traduz o erro do servidor para a mensagem do operador. Em modo mock não chama
// rede (nada de chamada real no CI).
export async function lookupCep(context: CepApiContext, rawCep: string): Promise<CepLookupResult> {
  const cep = rawCep.replace(/\D/g, "");
  if (!/^[0-9]{8}$/.test(cep)) {
    return { status: "invalid", message: "CEP deve ter 8 dígitos." };
  }

  if (isMockMode()) {
    return { status: "unavailable", message: "Busca de CEP indisponível no modo demonstração; digite o endereço à mão." };
  }

  try {
    const address = await apiData<CepAddress>(`/geo/cep/${cep}`, context);
    return { status: "found", address };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { status: "not_found", message: "CEP não encontrado." };
    }
    if (error instanceof ApiError && error.status === 503) {
      return { status: "unavailable", message: "Consulta de CEP indisponível; digite o endereço à mão." };
    }
    return { status: "unavailable", message: "Não foi possível consultar o CEP; digite o endereço à mão." };
  }
}