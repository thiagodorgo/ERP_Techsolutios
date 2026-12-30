import { Trash2, UserPlus } from "lucide-react";
import type { CSSProperties, FormEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { RefusedFormDraft } from "../../RefusedFormDraft";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { listBranchesFromApi } from "../../branches/branches.service";
import type { BranchItem } from "../../branches/branches.types";
import { TEAM_STATUS_OPTIONS, getTeamOperationalStatusLabel, getTeamStatusLabel, getTeamTypeLabel, isAdministrativeTeam, teamLeaderOutsideScopeLabel, teamMissingFields, validateTeam } from "../teams.adapter";
import { addTeamMember, createTeam, getTeam, removeTeamMember, updateTeam } from "../teams.service";
import type { Team, TeamCreatePayload, TeamField, TeamMember, TeamUpdatePayload, TeamsApiContext, TenantUser } from "../teams.types";

const TEAM_TYPE_OPTIONS = [
  { value: "operational", label: "Operacional" },
  { value: "administrative", label: "Departamento" },
] as const;

type TeamTypeValue = (typeof TEAM_TYPE_OPTIONS)[number]["value"];

// 409 do servidor: a equipe é o escopo de acesso de alguém, e departamento nunca é escopo.
const TEAM_IN_SCOPE_MESSAGE =
  "Esta equipe limita o acesso de algum usuário e não pode virar departamento. Tire a equipe do escopo de acesso, em Usuários, e salve de novo.";

const FIELD_ID: Record<string, string> = {
  name: "team-field-name",
  type: "team-field-type",
  status: "team-field-status",
  leaderUserId: "team-field-leader",
  branchId: "team-field-branch",
  notes: "team-field-notes",
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
// Rodapé preso embaixo: em tela baixa o corpo rola e o botão de salvar continua à vista.
const footerStyle: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: "var(--space-8)",
  marginTop: "var(--space-16)",
  padding: "var(--space-8) 0",
  position: "sticky",
  bottom: 0,
  background: "var(--surface-panel)",
};
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const memberRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-8)",
  padding: "var(--space-8) 0",
  borderBottom: "1px solid var(--border-subtle)",
};
const addMemberRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", marginTop: "var(--space-8)" };

export function TeamFormModal({
  team,
  context,
  users,
  onClose,
  onSaved,
  onMembersChanged,
  onMemberReadRefused,
  allowTypeChoice = false,
  accessRefused = false,
}: {
  readonly team: Team | null;
  readonly context: TeamsApiContext;
  readonly users: readonly TenantUser[];
  readonly onClose: () => void;
  // B2: devolve o cadastro salvo para quem abriu o modal (ex.: seleção rápida na OS).
  // Callers legados (`() => void`) seguem válidos — o argumento extra é ignorado.
  readonly onSaved: (created?: Team) => void;
  readonly onMembersChanged?: () => void;
  readonly onMemberReadRefused?: (teamId: string) => void;
  // Só o cadastro de Equipes escolhe o tipo. O cadastro rápido da OS cria sempre equipe operacional: departamento não atende OS.
  readonly accessRefused?: boolean;
  readonly allowTypeChoice?: boolean;
}) {
  const isEdit = Boolean(team);
  const { can } = usePermissions();
  const canWrite = can(isEdit ? "teams:update" : "teams:create");
  const [name, setName] = useState(team?.name ?? "");
  const [type, setType] = useState<TeamTypeValue>(team && isAdministrativeTeam(team) ? "administrative" : "operational");
  const [status, setStatus] = useState(team?.status && TEAM_STATUS_OPTIONS.some((o) => o.value === team.status) ? team.status : "active");
  const [leaderUserId, setLeaderUserId] = useState(team?.leaderUserId ?? "");
  const [branchId, setBranchId] = useState(team?.branchId ?? "");
  const [branches, setBranches] = useState<readonly BranchItem[]>([]);
  const [notes, setNotes] = useState(team?.notes ?? "");
  const [isActive, setIsActive] = useState(team?.isActive ?? true);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<TeamField, string>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [members, setMembers] = useState<TeamMember[]>(accessRefused ? [] : team?.members ?? []);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [newMemberUserId, setNewMemberUserId] = useState("");
  const [newMemberRole, setNewMemberRole] = useState("");
  const [addingMember, setAddingMember] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);

  // O que a pessoa abriu. A edição envia só o que ela mudou em relação a isto: o resto fica como o servidor tem, inclusive o
  // que outra pessoa acabou de gravar.
  const [opened, setOpened] = useState({ name, type, leaderUserId, branchId, status, notes, isActive });
  const isDepartment = type === "administrative";

  const [memberReadRefused, setMemberReadRefused] = useState(false);
  const readRefused = useRef(false);
  const membersRefused = accessRefused || memberReadRefused;
  const teamId = team?.id;
  const mounted = useRef(false);

  const discardMembers = useCallback(() => {
    // Uma leitura iniciada antes da recusa não pode devolver os membros ao modal.
    readRefused.current = true;
    setMemberReadRefused(true);
    setMembers([]);
    setLeaderUserId("");
    setOpened((previous) => ({ ...previous, leaderUserId: "" }));
    setMemberError(null);
    setNewMemberUserId("");
    setRemovingUserId(null);
  }, []);

  useEffect(() => {
    if (accessRefused) discardMembers();
  }, [accessRefused, discardMembers]);

  const readMembers = useCallback(async (signal?: AbortSignal) => {
    if (!teamId || accessRefused || readRefused.current || !mounted.current) return;
    const isCurrent = () => mounted.current && !signal?.aborted && !readRefused.current;
    try {
      const detail = await getTeam(context, teamId);
      if (isCurrent() && detail) setMembers(detail.members);
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        discardMembers();
        onMemberReadRefused?.(teamId);
        return;
      }
      throw error;
    }
  }, [teamId, context, accessRefused, discardMembers, onMemberReadRefused]);

  // Ao editar, recarrega o detalhe para obter a lista atual de membros.
  useEffect(() => {
    mounted.current = true;
    const request = new AbortController();
    void readMembers(request.signal).catch(() => {
      /* Falha de conexão mantém a última leitura válida. */
    });
    return () => {
      mounted.current = false;
      request.abort();
    };
  }, [readMembers]);

  const usersById = useMemo(
    () => new Map(membersRefused ? [] : users.map((user) => [user.id, user.name])),
    [membersRefused, users],
  );

  useEffect(() => {
    if (membersRefused) return;
    let active = true;
    void listBranchesFromApi(context, { kind: "FILIAL", limit: 100 }).then((data) => {
      if (active) setBranches(data.items.filter((item) => item.kind === "FILIAL" && item.status === "active"));
    });
    return () => {
      active = false;
    };
  }, [context, membersRefused]);

  const branchOptions = useMemo(() => {
    const options = branches.map((item) => ({ value: item.id, label: item.name }));
    if (team?.branchId && !options.some((option) => option.value === team.branchId)) options.unshift({ value: team.branchId, label: "Filial atual" });
    return options;
  }, [branches, team?.branchId]);

  const noUsersLoaded = users.length === 0;

  const leaderOptions = useMemo(() => {
    if (membersRefused) return [];
    const options = users.map((user) => ({ value: user.id, label: user.name }));
    if (team?.leaderUserId && !options.some((option) => option.value === team.leaderUserId)) {
      const currentName = members.find((member) => member.userId === team.leaderUserId)?.userName ?? "Líder atual";
      options.unshift({ value: team.leaderUserId, label: currentName });
    }
    return options;
  }, [membersRefused, users, team?.leaderUserId, members]);

  const availableUsers = useMemo(
    () => membersRefused ? [] : users.filter((user) => !members.some((member) => member.userId === user.id)),
    [membersRefused, users, members],
  );

  function buildPayload(): TeamCreatePayload {
    return {
      name: name.trim(),
      ...(allowTypeChoice ? { type } : {}),
      leaderUserId: membersRefused ? undefined : leaderUserId.trim() || undefined,
      branchId: branchId || undefined,
      status: status.trim() || undefined,
      notes: notes.trim() || undefined,
    };
  }

  // Campo apagado de propósito vai vazio (não é o mesmo que "não mexi").
  function buildPatch(): TeamUpdatePayload {
    return {
      ...(name.trim() !== opened.name ? { name: name.trim() } : {}),
      ...(allowTypeChoice && type !== opened.type ? { type } : {}),
      ...(!membersRefused && leaderUserId !== opened.leaderUserId ? { leaderUserId } : {}),
      ...(branchId !== opened.branchId ? { branchId } : {}),
      ...(status !== opened.status ? { status } : {}),
      ...(notes.trim() !== opened.notes.trim() ? { notes: notes.trim() } : {}),
      ...(isActive !== opened.isActive ? { isActive } : {}),
    };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || membersRefused || readRefused.current || saving) return;
    setServerError(null);

    const payload = buildPayload();
    const errors = validateTeam(payload, !isEdit);
    if (errors.length > 0) {
      setFieldErrors(Object.fromEntries(errors.map((error) => [error.field, error.message])) as Partial<Record<TeamField, string>>);
      focusField(errors[0].field);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      if (isEdit && team) {
        const patch = buildPatch();
        if (Object.keys(patch).length === 0) {
          onClose();
          return;
        }
        const updated = await updateTeam(context, team.id, patch);
        // O servidor ainda não apaga estes dois campos: dizer a verdade em vez de fechar como se tivesse apagado.
        const kept = [
          patch.notes === "" && updated?.notes ? "as observações" : null,
          patch.leaderUserId === "" && updated?.leaderUserId ? "o líder" : null,
        ].filter(Boolean);
        if (updated && kept.length > 0) {
          const restoredLeader = readRefused.current ? "" : updated.leaderUserId ?? "";
          setOpened({ name: name.trim(), type, leaderUserId: restoredLeader, branchId, status, notes: updated.notes ?? "", isActive });
          setNotes(updated.notes ?? "");
          setLeaderUserId(restoredLeader);
          setServerError(`O sistema ainda não permite apagar ${kept.join(" nem ")}. O valor anterior foi mantido; troque por outro. As demais mudanças foram salvas.`);
          onMembersChanged?.();
          return;
        }
        onSaved(updated ?? undefined);
      } else {
        const created = await createTeam(context, payload);
        onSaved(created ?? undefined);
      }
    } catch (error) {
      if (error instanceof ApiError && error.reason === "team_in_access_scope") {
        setFieldErrors({ type: TEAM_IN_SCOPE_MESSAGE });
        focusField("type");
        return;
      }
      setServerError(error instanceof ApiError ? error.message : "Não foi possível salvar a equipe. Verifique a conexão e tente de novo.");
    } finally {
      setSaving(false);
    }
  }


  async function handleAddMember() {
    if (!team || membersRefused || readRefused.current) return;
    if (!newMemberUserId) {
      setMemberError("Selecione um usuário para adicionar.");
      return;
    }
    if (!newMemberRole.trim()) {
      setMemberError("Informe a função da pessoa na equipe.");
      return;
    }
    setMemberError(null);
    setAddingMember(true);
    try {
      await addTeamMember(context, team.id, { userId: newMemberUserId, roleInTeam: newMemberRole.trim() });
      await readMembers();
      if (readRefused.current || !mounted.current) return;
      setNewMemberUserId("");
      setNewMemberRole("");
      onMembersChanged?.();
    } catch (error) {
      if (readRefused.current || !mounted.current) return;
      const statusCode = error instanceof ApiError ? error.status : undefined;
      setMemberError(statusCode === 409 ? "Este usuário já faz parte da equipe." : error instanceof Error ? error.message : "Não foi possível adicionar o membro.");
    } finally {
      setAddingMember(false);
    }
  }

  async function handleRemoveMember(member: TeamMember) {
    if (!team || membersRefused || readRefused.current) return;
    setMemberError(null);
    setRemovingUserId(member.userId);
    try {
      await removeTeamMember(context, team.id, member.userId);
      await readMembers();
      if (readRefused.current || !mounted.current) return;
      onMembersChanged?.();
    } catch (error) {
      if (readRefused.current || !mounted.current) return;
      setMemberError(error instanceof Error ? error.message : "Não foi possível remover o membro.");
    } finally {
      setRemovingUserId(null);
    }
  }

  function memberDisplayName(member: TeamMember): string {
    return member.userName ?? usersById.get(member.userId) ?? "Usuário";
  }

  if (membersRefused) {
    return <RefusedFormDraft onClose={onClose} fields={[
      { id: FIELD_ID.name, label: "Nome", value: name, changed: name !== opened.name },
      { id: FIELD_ID.type, label: "Tipo", value: getTeamTypeLabel(type), changed: type !== opened.type },
      { id: FIELD_ID.status, label: "Situação operacional", value: getTeamOperationalStatusLabel(status), changed: status !== opened.status },
      { id: FIELD_ID.notes, label: "Observações", value: notes, changed: notes !== opened.notes },
      { id: "team-field-active", label: "Situação cadastral", value: getTeamStatusLabel(isActive), changed: isActive !== opened.isActive },
      { id: "team-member-role-draft", label: "Função na equipe", value: newMemberRole, changed: newMemberRole !== "" },
    ]} />;
  }

  const missing = team ? teamMissingFields(team) : [];
  const outsideScopeLabel = team && teamLeaderOutsideScopeLabel(team);

  return (
    <Modal title={!team ? "Nova equipe" : isAdministrativeTeam(team) ? "Editar departamento" : "Editar equipe"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        {outsideScopeLabel || missing.length > 0 ? (
          <Alert title={missing.length ? "Falta completar" : "Líder"} tone="warning">
            {outsideScopeLabel}
            {outsideScopeLabel && missing.length > 0 ? ". " : null}
            {missing.length > 0
              ? `Esta equipe ainda não tem ${missing.join(" e ")}. Ela continua funcionando; complete aqui quando puder.`
              : null}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <Field id={FIELD_ID.name} label={isDepartment ? "Nome do departamento" : "Nome da equipe"} required value={name} onChange={setName} error={fieldErrors.name} maxLength={120} autoComplete="off" />
          {allowTypeChoice ? (
            <div>
              <Select
                id={FIELD_ID.type}
                label="Tipo"
                value={type}
                aria-invalid={fieldErrors.type ? true : undefined}
                aria-describedby={fieldErrors.type ? `${FIELD_ID.type}-error` : `${FIELD_ID.type}-hint`}
                onChange={(event) => setType(event.target.value === "administrative" ? "administrative" : "operational")}
              >
                {TEAM_TYPE_OPTIONS.map((option) => (
                  <option key={option.label} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              {fieldErrors.type ? (
                <small className="form-error" id={`${FIELD_ID.type}-error`} role="alert">
                  {fieldErrors.type}
                </small>
              ) : (
                <small style={hintStyle} id={`${FIELD_ID.type}-hint`}>
                  {type === "administrative" ? "Só organiza as pessoas; não limita o acesso." : "Atende o serviço de campo."}
                </small>
              )}
            </div>
          ) : null}
          <div>
            <Select id={FIELD_ID.status} label="Situação operacional" value={status} onChange={(event) => setStatus(event.target.value)}>
              {TEAM_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>

          {!membersRefused && !outsideScopeLabel ? (
            <div>
              <Select id={FIELD_ID.leaderUserId} label="Líder *" value={leaderUserId} aria-required aria-invalid={fieldErrors.leaderUserId ? true : undefined} onChange={(event) => setLeaderUserId(event.target.value)}>
                <option value="">Selecione o líder</option>
                {leaderOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              {fieldErrors.leaderUserId ? <small className="form-error">{fieldErrors.leaderUserId}</small> : null}
              {noUsersLoaded ? <small style={hintStyle}>Não foi possível carregar os usuários da organização.</small> : null}
            </div>
          ) : null}

          <div>
            <Select id={FIELD_ID.branchId} label="Filial de atuação *" value={branchId} aria-required aria-invalid={fieldErrors.branchId ? true : undefined} onChange={(event) => setBranchId(event.target.value)}>
              <option value="">Selecione a filial</option>
              {branchOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {fieldErrors.branchId ? <small className="form-error">{fieldErrors.branchId}</small> : null}
          </div>

          {isEdit ? (
            <div style={fullWidth}>
              <Checkbox label={isDepartment ? "Departamento ativo" : "Equipe ativa"} checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            </div>
          ) : null}

          <label className="ui-field" style={fullWidth}>
            <span>Observações</span>
            <textarea
              id={FIELD_ID.notes}
              className="ui-input"
              style={{ minHeight: 64, padding: "var(--space-10)", resize: "vertical" }}
              rows={2}
              value={notes}
              maxLength={2000}
              onChange={(event) => setNotes(event.target.value)}
              aria-invalid={fieldErrors.notes ? true : undefined}
              aria-describedby={fieldErrors.notes ? `${FIELD_ID.notes}-error` : undefined}
            />
            {fieldErrors.notes ? (
              <small className="form-error" id={`${FIELD_ID.notes}-error`}>
                {fieldErrors.notes}
              </small>
            ) : null}
          </label>

          {!isEdit ? <p style={{ ...hintStyle, gridColumn: "1 / -1" }}>Salve a equipe para adicionar membros.</p> : null}
        </div>

        {isEdit && team && !membersRefused ? (
          <section style={{ marginTop: "var(--space-16)" }}>
            <h3 style={{ fontSize: "var(--text-sm)", fontWeight: 700, marginBottom: "var(--space-8)" }}>{isDepartment ? "Membros do departamento" : "Membros da equipe"}</h3>

            {memberError ? (
              <Alert title="Ação não concluída" tone="danger">
                {memberError}
              </Alert>
            ) : null}

            {members.length === 0 ? (
              <p style={hintStyle}>Nenhum membro na equipe ainda.</p>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {members.map((member) => (
                  <li key={member.id} style={memberRowStyle}>
                    <span>
                      <strong>{memberDisplayName(member)}</strong>
                      {member.roleInTeam ? <span style={hintStyle}> — {member.roleInTeam}</span> : null}
                    </span>
                    {canWrite ? <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={removingUserId === member.userId}
                      aria-label={`Remover ${memberDisplayName(member)} da equipe`}
                      onClick={() => void handleRemoveMember(member)}
                    >
                      <Trash2 size={14} aria-hidden /> Remover
                    </Button> : null}
                  </li>
                ))}
              </ul>
            )}

            {canWrite ? <div style={addMemberRowStyle}>
              <div style={{ flex: "1 1 200px" }}>
                <Select
                  label="Adicionar membro"
                  value={newMemberUserId}
                  disabled={availableUsers.length === 0 || addingMember}
                  onChange={(event) => setNewMemberUserId(event.target.value)}
                >
                  <option value="">Selecione um usuário</option>
                  {availableUsers.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div style={{ flex: "1 1 160px" }}>
                <Input
                  label="Função *"
                  value={newMemberRole}
                  maxLength={60}
                  disabled={availableUsers.length === 0 || addingMember}
                  onChange={(event) => setNewMemberRole(event.target.value)}
                />
              </div>
              <Button type="button" variant="secondary" disabled={availableUsers.length === 0 || addingMember || !newMemberUserId} onClick={() => void handleAddMember()}>
                <UserPlus size={16} aria-hidden /> {addingMember ? "Adicionando…" : "Adicionar"}
              </Button>
            </div> : null}
            {availableUsers.length === 0 ? (
              <small style={hintStyle}>
                {noUsersLoaded ? "Não foi possível carregar os usuários da organização." : "Todos os usuários já fazem parte da equipe."}
              </small>
            ) : null}
          </section>
        ) : null}

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          {canWrite ? <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar equipe"}
          </Button> : null}
        </footer>
      </form>
    </Modal>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  error,
  required,
  maxLength,
  autoComplete,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly autoComplete?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        value={value}
        maxLength={maxLength}
        autoComplete={autoComplete}
        required={required}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

function focusField(field: TeamField) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(FIELD_ID[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
