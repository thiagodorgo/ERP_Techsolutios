import { PageHeader, StatePanel } from "../../../components/patterns";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { canManageAppMap } from "../navigation-settings.service";
import { PlatformAppMapCard } from "./PlatformAppMapCard";

export const PLATFORM_HONEST_STOP = true;

export function PlatformSettingsPage() {
  const { session } = useAuth();
  const { permissions } = usePermissions();
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Configurações da Plataforma" subtitle="Defina as regras de acesso e os prazos de retenção de dados." />
      {canManageAppMap(session?.user.backendRoles ?? [], permissions) ? <PlatformAppMapCard /> : null}
      <StatePanel
        tone="empty"
        title="Configurações globais ainda não disponíveis"
        detail="A autenticação adicional e os prazos de retenção ainda não são configurados por esta tela."
      />
    </section>
  );
}

export default PlatformSettingsPage;
