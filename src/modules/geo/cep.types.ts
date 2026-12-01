// B-LEG-M12-11 — serviço único de CEP (emenda ENDERECO-E-CEP, D-MIG-CEP-VIACEP).
// O backend é o único que consulta o ViaCEP: nenhuma chave e nenhum dado além do CEP saem do servidor.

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
  lookup(cep: string): Promise<CepAddress>;
}

export class CepError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "CepError";
  }
}
