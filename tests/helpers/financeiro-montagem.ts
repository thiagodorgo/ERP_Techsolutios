// B-J4 (EM-J4-TESTES, EV-4) — a montagem que os testes financeiros anteriores ao pátio passaram a precisar. Só isto:
//   ORG   — concessão da organização inteira: dinheiro sem pátio só aparece a quem a tem (D-DONO-2112, item 17);
//   CAIXA — caixa aberto do pátio e da conta: receber em dinheiro no balcão o exige (D-DONO-2212-CINCO, item 3).
type Executor = { $executeRawUnsafe(query: string, ...values: unknown[]): PromiseLike<number> };
type Cliente = Executor & { $transaction(work: (tx: any) => Promise<void>): Promise<void> };

/** Vale também com papel sem bypass: a organização entra no contexto antes da escrita. */
function naOrganizacao(client: Cliente, tenantId: string, work: (tx: Executor) => Promise<void>): Promise<void> {
  return client.$transaction(async (tx: Executor) => {
    await tx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantId);
    await work(tx);
  });
}

/** ORG. Cria a linha do usuário quando o teste usa um UUID solto como ator. */
export function concederOrganizacao(client: Cliente, tenantId: string, userId: string): Promise<void> {
  return naOrganizacao(client, tenantId, async (tx) => {
    await tx.$executeRawUnsafe(
      "INSERT INTO users (id, tenant_id, name, email) VALUES ($1::uuid, $2::uuid, 'Ator do teste', $3) ON CONFLICT (id) DO NOTHING",
      userId,
      tenantId,
      `montagem-${userId}@example.invalid`,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid
        WHERE NOT EXISTS (SELECT 1 FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND scope_type = 'ORGANIZATION')`,
      tenantId,
      userId,
    );
  });
}

/** CAIXA. Abre um caixa em cada pátio que já recebe nesta conta. */
export function abrirCaixa(client: Cliente, tenantId: string, accountId: string): Promise<void> {
  return naOrganizacao(client, tenantId, async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO financial_cash_sessions (tenant_id, yard_id, account_id, opening_amount, opened_by)
       SELECT y.tenant_id, y.id, $2::uuid, 0, $2::uuid FROM yards y
        WHERE y.tenant_id = $1::uuid AND y.financial_account_id = $2::uuid
          AND NOT EXISTS (SELECT 1 FROM financial_cash_sessions s WHERE s.tenant_id = y.tenant_id AND s.yard_id = y.id AND s.account_id = $2::uuid AND s.status = 'open')`,
      tenantId,
      accountId,
    );
  });
}

/** Limpeza das duas: DEPOIS de financial_entries, ANTES de yards, financial_accounts e users (chaves RESTRICT). */
export async function limparMontagem(client: Executor, tenantId: string): Promise<void> {
  await client.$executeRawUnsafe("DELETE FROM financial_cash_sessions WHERE tenant_id = $1::uuid", tenantId);
  await client.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid", tenantId);
}
