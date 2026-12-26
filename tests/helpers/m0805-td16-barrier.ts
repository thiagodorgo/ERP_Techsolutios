export type Activity = { pid: number; query: string };
export async function waitForProcessLock(read: () => Promise<Activity[]>, ended: () => Promise<string | undefined>, deadline: number): Promise<Activity> {
  while (true) {
    const rows = await read();
    const waiting = rows.find(({ query }) => /^\s*SELECT\s+custody_seq_head\s*,\s*custody_hash_head\s+FROM\s+impound_processes\s+WHERE\s+tenant_id\s*=\s*\$1::uuid\s+AND\s+id\s*=\s*\$2::uuid\s+FOR\s+UPDATE\s*;?\s*$/i.test(query));
    if (waiting) return waiting;
    const result = await ended();
    if (result !== undefined) throw new Error(`o create terminou sem esperar a transação que segura o processo: ${result}`);
    if (Date.now() > deadline) throw new Error("barreira não apareceu em 30 s");
  }
}
