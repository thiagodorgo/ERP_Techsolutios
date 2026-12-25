import type { FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { createYardGroup, renameYardGroup } from "../yards.service";
import type { YardGroup, YardsApiContext } from "../yards.types";

// B-CADASTROS-COMPLETOS (F4) — janela de grupos de pátios: criar e renomear (desativar fica no cadastro do
// grupo; sem apagar). Repete os componentes de formulário que o Padrão já usa (Input/Button/Alert/Modal).
const NAME_MAX = 160;

export function YardGroupModal({
  context,
  groups,
  onClose,
  onChanged,
}: {
  readonly context: YardsApiContext;
  readonly groups: readonly YardGroup[];
  readonly onClose: () => void;
  readonly onChanged: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function descricao(erro: unknown): string {
    if (erro instanceof ApiError && erro.reason === "duplicate_name") return "Já existe um grupo com este nome.";
    if (erro instanceof ApiError && erro.reason === "org_wide_required") return "Criar ou renomear grupos exige acesso à empresa inteira.";
    return erro instanceof Error ? erro.message : "Não foi possível salvar o grupo.";
  }

  async function criar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newName.trim();
    if (!name || creating) return;
    setError(null);
    setCreating(true);
    try {
      await createYardGroup(context, name);
      setNewName("");
      onChanged();
    } catch (erro) {
      setError(descricao(erro));
    } finally {
      setCreating(false);
    }
  }

  function iniciarRenomeio(group: YardGroup) {
    setEditingId(group.id);
    setEditingName(group.name);
    setError(null);
  }

  async function salvarRenomeio(groupId: string) {
    const name = editingName.trim();
    if (!name || name.length > NAME_MAX || saving) return;
    setError(null);
    setSaving(true);
    try {
      await renameYardGroup(context, groupId, name);
      setEditingId(null);
      onChanged();
    } catch (erro) {
      setError(descricao(erro));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Grupos de pátios" open onClose={onClose} size="md">
      {error ? <Alert title="Não foi possível salvar" tone="danger">{error}</Alert> : null}

      <form onSubmit={criar} noValidate style={{ display: "flex", gap: "var(--space-8)", alignItems: "flex-start", marginBottom: "var(--space-12)" }}>
        <div style={{ flex: 1 }}>
          <Input
            id="yard-group-new-name"
            label="Novo grupo"
            value={newName}
            maxLength={NAME_MAX}
            autoComplete="off"
            onChange={(event) => setNewName(event.target.value)}
            helper="Agrupe pátios da organização por região, operação ou responsável."
          />
        </div>
        <Button type="submit" disabled={creating || !newName.trim()} style={{ marginTop: 0 }}>
          {creating ? "Criando…" : "Criar grupo"}
        </Button>
      </form>

      <ul className="pat-filtro-chip-bar" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>
        {groups.map((group) => (
          <li key={group.id} style={{ display: "flex", gap: "var(--space-8)", alignItems: "center" }}>
            <span style={{ flex: 1 }} data-testid="yard-group-name">
              {group.name}
              {group.active ? "" : " (inativo)"}
            </span>
            {editingId === group.id ? (
              <>
                <Input
                  id={`yard-group-rename-${group.id}`}
                  label=""
                  value={editingName}
                  maxLength={NAME_MAX}
                  onChange={(event) => setEditingName(event.target.value)}
                />
                <Button type="button" variant="ghost" onClick={() => setEditingId(null)}>
                  Cancelar
                </Button>
                <Button type="button" disabled={saving || !editingName.trim()} onClick={() => void salvarRenomeio(group.id)}>
                  Salvar
                </Button>
              </>
            ) : (
              <Button type="button" variant="ghost" onClick={() => iniciarRenomeio(group)}>
                Renomear
              </Button>
            )}
          </li>
        ))}
        {groups.length === 0 ? <li style={{ color: "var(--text-secondary)" }}>Nenhum grupo ainda.</li> : null}
      </ul>
    </Modal>
  );
}