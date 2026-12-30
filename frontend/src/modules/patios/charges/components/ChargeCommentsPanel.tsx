import { StatePanel } from "../../../../components/patterns";
import { useState } from "react";

import { Alert, Button, Card, Checkbox, Skeleton } from "../../../../components/ui";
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
  return <Card title="Observações da cobrança">
    {!canRead ? <StatePanel tone="forbidden" title="Sem acesso às observações" detail="Você não tem permissão para consultar esta seção." /> : <>
      {loading && comments.length === 0 ? <Skeleton lines={3} /> : null}
      {error ? <Alert title="Observações indisponíveis" tone="warning">{error} <Button type="button" size="sm" onClick={onRetry}>Tentar novamente</Button></Alert> : null}
      {!loading && comments.length === 0 ? <StatePanel tone="empty" title="Nenhuma observação" detail="As observações registradas aparecem aqui." /> : null}
      <ul>{comments.map((comment) => <li key={comment.id}>
        <strong>{comment.authorName}</strong> · <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt)}</time>
        {comment.alert ? <span role="status"> · Alerta</span> : null}
        <p>{comment.body}</p>
      </li>)}</ul>
      {canCreate ? <ChargeCommentForm label="Nova observação" saving={saving} onCreate={onCreate} /> : null}
    </>}
  </Card>;
}

export function ChargeCommentForm({ label, saving, onCreate }: {
  readonly label: string;
  readonly saving: boolean;
  readonly onCreate: (body: string, alert: boolean) => Promise<boolean>;
}) {
  const [body, setBody] = useState("");
  const [alert, setAlert] = useState(false);
  const overLimit = [...body.trim()].length > 2000;

  return (
    <form
      className="m03-charge-comment-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving || overLimit || !body.trim()) return;
        void onCreate(body, alert).then((ok) => {
          if (ok) {
            setBody("");
            setAlert(false);
          }
        });
      }}
    >
      <label className="ui-field">
        <span>{label}</span>
        <textarea className="ui-input" rows={3} required aria-invalid={overLimit} value={body} onChange={(event) => setBody(event.currentTarget.value)} />
      </label>
      {overLimit ? <p role="alert">Use até 2.000 caracteres na observação.</p> : null}
      <div className="m03-charge-comment-form__actions">
        <Checkbox label="Marcar como alerta" checked={alert} onChange={(event) => setAlert(event.currentTarget.checked)} />
        <Button type="submit" size="sm" disabled={saving || overLimit || !body.trim()}>Registrar observação</Button>
      </div>
    </form>
  );
}
