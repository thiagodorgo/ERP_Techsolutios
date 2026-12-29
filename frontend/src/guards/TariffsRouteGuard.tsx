import type { ReactNode } from "react";
import { useOutletContext } from "react-router-dom";

import { ErrorState } from "../components/ui";
import { canAccessTariffs } from "../layouts/appSidebarNav";
import type { ReportNavigationOutletContext } from "../modules/navigation/report-navigation.access";

export function TariffsRouteGuard({ children }: { readonly children: ReactNode }) {
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();
  if (navigation?.navigationLoading) return null;
  return navigation && canAccessTariffs(navigation.reportSession.menu)
    ? <>{children}</>
    : <ErrorState title="Acesso não autorizado" detail="Seu usuário não possui permissão para visualizar esta área." />;
}
