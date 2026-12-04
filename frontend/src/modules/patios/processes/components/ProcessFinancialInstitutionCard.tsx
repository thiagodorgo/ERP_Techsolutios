import { Bell, Car, Gavel, Landmark, Lock, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { Alert, Button, Card, Input, Select } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { FinancialInstitutionFormModal } from "../../../registry/financial-institutions/components/FinancialInstitutionFormModal";
import { createFinancialInstitution } from "../../../registry/financial-institutions/financial-institutions.service";
import { useFinancialInstitutions } from "../../../registry/financial-institutions/useFinancialInstitutions";
import type { ProcessDetail, ProcessesApiContext } from "../processes.types";
import { updateProcess } from "../processes.service";

type Props = {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  readonly onChanged: () => void;
};

export function ProcessFinancialInstitutionCard({ process, context, onChanged }: Props) {
  const { can } = usePermissions();
  const { items, loading, error, refresh } = useFinancialInstitutions();
  const [selectedId, setSelectedId] = useState(process.financialInstitutionId ?? "");
  const [hasFinancing, setHasFinancing] = useState(Boolean(process.financialInstitutionId));
  const [quickName, setQuickName] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const canManage = can("financial_institutions:manage");
  const confirmed = process.status !== "IN_REMOVAL";
  const activeItems = useMemo(() => items.filter((item) => item.isActive || item.id === process.financialInstitutionId), [items, process.financialInstitutionId]);

  async function save(financialInstitutionId: string | null) {
    setSaving(true);
    setActionError(null);
    try {
      await updateProcess(context, process.id, { financialInstitutionId });
      setSelectedId(financialInstitutionId ?? "");
      setHasFinancing(Boolean(financialInstitutionId));
      onChanged();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Não foi possível atualizar a financeira do processo.");
    } finally {
      setSaving(false);
    }
  }

  async function quickCreate() {
    const name = quickName.trim();
    if (!name) return;
    setSaving(true);
    setActionError(null);
    try {
      const created = await createFinancialInstitution(context, { name });
      await updateProcess(context, process.id, { financialInstitutionId: created.id });
      setSelectedId(created.id);
      setHasFinancing(true);
      setQuickName("");
      await refresh();
      onChanged();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Não foi possível incluir a financeira.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "var(--space-16)", alignItems: "start" }}>
    <Card title="Pessoas e restrições" action={<span style={{ color: "var(--text-secondary)", fontSize: "var(--text-xs)" }}>Proprietário, comprador e restrições do veículo</span>}>
      <div className="page-stack">
        <div><strong><Landmark size={15} aria-hidden style={{ verticalAlign: "-2px" }} /> Financiamento</strong></div>
        {actionError ? <Alert title="Não foi possível salvar" tone="danger">{actionError}</Alert> : null}
        {error ? <Alert title="Não foi possível carregar as financeiras" tone="warning">{error}</Alert> : null}
        {!confirmed ? <Alert title="Financeira indisponível nesta etapa" tone="info">O campo libera quando o veículo chega ao pátio.</Alert> : null}
        <div className="pat-os-tabs" role="group" aria-label="Possui financiamento?">
          <button type="button" className={hasFinancing ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} aria-pressed={hasFinancing} disabled={!confirmed || saving} onClick={() => setHasFinancing(true)}>Sim</button>
          <button type="button" className={!hasFinancing ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} aria-pressed={!hasFinancing} disabled={!confirmed || saving} onClick={() => void save(null)}>Não</button>
        </div>
        {confirmed && hasFinancing ? <Select label="Financeira" value={selectedId} disabled={loading || saving} onChange={(event) => void save(event.target.value || null)}><option value="">Escolha uma financeira</option>{activeItems.map((item) => <option key={item.id} value={item.id}>{item.name}{item.isGlobal ? " · comum" : ""}</option>)}</Select> : null}
        {confirmed && hasFinancing && canManage ? <div style={{ display: "flex", alignItems: "end", gap: "var(--space-8)", flexWrap: "wrap" }}><div style={{ minWidth: 260, flex: 1 }}><Input label="Não encontrou? Incluir financeira" value={quickName} maxLength={160} onChange={(event) => setQuickName(event.target.value)} helper="Só o nome; o servidor confere duplicidade." /></div><Button type="button" variant="secondary" disabled={!quickName.trim() || saving} onClick={() => void quickCreate()}><Plus size={14} aria-hidden /> Incluir “{quickName.trim() || "nome"}”</Button><Button type="button" variant="ghost" onClick={() => setFormOpen(true)}>Cadastro completo</Button></div> : confirmed && hasFinancing ? <Alert title="Sem permissão para incluir" tone="warning"><Lock size={14} aria-hidden /> Você pode escolher da lista. Peça a quem cuida do cadastro para incluir uma nova financeira.</Alert> : null}
      </div>
      {formOpen ? <FinancialInstitutionFormModal institution={null} context={context} suggestions={items} onClose={() => setFormOpen(false)} onSaved={() => { setFormOpen(false); void refresh(); }} /> : null}
    </Card>
    <div className="page-stack">
      <Card title="Onde a financeira aparece">
        {selectedId ? <div className="page-stack"><Alert title="Notificação ao proprietário" tone="info"><Bell size={14} aria-hidden /> O nome da financeira acompanha a comunicação do processo.</Alert><Alert title="Lote do leilão" tone="info"><Gavel size={14} aria-hidden /> A informação acompanha o veículo quando houver leilão.</Alert></div> : <p style={{ color: "var(--text-secondary)" }}>Marque “Sim” e escolha a financeira para relacioná-la às comunicações do processo.</p>}
        {!confirmed ? <p style={{ color: "var(--text-secondary)" }}>O veículo ainda está em remoção; a confirmação será feita na chegada ao pátio.</p> : null}
      </Card>
      <Card title="Na lista de Processos">
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-12)" }}><Car size={20} aria-hidden color="var(--color-primary)" /><div><strong>{selectedId ? "1" : "0"}</strong><div style={{ color: "var(--text-secondary)" }}>veículo financiado neste processo</div></div></div>
      </Card>
    </div>
    </div>
  );
}
