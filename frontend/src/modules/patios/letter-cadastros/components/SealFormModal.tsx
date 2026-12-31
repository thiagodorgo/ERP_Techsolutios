import { useEffect, useState, type FormEvent } from "react";
import { listBranchesFromApi } from "../../../registry/branches/branches.service";
import { readAllPages } from "../../../../services/api/read-all-pages";
import { Alert, Button, Modal } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { ApiError, apiRequest } from "../../../../services/api/client";
import { uploadAttachment } from "../../../attachments/attachments.service";
import type { NotificationsApiContext } from "../../notifications/notifications.types";

type Seal = {
  id: string;
  roleTitle: string | null;
  branchId: string;
  authorityUnitId: string;
  status: "ACTIVE" | "REVOKED";
  attachmentId: string | null;
};
type Option = { id: string; name: string };
type Signatory = { id: string; fullName: string; position: string; role: "AUTHORITY" | "REPRESENTATIVE"; status: string };
const path = "/letter-cadastros/authority-seals";

export function SealFormModal({ context, onClose }: {
  readonly context: NotificationsApiContext;
  readonly onClose: () => void;
}) {
  const { can } = usePermissions();
  const canWrite = can("impound:update");
  const canReadSignatories = can("authority_credentials:manage");
  const canReadBranches = can("branches:read");
  const canReadUnits = can("authority_units:read");
  const [seals, setSeals] = useState<Seal[] | null>(null);
  const [branches, setBranches] = useState<Option[]>([]);
  const [branchesFailed, setBranchesFailed] = useState(false);
  const [units, setUnits] = useState<Option[]>([]);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [mode, setMode] = useState<"list" | "edit" | "signatories">("list");
  const [signatories, setSignatories] = useState<Signatory[] | null>(null);
  const [editing, setEditing] = useState<Seal | null>(null);
  const [attachmentId, setAttachmentId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    setSeals(null);
    apiRequest<{ data: Seal[] }>(path + (onlyMissing ? "?missing_role=true" : ""), context)
      .then(({ data }) => { if (current) setSeals(data); })
      .catch(() => { if (current) setError("Não foi possível carregar os selos."); });
    return () => { current = false; };
  }, [context, onlyMissing, revision]);

  useEffect(() => {
    let current = true;
    async function load(url: string, setOptions: (options: Option[]) => void) {
      const result = await apiRequest<{ data?: Option[]; items?: Option[] }>(url, context);
      if (current) setOptions(result.data ?? result.items ?? []);
    }
    const requests = [
      canReadBranches
        ? readAllPages((page) => listBranchesFromApi(context, page)).then((data) => {
            if (!current) return;
            setBranches(data.items.map(({ id, name }) => ({ id, name })));
            setBranchesFailed(data.source === "fallback");
          })
        : undefined,
      canReadUnits ? load("/authority-units?limit=100", setUnits) : undefined,
    ];
    void Promise.allSettled(requests);
    return () => { current = false; };
  }, [context, canReadBranches, canReadUnits]);

  useEffect(() => {
    if (mode !== "signatories" || !canReadSignatories) return;
    let current = true;
    setSignatories(null);
    apiRequest<{ data: Signatory[] }>("/letter-cadastros/signatories", context)
      .then(({ data }) => { if (current) setSignatories(data); })
      .catch(() => { if (current) setError("Não foi possível carregar os signatários."); });
    return () => { current = false; };
  }, [context, mode, canReadSignatories]);

  function openForm(seal: Seal | null) {
    setEditing(seal);
    setAttachmentId(undefined);
    setError(undefined);
    setMode("edit");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canWrite) return;
    const form = new FormData(event.currentTarget);
    const role = String(form.get("role_title") ?? "").trim();
    if (!role) { setError("Informe o papel ou função do selo."); return; }
    setBusy(true);
    setError(undefined);
    try {
      const payload = editing
        ? { role_title: role, status: form.get("status") }
        : {
            role_title: role, branch_id: form.get("branch_id"),
            authority_unit_id: form.get("authority_unit_id"), authorized_from: form.get("authorized_from"),
            authorized_until: form.get("authorized_until") || undefined,
          };
      const { data: seal } = await apiRequest<{ data: Seal }>(editing ? `${path}/${editing.id}` : path, {
        ...context, method: editing ? "PATCH" : "POST", body: payload,
      });
      setEditing(seal);
      const file = form.get("image");
      let imageId = attachmentId;
      if (!imageId && file instanceof File && file.size) {
        const uploaded = await uploadAttachment(context, "official_authority_seal", seal.id, file);
        if (!uploaded) throw new Error("A imagem não foi enviada.");
        imageId = uploaded.id;
        setAttachmentId(imageId);
      }
      if (imageId) {
        await apiRequest<unknown>(`${path}/${seal.id}`, {
          ...context, method: "PATCH", body: { attachment_id: imageId },
        });
      }
      setMode("list");
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.safeMessage : "Não foi possível concluir o cadastro do selo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={mode === "signatories" ? "Signatários de documento oficial" : mode === "list" ? "Selos de autoridade" : editing ? "Editar selo de autoridade" : "Novo selo de autoridade"} onClose={busy ? () => {} : onClose}>
      {error ? <Alert title="Atenção ao cadastro" tone="danger">{error}</Alert> : null}
      {mode === "list" ? (
        <>
          {canReadSignatories ? <Button type="button" variant="ghost" onClick={() => { setError(undefined); setMode("signatories"); }}>Ver signatários</Button> : null}
          <label><input type="checkbox" checked={onlyMissing} onChange={(event) => { setError(undefined); setOnlyMissing(event.target.checked); }} /> Selos sem papel</label>
          {canWrite ? <Button type="button" onClick={() => openForm(null)}>Novo selo</Button> : null}
          {seals === null && !error ? <p role="status">Carregando selos…</p> : null}
          {seals?.length === 0 ? <p>Nenhum selo encontrado.</p> : null}
          {seals?.length ? (
            <ul>
              {seals.map((seal) => (
                <li key={seal.id}>
                  <strong>{seal.roleTitle ?? "Sem papel"}</strong>
                  {" · "}{branches.find(({ id }) => id === seal.branchId)?.name ?? seal.branchId}
                  {" · "}{units.find(({ id }) => id === seal.authorityUnitId)?.name ?? seal.authorityUnitId}
                  {" · "}{seal.status === "ACTIVE" ? "Ativo" : "Revogado"}
                  {canWrite ? <Button type="button" variant="ghost" onClick={() => openForm(seal)}>Editar</Button> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : mode === "signatories" && canReadSignatories ? (
        <>
          <Button type="button" variant="ghost" onClick={() => { setError(undefined); setMode("list"); }}>Voltar aos selos</Button>
          {signatories === null && !error ? <p role="status">Carregando signatários…</p> : null}
          {signatories?.length === 0 ? <p>Nenhum signatário encontrado.</p> : null}
          {signatories?.length ? <ul>{signatories.map((signatory) => (
            <li key={signatory.id}>{signatory.fullName} · {signatory.position} · {signatory.role === "AUTHORITY" ? "Autoridade" : "Representante"}{signatory.status === "ACTIVE" ? "" : " · Inativo"}</li>
          ))}</ul> : null}
        </>
      ) : mode === "edit" && canWrite ? (
        <form onSubmit={(event) => void save(event)}>
          <label className="ui-field"><span>Papel/função</span><input className="ui-input" name="role_title" required maxLength={200} defaultValue={editing?.roleTitle ?? ""} /></label>
          {editing ? (
            <label className="ui-field"><span>Situação</span><select className="ui-input" name="status" defaultValue={editing.status}><option value="ACTIVE">Ativo</option><option value="REVOKED">Revogado</option></select></label>
          ) : (
            <>
              <EntityField label="Filial" name="branch_id" options={branches} defaultId={context.branchId} />
              {branchesFailed ? <small className="form-error" role="alert">A lista de filiais não carregou. Feche e abra de novo para tentar.</small> : null}
              <EntityField label="Unidade da autoridade" name="authority_unit_id" options={units} />
              <label className="ui-field"><span>Autorizado a partir de</span><input className="ui-input" name="authorized_from" required type="date" /></label>
              <label className="ui-field"><span>Fim da autorização</span><input className="ui-input" name="authorized_until" type="date" /></label>
            </>
          )}
          <label className="ui-field"><span>Imagem do selo (PNG ou JPEG)</span><input className="ui-input" name="image" type="file" accept="image/png,image/jpeg" onChange={() => setAttachmentId(undefined)} /></label>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => { setError(undefined); setMode("list"); setRevision((value) => value + 1); }}>Voltar</Button>
          <Button type="submit" disabled={busy}>{busy ? "Salvando…" : "Salvar selo"}</Button>
        </form>
      ) : null}
    </Modal>
  );
}

function EntityField({ label, name, options, defaultId }: { label: string; name: string; options: Option[]; defaultId?: string }) {
  return (
    <label className="ui-field">
      <span>{label}</span>
      {options.length ? (
        <select className="ui-input" name={name} required defaultValue={defaultId ?? ""}>
          <option value="">Selecione</option>
          {options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      ) : <input className="ui-input" name={name} required defaultValue={defaultId} placeholder="Identificador do cadastro" />}
    </label>
  );
}
