import { databaseErrorCodes } from "../inventory/inventory-prisma.repository.js";
import { ledgerConflictError } from "./financial-entry.repository.js";

// B-GRV-FIN-DEADLOCK-BAIXA-ESTORNO — a rede das portas que gravam em `financial_entries`. A ordem única das travas é o que
// evita o ciclo; isto só cobre o conflito que ainda escapar, para o usuário nunca ver um 400 por causa de outra pessoa.
//
// Entram SÓ os códigos em que o banco já desfez a transação inteira: 40P01 (deadlock), 40001 (serialização) e P2034 (os
// dois, na forma do Prisma). P2028 (prazo da transação) e queda de conexão ficam FORA: ali pode não dar para saber se gravou.
const LEDGER_CONFLICT_CODES: ReadonlySet<string> = new Set(["40P01", "40001", "P2034"]);
export const LEDGER_MAX_ATTEMPTS = 3;

/** Repete SÓ o que o banco já desfez inteiro. `attempt` tem de abrir a própria transação e só escrever no banco. */
export async function runLedgerWrite<T>(attempt: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!databaseErrorCodes(error).some((code) => LEDGER_CONFLICT_CODES.has(code))) throw error;
      if (n >= LEDGER_MAX_ATTEMPTS) throw ledgerConflictError();
      await new Promise((resolve) => setTimeout(resolve, n * 25 + Math.floor(Math.random() * 25)));
    }
  }
}
