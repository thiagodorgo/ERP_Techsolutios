import { Car, Landmark, Lock, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";

import { KpiStatCard } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Input, Select } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { FinancialInstitutionFormModal } from "../../../registry/financial-institutions/components/FinancialInstitutionFormModal";
import { searchFinancialInstitutionsForProcess } from "../../../registry/financial-institutions/financial-institutions.adapter";
import { describeFinancialInstitutionError } from "../../../registry/financial-institutions/financial-institutions.errors";
import { createFinancialInstitution } from "../../../registry/financial-institutions/financial-institutions.service";
import type { FinancialInstitutionItem } from "../../../registry/financial-institutions/financial-institutions.types";
import { useFinancialInstitutions } from "../../../registry/financial-institutions/useFinancialInstitutions";
import type { ProcessDetail, ProcessesApiContext } from "../processes.types";
import { updateProcess } from "../processes.service";

type Props = {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  readonly onChanged: () => void;
};

const muted = { color: "var(--text-secondary)" } as const;

/**
 * B-LEG-M12-07b (t1-08..t1-11) — financiamento do processo no dossiê: "Possui financiamento?", a escolha da
 * financeira numa lista com busca, o "Incluir financeira «nome digitado»" para quem pode cadastrar, onde a
 * financeira aparece e o atalho para os financiados na lista de Processos. O servidor é a autoridade: gravar
 * exige `impound:update`, cadastrar exige `financial_institutions:manage`.
 */
export function ProcessFinancialInstitutionCard({ process, context, onChanged }: Props) {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const canRead = can("financial_institutions:read");
  const canManage = can("financial_institutions:manage");
  const canUpdateProcess = can("impound:update");
  const { items, loading, error, refresh } = useFinancialInstitutions({ enabled: canRead });
  const [selectedId, setSelectedId] = useState(process.financialInstitutionId ?? "");
  const [hasFinancing, setHasFinancing] = useState(Boolean(process.financialInstitutionId));
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const confirmed = process.status !== "IN_REMOVAL";
  const editable = confirmed && canUpdateProcess && canRead;
  const { matches, canInclude } = useMemo(
    () => searchFinancialInstitutionsForProcess(items, query, process.financialInstitutionId),
    [items, query, process.financialInstitutionId],
  );
  const selectedName = items.find((item) => item.id === selectedId)?.name ?? (selectedId === process.financialInstitutionId ? process.financialInstitutionName : null);
  const financedTotal = items.reduce((sum, item) => sum + item.processCount, 0);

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
    const name = query.trim();
    if (!name) return;
    setSaving(true);
    setActionError(null);
    try {
      const created = await createFinancialInstitution(context, { name });
      await updateProcess(context, process.id, { financialInstitutionId: created.id });
      setSelectedId(created.id);
      setHasFinancing(true);
      setQuery("");
      await refresh();
      onChanged();
    } catch (cause) {
      setActionError(describeFinancialInstitutionError(cause, "Não foi possível incluir a financeira."));
    } finally {
      setSaving(false);
    }
  }

  function pickExisting(item: FinancialInstitutionItem) {
    setFormOpen(false);
    setQuery("");
    void save(item.id);
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "var(--space-16)", alignItems: "start" }}>
      <Card title="Pessoas e restrições" action={<span style={{ ...muted, fontSize: "var(--text-xs)" }}>Proprietário, comprador e restrições do veículo</span>}>
        <div className="page-stack">
          <div><strong><Landmark size={15} aria-hidden style={{ verticalAlign: "-2px" }} /> Financiamento</strong></div>
          {actionError ? <div role="alert"><Alert title="Não foi possível salvar" tone="danger">{actionError}</Alert></div> : null}
          {error ? <Alert title="Não foi possível carregar as financeiras" tone="warning">{error} <Button size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button></Alert> : null}
          {!confirmed ? <Alert title="Financeira indisponível nesta etapa" tone="info">Processo ainda “Em remoção” não aceita a financeira: o campo libera quando o veículo chega ao pátio.</Alert> : null}
          {confirmed && !editable ? (
            <p style={muted}>
              {selectedName ? <>Financeira do processo: <strong>{selectedName}</strong>.</> : "Processo sem financeira."}
              {" "}Seu perfil não altera a financeira deste processo.
            </p>
          ) : null}
          {editable ? (
            <>
              <div className="ui-field">
                <span id="process-financing-label">Possui financiamento?</span>
                <div className="pat-os-tabs" role="group" aria-labelledby="process-financing-label">
                  <button type="button" className={hasFinancing ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} aria-pressed={hasFinancing} disabled={saving} onClick={() => setHasFinancing(true)}>Sim</button>
                  <button type="button" className={!hasFinancing ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} aria-pressed={!hasFinancing} disabled={saving} onClick={() => void save(null)}>Não</button>
                </div>
                <small>“Não” deixa o processo sem financeira.</small>
              </div>
              {hasFinancing ? (
                <>
                  <Input label="Buscar financeira" type="search" value={query} maxLength={160} disabled={saving} onChange={(event) => setQuery(event.target.value)} placeholder="Digite parte do nome" helper="Procura também pelos outros nomes da financeira." />
                  <Select label="Financeira" value={selectedId} disabled={loading || saving} onChange={(event) => void save(event.target.value || null)}>
                    <option value="">{matches.length ? "Escolha uma financeira" : "Nenhuma financeira com este nome"}</option>
                    {selectedId && !matches.some((item) => item.id === selectedId) && selectedName ? <option value={selectedId}>{selectedName}</option> : null}
                    {matches.map((item) => <option key={item.id} value={item.id}>{item.name}{item.aliases.length ? ` (também ${item.aliases.join(", ")})` : ""}{item.isGlobal ? " · comum" : ""}</option>)}
                  </Select>
                  <small style={muted}>O nome fica no processo e vai para a notificação ao proprietário e para o leilão.</small>
                  {canManage ? (
                    canInclude ? (
                      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" }}>
                        <Button type="button" variant="secondary" disabled={saving} onClick={() => void quickCreate()}><Plus size={14} aria-hidden /> Incluir financeira “{query.trim()}”</Button>
                        <span style={muted}>só o nome; o servidor confere se já existe</span>
                        <Button type="button" variant="ghost" onClick={() => setFormOpen(true)}>Cadastro completo</Button>
                      </div>
                    ) : null
                  ) : (
                    <Alert title="Sem permissão para incluir" tone="warning"><Lock size={14} aria-hidden /> Quem não pode cadastrar financeira só escolhe da lista; a opção “Incluir” não aparece. Peça a quem cuida do cadastro.</Alert>
                  )}
                </>
              ) : null}
            </>
          ) : null}
        </div>
        {formOpen ? <FinancialInstitutionFormModal institution={null} context={context} suggestions={items} onClose={() => setFormOpen(false)} onUseExisting={pickExisting} onSaved={(saved) => { setFormOpen(false); void refresh(); void save(saved.id); }} /> : null}
      </Card>
      <div className="page-stack">
        <Card title="Onde a financeira aparece">
          {selectedName ? (
            <div className="page-stack">
              <Alert title="Notificação ao proprietário" tone="info">Cópia à financeira credora: {selectedName}.</Alert>
              <Alert title="Leilão" tone="info">Credor informado no lote do leilão.</Alert>
            </div>
          ) : <p style={muted}>Sem financeira, a notificação e o leilão seguem sem credor.</p>}
          {!confirmed ? <p style={muted}>O veículo ainda está em remoção; a financeira se informa na chegada ao pátio.</p> : null}
        </Card>
        {canRead ? (
          <Card title="Na lista de Processos">
            <div className="pat-kpi-row" style={{ margin: 0 }}>
              <KpiStatCard icon={Car} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && items.length === 0 ? "—" : financedTotal} label="Financiados" hint="clique para filtrar a lista" onClick={() => navigate("/patios/processos?financiado=sim")} />
            </div>
            {selectedName ? <Chip tone="info">Este processo conta como financiado</Chip> : null}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
