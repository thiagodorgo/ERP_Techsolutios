-- B-J4-FINANCEIRO-DIA (plano-B-J4-FINANCEIRO-DIA, EMENDA R2) — ESTORNO DE LANÇAMENTO SÓ PARA ADMIN DA ORG.
--
-- O QUE: remove `financial_entries:reverse` do papel GLOBAL `super_admin`.
--
-- POR QUÊ: decisoes-dono.md:1204-1206 — "Só Admin da org mantém" o estorno. super_admin (e platform_admin)
-- passam a responder 403; o catálogo entrega isso via born-block, mas em `CORE_SAAS_PERSISTENCE=prisma` quem
-- manda é a TABELA: tirar do catálogo em código não tira do banco. O guard bidirecional
-- (tests/permission-catalog-db-parity.test.ts) acusaria exatamente esta deriva.
--
-- ESCOPO: SÓ o papel global (tenant_id IS NULL). Papel por organização de mesmo nome pode ter o grant
-- LEGITIMAMENTE (customização do cliente) — retirar deles seria mexer no que é do cliente.
--
-- platform_admin NÃO entra aqui: é pseudo-papel do plano de controle, sem linha em `roles` (o seed e o
-- provisionamento o excluem), então a concessão da migração 03b para ele já era no-op no banco.
--
-- Idempotente: DELETE de linha ausente é no-op.

DELETE FROM role_permissions rp
 USING roles r, permissions p
 WHERE rp.role_id = r.id
   AND rp.permission_id = p.id
   AND r.tenant_id IS NULL
   AND r.key = 'super_admin'
   AND p.key = 'financial_entries:reverse';