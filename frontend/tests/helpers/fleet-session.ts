import { ROLE_PERMISSIONS, type Role } from "../../../src/modules/core-saas/permissions/catalog.js";
import { FLEET_PROFILE_SCREENS } from "../../../src/modules/core-saas/permissions/fleet-profile-policy.js";
import type { ReportNavigationSession } from "../../src/modules/navigation/report-navigation.access";

// D-DONO-0101-FROTA-TABELA-APROVADA: fixture de sess�o expl�cita; o r�tulo sozinho n�o libera Frota.
export function fleetSession(role: Role): ReportNavigationSession {
  const permissions = [...ROLE_PERMISSIONS[role]];
  const entries = Object.values(FLEET_PROFILE_SCREENS);
  return { backendRoles: [role], permissions, menu: {
    items: entries.filter(entry => permissions.includes(entry.screen) && permissions.includes(entry.read))
      .map(entry => ({ path: entry.path, status: "implemented" })),
    governedPaths: entries.map(entry => entry.path), enabledModules: ["vehicles", "telemetry", "finance", "inventory"],
  } };
}
