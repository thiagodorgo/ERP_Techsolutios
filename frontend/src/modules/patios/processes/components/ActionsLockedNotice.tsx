import { Alert, Button } from "../../../../components/ui";

/** O histórico do processo não foi lido agora: os atos ficam à vista, travados, e o que já foi digitado não se perde. */
export function ActionsLockedNotice({ onRetry }: { readonly onRetry?: () => void }) {
  return (
    <>
      <Alert title="Ações travadas" tone="warning">
        Não foi possível ler o histórico do processo, e sem ele não se sabe se há bloqueio. As ações voltam quando a leitura voltar.
      </Alert>
      {onRetry ? <div><Button type="button" size="sm" variant="secondary" onClick={onRetry}>Ler de novo para liberar as ações</Button></div> : null}
    </>
  );
}
