// B-LEG-M12-01 (emenda ENDERECO-E-CEP, item 1) — endereço devolvido pelo serviço único de CEP.
export type CepAddress = {
  readonly cep: string;
  readonly logradouro: string;
  readonly complemento: string;
  readonly bairro: string;
  readonly cidade: string;
  readonly uf: string;
  readonly ibge: string;
};

export type CepApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Resultado da consulta ao serviço de CEP. `invalid` é a validação local dos 8 dígitos;
// `not_found` é o CEP inexistente (404); `unavailable` é a falha de rede/provedor (503) —
// nestes dois últimos, o operador digita o endereço à mão.
export type CepLookupResult =
  | { readonly status: "found"; readonly address: CepAddress }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "not_found"; readonly message: string }
  | { readonly status: "unavailable"; readonly message: string };