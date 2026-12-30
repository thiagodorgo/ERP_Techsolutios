import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformSettingsPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Configurações da Plataforma" subtitle="governança global do serviço" />
      <StatePanel
        tone="empty"
        title="Configurações globais ainda indisponíveis"
        detail="A plataforma ainda não permite configurar a autenticação adicional, os prazos de retenção e os modos de operação por esta tela."
      />
    </section>
  );
}

export default PlatformSettingsPage;
