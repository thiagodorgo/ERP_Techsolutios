// Ordem de aquisição das tabelas RBAC compartilhadas. LOCK não cria o instantâneo de
// REPEATABLE READ: o drill só o cria depois de obter TODAS as travas.
export const RBAC_MIGRATION_LOCK_SQL =
  "LOCK TABLE permissions, roles, role_permissions IN SHARE ROW EXCLUSIVE MODE";

// Escritores comuns continuam concorrentes entre si (ROW EXCLUSIVE é compatível
// consigo mesmo), mas entram pela mesma tabela antes de qualquer escrita/limpeza.
export const RBAC_WRITE_LOCK_SQL =
  "LOCK TABLE permissions, roles, role_permissions IN ROW EXCLUSIVE MODE";
