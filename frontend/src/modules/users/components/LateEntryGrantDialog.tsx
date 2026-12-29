import { type FormEvent, useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { grantLateEntry } from "../users.service";
import type { User, UsersApiContext } from "../users.types";

// B-LEG-M09-06d — "Liberar lançamento" fora do prazo (POST /impound-late-entry-grants). A autorização é do dia: quem
// decide a data e o alcance é o servidor. Não há leitura das liberações já dadas, então a janela não lista nenhuma.
const REFUSAL_BY_REASON: Readonly<Record<string, string>> = {
  target_not_manageable: "Esta pessoa está fora do seu alcance.",
  user_not_found: "Este usuário não foi encontrado nesta organização. Feche e atualize a lista.",
  late_entry_grant_forbidden: "O seu acesso não permite liberar lançamento. Peça ao administrador.",
};

function refusalText(failure: unknown): string {
  if (failure instanceof ApiError) {
    const known = failure.reason ? REFUSAL_BY_REASON[failure.reason] : undefined;
    if (known) return known;
    if (failure.status === 403) return REFUSAL_BY_REASON.late_entry_grant_forbidden;
  }
  return "Não foi possível liberar o lançamento. Confira a conexão e tente novamente.";
}

export function LateEntryGrantDialog({ user, context, onClose, onGranted }: {
  readonly user: User; readonly context: UsersApiContext; readonly onClose: () => void; readonly onGranted: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const dialogRoot = useRef<HTMLDivElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRoot.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => { previous?.focus(); };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!reason.trim()) { setError("Informe o motivo."); return; }
    setBusy(true); setError(null);
    try {
      await grantLateEntry(context, user.id, reason.trim());
      if (mounted.current) onGranted();
    } catch (failure) {
      if (!mounted.current) return;
      setError(refusalText(failure));
      setBusy(false);
      dialogRoot.current?.querySelector<HTMLInputElement>("input")?.focus();
    }
  }

  return <div ref={dialogRoot} className="work-order-grant-dialog"><Modal title="Liberar lançamento" size="lg" open onClose={onClose}>
    <form noValidate onSubmit={(event) => void submit(event)}>
      <p>{user.name}</p>
      {error ? <Alert title="Não foi possível concluir" tone="danger">{error}</Alert> : null}
      <div className="form-section">
        <Input id="late-entry-reason" label="Motivo" helper="Obrigatório, com até 500 caracteres." required maxLength={500}
          value={reason} onChange={(event) => setReason(event.target.value)} />
        <p><strong>Vale somente hoje.</strong> Esta pessoa poderá registrar lançamento fora do prazo até o fim do dia.</p>
      </div>
      <div className="work-order-grant-dialog__actions">
        <Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button type="submit" disabled={busy}>{busy ? "Liberando…" : "Liberar por hoje"}</Button>
      </div>
    </form>
  </Modal></div>;
}
