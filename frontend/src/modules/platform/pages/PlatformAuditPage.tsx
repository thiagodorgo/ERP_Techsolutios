import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformAuditPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Auditoria da Plataforma" subtitle="trilha global de eventos da plataforma" />
      <StatePanel
        tone="empty"
        title="Auditoria global ainda indisponível"
        detail="Para consultar os eventos de uma organização, abra a auditoria dentro dela. A consulta conjunta de todas as organizações ainda está indisponível."
      />
    </section>
  );
}

export default PlatformAuditPage;
