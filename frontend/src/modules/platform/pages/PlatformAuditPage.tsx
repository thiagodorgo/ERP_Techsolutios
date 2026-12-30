import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformAuditPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Auditoria da Plataforma" subtitle="Consulte os eventos das organizações e acompanhe as alterações." />
      <StatePanel
        tone="empty"
        title="Trilha global ainda não disponível"
        detail="Para consultar os eventos de uma organização, abra a auditoria dentro dela. A consulta conjunta de todas as organizações ainda está indisponível."
      />
    </section>
  );
}

export default PlatformAuditPage;
