import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { grantPickupCorrection, readPickupCorrectionGrant, revokePickupCorrection } from "../users.service";
import type { User, UserPermissionGrant, UsersApiContext } from "../users.types";

export function PermissoesExtrasDialog({ user, context, onClose }: {
  readonly user: User;
  readonly context: UsersApiContext;
  readonly onClose: () => void;
}) {
  const [grant, setGrant] = useState<UserPermissionGrant | null>();
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revocationReason, setRevocationReason] = useState("");
  const [revision, setRevision] = useState(0);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.current?.querySelector("button")?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    let current = true;
    setGrant(undefined);
    setError("");
    setConfirmed(false);
    readPickupCorrectionGrant(context, user.id).then((result) => {
      if (current) setGrant(result);
    }).catch(() => {
      if (current) setError("Não foi possível consultar a permissão. Tente novamente.");
    });
    return () => { current = false; };
  }, [context, user.id, revision]);

  async function save() {
    if (saving) return;
    if (!reason.trim()) {
      setError("Informe o motivo.");
      return;
    }
    const date = expiry ? new Date(expiry) : null;
    if (date && !(date.getTime() > Date.now())) {
      setError("Informe uma validade futura.");
      return;
    }
    const expiresAt = date?.toISOString() ?? null;
    setSaving(true);
    setError("");
    try {
      const result = await grantPickupCorrection(context, user.id, reason.trim(), expiresAt);
      setGrant(result);
      if (result?.effect === "allow" && result.expiresAt === expiresAt) {
        setConfirmed(true);
      } else {
        setError("A consulta não confirmou a concessão solicitada. Confira a permissão e tente novamente.");
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.reason === "allow_expiration_required") {
        setError("Informe a validade. O servidor exige uma data para esta permissão.");
      } else {
        setGrant(undefined);
        setError("Não foi possível confirmar a concessão. Consulte novamente antes de tentar outra vez.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function revoke() {
    if (saving || grant?.effect !== "allow") return;
    if (!revocationReason.trim()) {
      setError("Informe o motivo.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await revokePickupCorrection(context, user.id, grant.id, revocationReason.trim());
      setGrant(result);
      setConfirmed(false);
      if (result?.id === grant.id) setError("A consulta não confirmou a revogação. Confira a permissão e tente novamente.");
    } catch {
      setGrant(undefined);
      setError("Não foi possível confirmar a revogação. Consulte novamente antes de tentar outra vez.");
    } finally {
      setRevoking(false);
      setRevocationReason("");
      setSaving(false);
    }
  }

  return (
    <div ref={root}>
      <Modal title={revoking ? "Revogar concessão" : "Permissões extras"} size="lg" open onClose={onClose}>
        <p>{user.name}</p>
        <h3>Corrigir autorização de retirada do leilão</h3>
        {grant === undefined && !error ? <p role="status">Consultando permissão…</p> : null}
        {grant === null ? <p>Sem concessão ativa</p> : null}
        {grant ? (
          <p role="status">
            {grant.effect === "deny" ? "Permissão bloqueada" : confirmed ? "Permissão concedida" : "Concessão ativa"}
            {grant.expiresAt ? ` até ${new Date(grant.expiresAt).toLocaleString("pt-BR")}` : " sem prazo"}
          </p>
        ) : null}
        {error ? <Alert title="Não foi possível concluir" tone="danger">{error}</Alert> : null}
        {revoking ? (
          <>
            <p>Revogar a concessão de correção da autorização de retirada?</p>
            <Input label="Motivo" type="text" required value={revocationReason} disabled={saving}
              onChange={(event) => setRevocationReason(event.target.value)} />
          </>
        ) : grant === null ? (
          <div className="form-section">
            <div className="form-grid">
              <Input label="Motivo" type="text" required value={reason} disabled={saving}
                onChange={(event) => setReason(event.target.value)} />
              <Input label="Validade (opcional)" type="datetime-local" value={expiry} disabled={saving}
                onChange={(event) => setExpiry(event.target.value)} />
            </div>
          </div>
        ) : null}
        <div className="work-order-grant-dialog__actions">
          {revoking ? (
            <>
              <Button type="button" variant="ghost" disabled={saving} onClick={() => {
                setRevoking(false);
                setRevocationReason("");
                setError("");
              }}>Cancelar</Button>
              <Button type="button" variant="danger" disabled={saving} onClick={() => void revoke()}>
                {saving ? "Revogando…" : "Confirmar revogação"}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="secondary" onClick={onClose}>Fechar</Button>
              {grant === null ? (
                <Button type="button" disabled={saving} onClick={() => void save()}>{saving ? "Salvando…" : "Conceder"}</Button>
              ) : error ? (
                <Button type="button" onClick={() => setRevision((value) => value + 1)}>Consultar novamente</Button>
              ) : grant?.effect === "allow" ? (
                <Button type="button" variant="danger" disabled={saving} onClick={() => setRevoking(true)}>Revogar concessão</Button>
              ) : null}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
