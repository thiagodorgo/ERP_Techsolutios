import { Checkbox } from "../../../components/ui";

export const NOTIFICATION_SUBJECTS = [
  { key: "fine.due", label: "Multa a vencer", permissions: ["fines:read"] },
  { key: "insurance.renewal", label: "Seguro a vencer", permissions: ["insurance_policies:read"] },
  { key: "maintenance.due", label: "Manutenção próxima", permissions: ["maintenance_orders:read"] },
  { key: "inventory.reorder_point", label: "Estoque no ponto de reposição", permissions: ["inventory_items:read"] },
  { key: "approval.approved", label: "Aprovação concedida", permissions: ["work_orders:read"] },
  { key: "checklist_run.completed", label: "Vistoria concluída", permissions: ["checklist_runs:read", "checklist_runs:create"] },
  { key: "checklist_run.acknowledgement_created", label: "Ciência registrada", permissions: ["checklist_runs:read", "checklist_runs:create"] },
] as const;

type NotificationSubject = (typeof NOTIFICATION_SUBJECTS)[number];

export function NotificationSection({ subjects, muted, onChange }: {
  readonly subjects: readonly NotificationSubject[];
  readonly muted: readonly string[];
  readonly onChange: (key: string, receive: boolean) => void;
}) {
  return (
    <section className="pat-card" aria-labelledby="cfg-notificacoes">
      <h2 className="cfg__titulo" id="cfg-notificacoes">Avisos no sino</h2>
      <p className="cfg__sub">Marque os avisos que quer receber no sino. Os silenciados continuam na central de notificações.</p>
      <div className="cfg__acoes" role="group" aria-labelledby="cfg-notificacoes">
        {subjects.map(({ key, label }) => (
          <Checkbox key={key} label={label} checked={!muted.includes(key)} onChange={(event) => onChange(key, event.currentTarget.checked)} />
        ))}
      </div>
    </section>
  );
}
