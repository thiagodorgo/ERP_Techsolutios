import { PageHeader, StatePanel } from "../../../components/patterns";

export const PLATFORM_HONEST_STOP = true;

export function PlatformApisPage() {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title="APIs e Credenciais" subtitle="integrações e credenciais administradas pela plataforma" />
      <StatePanel
        tone="empty"
        title="Gestão de credenciais ainda indisponível"
        detail="Ainda não existe uma fonte administrativa para listar, criar ou rotacionar credenciais da plataforma. Nenhuma chave ou integração é exibida até que esse contrato seja implementado e auditado."
      />
    </section>
  );
}

export default PlatformApisPage;
