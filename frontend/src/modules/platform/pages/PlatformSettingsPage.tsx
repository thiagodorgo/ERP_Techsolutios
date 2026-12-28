import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformSettingsPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Configurações da Plataforma" subtitle="governança global do serviço" />
      <StatePanel
        tone="empty"
        title="Configurações globais ainda sem fonte"
        detail="Ainda não existe configuração persistida para autenticação adicional, retenção ou modos globais de operação. Nenhum controle aparece ligado e nenhuma alteração é oferecida enquanto o sistema não guardar esses valores."
      />
    </section>
  );
}

export default PlatformSettingsPage;
