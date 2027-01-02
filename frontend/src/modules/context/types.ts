import type { UserRole } from "../auth/types";

export type TenantContext = {
  tenantId: string;
  tenantName: string;
  tenantStatus: "active" | "blocked";
  branchId: string;
  branchName: string;
  role: UserRole;
  /** O nome do perfil para mostrar. `role` é aproximado (junta perfis diferentes) e não serve de texto. */
  roleName?: string;
  permissions: string[];
  enabledModules?: string[];
  scope: "tenant" | "branch" | "team";
};
