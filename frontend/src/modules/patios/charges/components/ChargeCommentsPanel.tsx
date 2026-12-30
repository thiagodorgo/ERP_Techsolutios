import { useState } from "react";

import { Alert, Button, Card, EmptyState, Skeleton } from "../../../../components/ui";
import { formatDateTime } from "../charges.adapter";
import type { ChargeCommentView } from "../charges.types";

export function ChargeCommentsPanel({ comments, loading, error, saving, canRead, canCreate, onRetry, onCreate }: {
  readonly comments: readonly ChargeCommentView[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly saving: boolean;
  readonly canRead: boolean;
  readonly canCreate: boolean;
  readonly onRetry: () => void;
  readonly onCreate: (body: string, alert: boolean) => Promise<boolean>;
}) {
  const [body, setBody] = useState("");
  const [alert, setAlert] = useState(false);
  const overLimit = [...body.trim()].length > 2000;
  return <Card title="Observações da cobrança">
    {!canRead ? <EmptyState title="Sem acesso às observações" detail="Você não tem permissão para consultar esta seção." /> : <>
      {loading && comments.length === 0 ? <Skeleton lines={3} /> : null}
      {error ? <Alert title="Observações indisponíveis" tone="warning">{error} <Button type="button" size="sm" onClick={onRetry}>Tentar novamente</Button></Alert> : null}
      {!loading && comments.length === 0 ? <EmptyState title="Nenhuma observação" detail="As observações registradas aparecem aqui." /> : null}
      <ul>{comments.map((comment) => <li key={comment.id}>
        <strong>{comment.authorName}</strong> · <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt)}</time>
        {comment.alert ? <span role="status"> · Alerta</span> : null}
        <p>{comment.body}</p>
      </li>)}</ul>
      {canCreate ? <form onSubmit={(event) => { event.preventDefault(); if (overLimit) return; void onCreate(body, alert).then((ok) => { if (ok) { setBody(""); setAlert(false); } }); }}>
        <label htmlFor="charge-comment-body">Nova observação</label>
        <textarea id="charge-comment-body" required aria-invalid={overLimit} value={body} onChange={(event) => setBody(event.currentTarget.value)} />
        {overLimit ? <p role="alert">Use até 2.000 caracteres na observação.</p> : null}
        <label><input type="checkbox" checked={alert} onChange={(event) => setAlert(event.currentTarget.checked)} /> Marcar como alerta</label>
        <Button type="submit" size="sm" disabled={saving || overLimit || !body.trim()}>Registrar observação</Button>
      </form> : null}
    </>}
  </Card>;
}
