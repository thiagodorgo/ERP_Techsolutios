import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformPlansModulesPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="Planos e Módulos" subtitle="catálogo comercial e disponibilidade de módulos" />
      <StatePanel
        tone="empty"
        title="Catálogo comercial ainda sem fonte"
        detail="A plataforma ainda não possui um contrato persistido para preços, planos e disponibilidade comercial de módulos. A tela não apresenta ofertas ou combinações até que esse catálogo exista no sistema."
      />
    </section>
  );
}

export default PlatformPlansModulesPage;
