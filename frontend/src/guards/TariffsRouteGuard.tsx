import type { ReactNode } from "react";

import { GovernedMenuRouteGuard } from "./GovernedMenuRouteGuard";

export function TariffsRouteGuard({ children }: { readonly children: ReactNode }) {
  return <GovernedMenuRouteGuard path="/cadastros/tarifas">{children}</GovernedMenuRouteGuard>;
}
