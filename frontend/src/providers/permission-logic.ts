import { isPlatformAdmin } from "../navigation/types";
import type { UserRole } from "../modules/auth/types";

// B-TELAS-PERMISSAO-POR-USUARIO-b — a decisão pura de permissão, separada do hook para ser testável sem
// renderizar React (o harness do frontend é `node --test`, sem renderizador). É o predicado único de menu,
// atalho, busca, abas, botões e rotas:
//   · chave `screen:*` decide SÓ pelo conjunto efetivo vindo do menu (`allowedScreenPermissions`), já com
//     `deny` aplicado e a derivação por módulo+ação — SEM bypass de administrador de plataforma;
//   · chave de ação continua como sempre (pertence ao papel OU é administrador de plataforma).

export type PermissionDecisionInput = {
  readonly roles: readonly UserRole[];
  readonly permissions: readonly string[];
  readonly allowedScreenPermissions: ReadonlySet<string>;
};

export function canPermission(permission: string, input: PermissionDecisionInput): boolean {
  if (permission.startsWith("screen:")) return input.allowedScreenPermissions.has(permission);
  return input.permissions.includes(permission) || isPlatformAdmin({ roles: [...input.roles], permissions: [...input.permissions] });
}

export function hasAnyPermission(requiredPermissions: readonly string[], input: PermissionDecisionInput): boolean {
  return requiredPermissions.some((permission) => canPermission(permission, input));
}