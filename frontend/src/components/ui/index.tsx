import { AlertTriangle, ChevronDown, Eye, EyeOff, Info, Search, X } from "lucide-react";
import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

type Tone = "default" | "success" | "warning" | "danger" | "info" | "pending" | "audit";

export function Button({
  children,
  variant = "primary",
  size = "md",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" }) {
  return (
    <button className={`ui-button ui-button--${variant} ui-button--${size}`} {...props}>
      {children}
    </button>
  );
}

export function Input({ label, helper, ...props }: InputHTMLAttributes<HTMLInputElement> & { label?: string; helper?: string }) {
  return (
    <label className="ui-field">
      {label ? <span>{label}</span> : null}
      <input className="ui-input" {...props} />
      {helper ? <small>{helper}</small> : null}
    </label>
  );
}

type BrazilianMask = "document" | "postalCode";

function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

export function formatBrazilianDocument(value: string): string {
  const digits = onlyDigits(value).slice(0, 14);
  if (digits.length <= 11) {
    return digits
      .replace(/^(\d{3})(\d)/, "$1.$2")
      .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
      .replace(/\.(\d{3})(\d)/, ".$1-$2");
  }
  return digits
    .replace(/^(\d{2})(\d)/, "$1.$2")
    .replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d)/, ".$1/$2")
    .replace(/(\d{4})(\d)/, "$1-$2");
}

export function formatBrazilianPostalCode(value: string): string {
  return onlyDigits(value).slice(0, 8).replace(/^(\d{5})(\d)/, "$1-$2");
}

export function MaskedInput({
  label,
  mask,
  value,
  onValueChange,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> & {
  readonly label: string;
  readonly mask: BrazilianMask;
  readonly value: string | null;
  readonly onValueChange: (value: string) => void;
}) {
  const format = mask === "document" ? formatBrazilianDocument : formatBrazilianPostalCode;
  return (
    <Input
      {...props}
      label={label}
      inputMode="numeric"
      value={format(value ?? "")}
      onChange={(event) => onValueChange(onlyDigits(event.currentTarget.value))}
    />
  );
}

export function PasswordInput({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="ui-field">
      {label ? <span>{label}</span> : null}
      <span className="ui-password">
        <input className="ui-input" type={visible ? "text" : "password"} {...props} />
        <button type="button" aria-label={visible ? "Ocultar senha" : "Mostrar senha"} onClick={() => setVisible((value) => !value)}>
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </span>
    </label>
  );
}

export function Select({
  label,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label?: string; children: ReactNode }) {
  return (
    <label className="ui-field">
      {label ? <span>{label}</span> : null}
      <span className="ui-select">
        <select {...props}>{children}</select>
        <ChevronDown size={16} aria-hidden />
      </span>
    </label>
  );
}

export function Checkbox({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="ui-checkbox">
      <input type="checkbox" {...props} />
      <span>{label}</span>
    </label>
  );
}

export function Badge({ children, tone = "default" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`ui-badge ui-tone-${tone}`}>{children}</span>;
}

export function Chip({ children, tone = "default" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`ui-chip ui-tone-${tone}`}>{children}</span>;
}

export function Alert({ title, children, tone = "info", action }: { title: string; children: ReactNode; tone?: "info" | "warning" | "danger"; action?: ReactNode }) {
  const Icon = tone === "info" ? Info : AlertTriangle;
  return (
    <section className={`ui-alert ui-alert--${tone}`}>
      <Icon size={18} />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
      {action ? <div className="ui-alert__action">{action}</div> : null}
    </section>
  );
}

export function Card({ children, title, action }: { children: ReactNode; title?: string; action?: ReactNode }) {
  return (
    <section className="ui-card">
      {title || action ? (
        <header className="ui-card__header">
          {title ? <h2>{title}</h2> : <span />}
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Drawer({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="ui-overlay" role="presentation">
      <aside className="ui-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button type="button" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </header>
        {children}
      </aside>
    </div>
  );
}

export function Modal({
  title,
  open,
  onClose,
  children,
  size = "md",
  footer,
}: {
  title: string;
  open: boolean;
  /** Sem `onClose` a janela não tem botão de fechar (passo obrigatório). */
  onClose?: () => void;
  children: ReactNode;
  size?: "md" | "lg" | "landscape";
  /** Rodapé fixo (ações sempre visíveis), usado nas variantes `lg`/`landscape`. */
  footer?: ReactNode;
}) {
  if (!open) return null;
  const boxed = size !== "md";
  const className = size === "landscape"
    ? "ui-modal ui-modal--lg ui-modal--landscape"
    : size === "lg" ? "ui-modal ui-modal--lg" : "ui-modal";
  return (
    <div className="ui-overlay ui-overlay--center" role="presentation">
      <section
        className={className}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          {onClose ? (
            <button type="button" onClick={onClose} aria-label="Fechar">
              <X size={18} />
            </button>
          ) : null}
        </header>
        {boxed ? <div className="ui-modal__body">{children}</div> : children}
        {boxed && footer ? <div className="ui-modal__footer">{footer}</div> : null}
      </section>
    </div>
  );
}

export function Accordion({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="ui-accordion">
      <button type="button" onClick={() => setOpen((value) => !value)}>
        <span>{title}</span>
        <ChevronDown size={16} className={open ? "is-open" : ""} />
      </button>
      {open ? <div>{children}</div> : null}
    </section>
  );
}

export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="ui-tooltip">
      {children}
      <span role="tooltip">{label}</span>
    </span>
  );
}

export function Table<T>({
  columns,
  rows,
  keyForRow,
  onRowClick,
}: {
  columns: Array<{ key: string; header: string; render: (row: T) => ReactNode }>;
  rows: T[];
  keyForRow: (row: T) => string;
  onRowClick?: (row: T) => void;
}) {
  return (
    <div className="ui-table-wrap">
      <table className="ui-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key}>{column.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={keyForRow(row)} onClick={() => onRowClick?.(row)}>
              {columns.map((column) => (
                <td key={column.key}>{column.render(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs({
  tabs,
  active,
  onChange,
  variant = "segmented",
  label,
}: {
  tabs: Array<{ id: string; label: string }>;
  active: string;
  onChange: (id: string) => void;
  variant?: "segmented" | "underline";
  label?: string;
}) {
  return (
    <div className={variant === "underline" ? "ui-tabs-underline" : "ui-tabs"} role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" role="tab" aria-selected={active === tab.id} className={active === tab.id ? "is-active" : ""} onClick={() => onChange(tab.id)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="ui-skeleton" aria-busy="true">
      {Array.from({ length: lines }).map((_, index) => (
        <span key={index} />
      ))}
    </div>
  );
}

export function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <section className="ui-state">
      <strong>{title}</strong>
      <p>{detail}</p>
    </section>
  );
}

export function ErrorState({
  title,
  detail,
  onAction,
  actionLabel,
}: {
  title: string;
  detail: string;
  /** B-TELAS-PERMISSAO-POR-USUARIO-b — ação opcional de recuperação (ex.: "Tentar novamente"). */
  onAction?: () => void;
  actionLabel?: string;
}) {
  return (
    <section className="ui-state ui-state--error">
      <AlertTriangle size={20} />
      <strong>{title}</strong>
      <p>{detail}</p>
      {onAction ? (
        <Button variant="secondary" size="sm" onClick={onAction}>
          {actionLabel ?? "Tentar novamente"}
        </Button>
      ) : null}
    </section>
  );
}

export function SearchBar({ value, onChange, placeholder = "Buscar" }: { value: string; onChange: (value: string) => void; placeholder?: string }) {
  return (
    <label className="ui-search">
      <Search size={16} />
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}

// B-USERS-ACESSO-SEG (T1 · Emenda 6, item 1) — componentes que nasceram na troca de senha, cada um no seu arquivo.
export { PASSWORD_STRENGTH_LABELS, PasswordStrengthMeter, passwordStrength } from "./PasswordStrengthMeter";
export type { PasswordStrengthLevel } from "./PasswordStrengthMeter";
export { RequirementChecklist } from "./RequirementChecklist";
export type { RequirementItem, RequirementStatus } from "./RequirementChecklist";
export { StepList } from "./StepList";
export type { StepItem, StepState } from "./StepList";
export { Switch } from "./Switch";
export type { SwitchProps } from "./Switch";
