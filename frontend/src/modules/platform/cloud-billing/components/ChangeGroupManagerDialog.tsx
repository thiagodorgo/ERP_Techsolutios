import { Shield } from "lucide-react";
import { useEffect, useState } from "react";

import { groupRefusal } from "../../group-refusals";
import { getPlatformTenantDetail } from "../../platform-tenant-detail.service";
import { getEconomicGroup } from "../cloud-billing.service";
import type { EconomicGroupDetail } from "../cloud-billing.types";
import { CloseButton, DialogFrame, NoticeBox, Sending, Summary, type DialogProps, type Notice, type Phase } from "./dialog.shared";

// F20 · janela "Trocar gestor": uma pessoa administradora de uma organização que está no grupo hoje, com motivo
// obrigatório. O servidor é quem decide (conta ativa, administradora da organização inteira, vínculo de hoje); a lista
// daqui só evita oferecer quem ele recusaria com certeza. UMA escrita por confirmação.

type Person = { readonly id: string; readonly label: string; readonly name: string };
type People =
  | { readonly state: "idle" | "loading" | "forbidden" | "error" | "empty" | "unidentified" }
  | { readonly state: "ready"; readonly people: readonly Person[] };
type FieldErrors = { readonly organization?: string; readonly person?: string; readonly reason?: string };

const ADMIN_LABEL = "Administrador";

async function readPeople(organizationId: string): Promise<People> {
  const read = await getPlatformTenantDetail(organizationId, {});
  if (read.forbidden) return { state: "forbidden" };
  if (!read.detail) return { state: "error" };
  const admins = read.detail.users.filter((user) => user.status === "active" && (user.roleLabel ?? "").split(" · ").includes(ADMIN_LABEL));
  if (admins.length === 0) return { state: "empty" };
  const people = admins.flatMap((user): Person[] => (user.id ? [{ id: user.id, name: user.name, label: `${user.name} · ${user.email}` }] : []));
  return people.length === 0 ? { state: "unidentified" } : { state: "ready", people };
}

const PEOPLE_NOTICE: Readonly<Partial<Record<People["state"], Notice>>> = {
  forbidden: { tone: "danger", title: "Seu perfil não consulta as pessoas desta organização.", detail: "Nada foi alterado." },
  error: { tone: "danger", title: "Não foi possível carregar as pessoas.", detail: "Nada foi alterado." },
  empty: { tone: "warning", title: "Esta organização não tem administrador ativo.", detail: "Escolha outra organização ou crie um administrador nela." },
  unidentified: { tone: "warning", title: "As pessoas desta organização ainda não podem ser escolhidas por esta tela.", detail: "Nada foi alterado." },
};

export function ChangeGroupManagerDialog({ model, actions, onClose, onDone, groupId }: DialogProps & { readonly groupId: string }) {
  const [detail, setDetail] = useState<EconomicGroupDetail | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [organizationId, setOrganizationId] = useState("");
  const [people, setPeople] = useState<People>({ state: "idle" });
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [phase, setPhase] = useState<Phase>("form");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    getEconomicGroup(groupId).then(
      (group) => { if (alive) setDetail(group); },
      () => { if (alive) setLoadFailed(true); },
    );
    return () => { alive = false; };
  }, [groupId]);

  useEffect(() => {
    if (!organizationId) return undefined;
    let alive = true;
    setPeople({ state: "loading" });
    void readPeople(organizationId).then((read) => { if (alive) setPeople(read); });
    return () => { alive = false; };
  }, [organizationId, attempt]);

  const organizations = (detail?.members ?? [])
    .filter((member) => member.validFrom <= model.today && (member.validTo === null || member.validTo > model.today))
    .sort((a, b) => a.tenantName.localeCompare(b.tenantName, "pt-BR"));
  const candidates = people.state === "ready" ? people.people : [];
  const forming = detail !== null && detail.manager === null;
  const confirmLabel = forming ? "Definir gestor" : "Trocar gestor";
  const locked = phase !== "form";
  const peopleNotice = PEOPLE_NOTICE[people.state] ?? null;

  function chooseOrganization(value: string) {
    setOrganizationId(value);
    setPeople({ state: value ? "loading" : "idle" });
    setUserId("");
    setErrors({});
    setNotice(null);
  }

  async function confirm() {
    if (locked) return;
    const person = candidates.find((item) => item.id === userId);
    const cleanReason = reason.trim();
    const missing: FieldErrors = {
      ...(organizationId ? {} : { organization: "Escolha a organização." }),
      ...(person || !organizationId ? {} : { person: "Escolha a pessoa." }),
      ...(cleanReason ? {} : { reason: "Escreva o motivo da troca." }),
    };
    setErrors(missing);
    setNotice(null);
    if (!person || !cleanReason) return;
    setPhase("sending");
    const result = await actions.changeGroupManager(groupId, { organizationId, userId: person.id, reason: cleanReason });
    if (!result.ok) {
      setPhase("form");
      const sentence = groupRefusal(result.reason);
      setNotice(sentence ? { tone: "danger", title: sentence } : { tone: "danger", title: "Não foi possível trocar o gestor.", detail: "Nada mudou. Tente de novo." });
      return;
    }
    setPhase("final");
    setNotice({ tone: "ok", title: `${person.name} é quem gere o grupo agora.`, detail: forming ? undefined : "Quem geria antes deixou de gerir o grupo." });
    onDone();
  }

  const groupName = detail?.name ?? model.groups.find((group) => group.id === groupId)?.name ?? "grupo";
  return (
    <DialogFrame
      title={`Gestor do grupo · ${groupName}`}
      onClose={onClose}
      size="lg"
      footer={
        phase === "final" ? (
          <CloseButton onClose={onClose} />
        ) : (
          <>
            <CloseButton onClose={onClose} label="Cancelar" />
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => void confirm()} disabled={locked || !detail}>
              {confirmLabel}
            </button>
          </>
        )
      }
    >
      {loadFailed ? (
        <NoticeBox notice={{ tone: "danger", title: "Não foi possível carregar o grupo.", detail: "Feche a janela e tente de novo." }} />
      ) : !detail ? (
        <Sending text="Carregando o grupo…" />
      ) : phase === "final" ? null : (
        <>
          <Summary
            items={[
              { label: "Grupo", value: detail.name },
              { label: "Gestor de hoje", value: detail.manager?.name ?? "Em formação" },
              { label: "Organização do gestor", value: detail.manager?.organizationName ?? "—" },
            ]}
          />
          <div className="exit-process-fields">
            <label className="ui-field">
              <span>Organização (obrigatória)</span>
              <select className="ui-input" value={organizationId} disabled={locked} aria-invalid={errors.organization !== undefined} onChange={(event) => chooseOrganization(event.currentTarget.value)} data-gestor-org="" data-autofoco="">
                <option value="">Escolha a organização</option>
                {organizations.map((member) => (
                  <option key={member.tenantId} value={member.tenantId}>
                    {member.tenantName}
                  </option>
                ))}
              </select>
              <small>{organizations.length ? "Só as organizações que estão no grupo hoje." : "Nenhuma organização está no grupo hoje. Inclua uma em “Editar membros”."}</small>
              {errors.organization ? <strong className="form-error" role="alert">{errors.organization}</strong> : null}
            </label>
            <label className="ui-field">
              <span>Pessoa (obrigatória)</span>
              <select className="ui-input" value={userId} disabled={locked || people.state !== "ready"} aria-invalid={errors.person !== undefined} onChange={(event) => setUserId(event.currentTarget.value)} data-gestor-pessoa="">
                <option value="">{people.state === "loading" ? "Carregando…" : people.state === "idle" ? "Escolha a organização primeiro" : "Escolha a pessoa"}</option>
                {candidates.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.label}
                  </option>
                ))}
              </select>
              <small>Só administradores com a conta ativa.</small>
              {errors.person ? <strong className="form-error" role="alert">{errors.person}</strong> : null}
            </label>
            <label className="ui-field">
              <span>Motivo (obrigatório)</span>
              <textarea className="ui-input" rows={2} value={reason} disabled={locked} aria-invalid={errors.reason !== undefined} onChange={(event) => setReason(event.currentTarget.value)} data-gestor-motivo="" />
              <small>Fica registrado no histórico da troca.</small>
              {errors.reason ? <strong className="form-error" role="alert">{errors.reason}</strong> : null}
            </label>
          </div>
          <NoticeBox notice={peopleNotice} />
          {people.state === "error" ? (
            <div>
              <button type="button" className="pat-btn" onClick={() => setAttempt((value) => value + 1)}>
                Tentar de novo
              </button>
            </div>
          ) : null}
          {peopleNotice || notice || phase === "sending" ? null : (
            <div className="ui-alert ui-alert--info cb-notice">
              <Shield size={16} aria-hidden="true" />
              <span>
                <b>O grupo tem um gestor só.</b> {forming ? "A pessoa escolhida passa a gerir o grupo ao confirmar." : "Ao confirmar, quem gere hoje deixa de gerir o grupo e a pessoa escolhida assume."}
              </span>
            </div>
          )}
        </>
      )}
      {phase === "sending" ? <Sending text="Salvando…" /> : null}
      <NoticeBox notice={notice} />
    </DialogFrame>
  );
}
