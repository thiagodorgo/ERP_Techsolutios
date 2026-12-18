import {
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from "../../src/modules/core-saas/permissions/catalog.js";
import { FLEET_SCREEN_PERMISSION_KEYS } from "../../src/modules/core-saas/permissions/legacy-access.catalog.js";

/** Route suites model actors that already received the audited per-user screen grants. */
export function grantFleetScreensForRouteTests(): void {
  for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
    const permissions = ROLE_PERMISSIONS[role] as Permission[];
    for (const screen of FLEET_SCREEN_PERMISSION_KEYS) {
      if (!permissions.includes(screen)) permissions.push(screen);
    }
  }
}
