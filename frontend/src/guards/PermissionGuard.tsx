import { useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";

import { ErrorState, Skeleton } from "../components/ui";
import { useAuth } from "../providers/AuthProvider";
import { usePermissions } from "../providers/PermissionProvider";

export function PermissionGuard({
  children,
  permissions,
  requireExplicitPermission = false,
}: {
  children: ReactNode;
  permissions: string[];
  requireExplicitPermission?: boolean;
}) {
  const { isAuthenticated, isLoading } = useAuth();
  const { hasAny, permissions: effectivePermissions, screenAccessLoading, screenAccessError, retryScreenAccess } = usePermissions();
  const [retrying, setRetrying] = useState(false);
  // Só as guardas de tela esperam o menu (fail-closed): chave de ação continua decidida pela sessão.
  const guardsScreen = permissions.some((permission) => permission.startsWith("screen:"));

  if (isLoading) {
    return null;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  // Enquanto o menu (autoridade do conjunto de telas) carrega, a tela protegida NÃO monta.
  if (guardsScreen && screenAccessLoading) {
    return (
      <div className="ps-conteudo__rolagem" data-testid="screen-access-skeleton">
        <Skeleton lines={6} />
      </div>
    );
  }

  // Se o menu falhou, mostra erro com nova tentativa e também NÃO monta (nunca libera por falta de dado).
  if (guardsScreen && screenAccessError) {
    return (
      <ErrorState
        title="Não foi possível carregar seus acessos"
        detail={screenAccessError.message}
        actionLabel={retrying ? "Tentando…" : "Tentar novamente"}
        onAction={() => {
          setRetrying(true);
          void retryScreenAccess().finally(() => setRetrying(false));
        }}
      />
    );
  }

  const allowed = requireExplicitPermission
    ? permissions.some((permission) => effectivePermissions.includes(permission))
    : hasAny(permissions);
  if (!allowed) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        detail="Seu usuário não possui permissão para visualizar esta área."
      />
    );
  }

  return <>{children}</>;
}