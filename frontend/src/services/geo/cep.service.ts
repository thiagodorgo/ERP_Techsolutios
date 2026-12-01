import { apiData } from "../api/client";

// B-LEG-M12-11 — consulta única de CEP (emenda ENDERECO-E-CEP). O frontend NUNCA chama o ViaCEP
// direto: só o backend consulta, e aqui só trafega o endereço resolvido.

export type CepAddress = {
  readonly cep: string;
  readonly logradouro: string;
  readonly complemento: string;
  readonly bairro: string;
  readonly cidade: string;
  readonly uf: string;
  readonly ibge: string;
};

export async function lookupCep(cep: string): Promise<CepAddress> {
  return apiData<CepAddress>(`/geo/cep/${encodeURIComponent(cep)}`);
}

/** Traduz a resposta do backend para o formato de endereço dos cadastros (logradouro→street etc.). */
export function addressFromCep(
  address: CepAddress,
  previousComplement: string | null = null,
): {
  readonly postalCode: string;
  readonly street: string;
  readonly complement: string | null;
  readonly district: string;
  readonly city: string;
  readonly cityIbge: string;
  readonly state: string;
} {
  return {
    postalCode: address.cep,
    street: address.logradouro,
    complement: address.complemento ? address.complemento : previousComplement,
    district: address.bairro,
    city: address.cidade,
    cityIbge: address.ibge,
    state: address.uf,
  };
}
