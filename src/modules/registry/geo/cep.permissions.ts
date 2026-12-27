import type { Permission } from "../../core-saas/permissions/catalog.js";

// B-CEP-EM-TODO-ENDERECO — quem busca o CEP: basta UMA das permissões que já deixam a pessoa gravar endereço em alguma
// tela. Nenhum perfil ganha permissão por causa disto. Tela nova com endereço: acrescente aqui a permissão que a grava.
export const CEP_LOOKUP_PERMISSIONS = [
  "geographic:read", // quem já buscava
  "impound:create", // novo processo
  "impound:update", // editar processo e pessoas do processo
  "impound:transition", // iniciar a liberação
  "release:process", // completar quem retira e dossiê da liberação
  "authority_removals:receive", // triagem do pedido da autoridade
  "parties:create",
  "parties:update",
  "parties:update_address", // corrigir o endereço da notificação
  "branches:create",
  "branches:update",
  "yard:create",
  "yard:update",
  "customers:create",
  "customers:update",
  "suppliers:create",
  "suppliers:update",
  "pois:create",
  "pois:update",
  "service_quotes:approve",
  "service_quotes:create",
  "service_quotes:update",
  "work_orders:create",
  "work_orders:update",
] as const satisfies readonly Permission[];
