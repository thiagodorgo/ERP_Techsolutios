// Ω5P PR-17b — S2+C2 (junta-5 UNÂNIME, requisito OBRIGATÓRIO — convergência agente-secops + critico-adversarial):
// SEMÁFORO GLOBAL por processo da API. O trabalho do portal ocupa uma vaga até o evento close
// do filho, inclusive se a resposta pública já venceu o prazo. A requisição acima de N recebe 503
// imediato, sem fila.
//
// N=3 — dado o volume BAIXO do owner-portal (superfície pública de consulta, não um pipeline de mídia em massa);
// number explícito exigido pelo crítico (C2). Zero dependência nova (contador in-process).

export const PHOTO_PIPELINE_MAX_CONCURRENCY = 3;

// 503 genérico — nunca detalha "quantas decodificações estão em curso" (§2.8 anti-fingerprinting de carga).
export class PhotoConcurrencySaturatedError extends Error {
  constructor() {
    super("Muitas solicitações de imagem em processamento no momento. Tente novamente em instantes.");
    this.name = "PhotoConcurrencySaturatedError";
  }
}

export class PhotoConcurrencyGuard {
  private inFlight = 0;

  constructor(private readonly maxConcurrency: number = PHOTO_PIPELINE_MAX_CONCURRENCY) {}

  get inFlightCountForTests(): number {
    return this.inFlight;
  }

  // Admite a task SÓ se houver folga (peek+incremento síncronos — sem corrida entre o check e o incremento, pois
  // o event loop é single-thread e nenhum `await` ocorre entre a leitura de `inFlight` e o `+= 1`). Estourou →
  // rejeita IMEDIATAMENTE com PhotoConcurrencySaturatedError (nunca enfileira).
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.inFlight >= this.maxConcurrency) {
      throw new PhotoConcurrencySaturatedError();
    }
    this.inFlight += 1;
    try {
      return await task();
    } finally {
      this.inFlight -= 1;
    }
  }
}

// Singleton do processo — TODAS as leituras de foto do owner-portal (qualquer sessão/processo) compartilham o
// MESMO semáforo, porque a contenção é de CPU do processo Node, não de um recurso por-tenant.
export const defaultPhotoConcurrencyGuard = new PhotoConcurrencyGuard();
