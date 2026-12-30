/** Porta exclusiva da consulta CNPJ; não compartilha credencial com placa/proprietário. */
export type ReceitaCnpjAnswer = {
  readonly status: number;
  readonly result?: Record<string, unknown>;
  readonly billed?: boolean;
};

export interface ReceitaCnpjProvider {
  readonly ready: boolean;
  lookup(cnpj: string, signal: AbortSignal): Promise<ReceitaCnpjAnswer>;
}

export type SerproCnpjSecret = { readonly consumerKey: string; readonly consumerSecret: string };
/** A composição recebe um leitor do cofre. Não há credencial em opção de tela ou configuração pública. */
export type SerproCnpjSecretReader = (signal: AbortSignal) => Promise<SerproCnpjSecret | null>;
