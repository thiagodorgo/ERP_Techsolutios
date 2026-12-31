import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformApisPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="APIs e Credenciais" subtitle="Consulte e gerencie as credenciais de integração da plataforma." />
      <StatePanel
        tone="empty"
        title="Gestão de credenciais ainda indisponível"
        detail="A consulta, a criação e a troca de chaves de integração ainda não estão disponíveis na plataforma."
      />
    </section>
  );
}

export default PlatformApisPage;
