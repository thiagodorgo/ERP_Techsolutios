import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Modal } from "../../../components/ui";
import { listWorkOrderCreateGrants, setWorkOrderCreateGrant } from "../users.service";
import type { User, UsersApiContext, WorkOrderCreateGrant } from "../users.types";

export function WorkOrderCreateGrantDialog({ user, context, baseAllowed, onClose }: {
  readonly user: User; readonly context: UsersApiContext; readonly baseAllowed: boolean; readonly onClose: () => void;
}) {
  const [grants, setGrants] = useState<WorkOrderCreateGrant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const mounted = useRef(true);
  const dialogRoot = useRef<HTMLDivElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRoot.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { previous?.focus(); };
  }, []);
  useEffect(() => {
    let active = true;
    setGrants(null);
    listWorkOrderCreateGrants(context, user.id).then((result) => { if (active) { setGrants(result); setError(null); } })
      .catch(() => { if (active) setError("Não foi possível consultar a liberação."); });
    return () => { active = false; };
  }, [context, user.id, revision]);
  const now = Date.now();
  const live = (grants ?? []).filter((grant) => !grant.revokedAt && Date.parse(grant.startsAt) <= now && (!grant.expiresAt || Date.parse(grant.expiresAt) > now));
  const denied = live.some((grant) => grant.effect === "deny");
  const effective = !denied && (baseAllowed || live.some((grant) => grant.effect === "allow"));

  async function change(effect: "allow" | "deny") {
    if (!reason.trim()) { setError("Informe o motivo."); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      const opposite = grants?.find((grant) => !grant.revokedAt && grant.effect !== effect);
      const result = await setWorkOrderCreateGrant(context, user.id, effect, reason.trim(), expiry ? new Date(expiry).toISOString() : null, opposite?.id, () => mounted.current);
      if (!mounted.current) return;
      const current = Date.now();
      const activeGrants = result.filter((grant) => !grant.revokedAt && Date.parse(grant.startsAt) <= current && (!grant.expiresAt || Date.parse(grant.expiresAt) > current));
      const isAllowed = !activeGrants.some((grant) => grant.effect === "deny") && (baseAllowed || activeGrants.some((grant) => grant.effect === "allow"));
      setGrants(result);
      if (isAllowed === (effect === "allow")) setNotice("Liberação atualizada. As sessões desta pessoa foram encerradas.");
      else setError("A consulta não confirmou o acesso solicitado. Revise e tente novamente.");
    } catch {
      if (!mounted.current) return;
      setGrants(null);
      setError("Não foi possível concluir a alteração. Consulte novamente e tente outra vez.");
    } finally { if (mounted.current) setBusy(false); }
  }
  return <div ref={dialogRoot} className="work-order-grant-dialog"><Modal title="Inserir chamado" size="lg" open onClose={onClose}>
    <p>{user.name}</p>
    {grants ? <p>Acesso efetivo: {effective ? "ligado" : "desligado"}</p> : error ? null : <p>Consultando liberação…</p>}
    {error ? <Alert title="Não foi possível concluir" tone="danger">{error}</Alert> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {grants ? <div className="form-section">
      <Input label="Motivo" value={reason} onChange={(event) => setReason(event.target.value)} />
      <Input label="Validade (opcional)" type="datetime-local" value={expiry} onChange={(event) => setExpiry(event.target.value)} />
      <p>Início: agora. Sem validade, a liberação é permanente.</p>
      <Button type="button" disabled={busy} onClick={() => void change(effective ? "deny" : "allow")}>{effective ? "Desligar" : "Ligar"}</Button>
    </div> : error ? <Button type="button" onClick={() => { setError(null); setRevision((value) => value + 1); }}>Tentar novamente</Button> : null}
    <Button type="button" variant="secondary" onClick={onClose}>Fechar</Button>
  </Modal></div>;
}
