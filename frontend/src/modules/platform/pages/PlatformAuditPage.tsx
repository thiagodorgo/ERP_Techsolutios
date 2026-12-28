import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformAuditPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Auditoria da Plataforma" subtitle="trilha global de eventos da plataforma" />
      <StatePanel
        tone="empty"
        title="Trilha global ainda sem fonte"
        detail="A plataforma ainda não oferece uma consulta consolidada de auditoria entre organizações. A auditoria por organização continua disponível dentro do respectivo contexto. Esta tela permanece sem indicadores ou eventos até existir uma fonte global real."
      />
    </section>
  );
}

export default PlatformAuditPage;
