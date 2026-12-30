import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformPlansModulesPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Planos e Módulos" subtitle="catálogo comercial e disponibilidade de módulos" />
      <StatePanel
        tone="empty"
        title="Catálogo comercial ainda indisponível"
        detail="A consulta de preços, planos e módulos disponíveis para contratação ainda não está disponível nesta tela."
      />
    </section>
  );
}

export default PlatformPlansModulesPage;
