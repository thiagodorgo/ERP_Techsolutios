import type { ReactNode } from "react";

interface BillingSectionProps {
  readonly title: string;
  readonly hint?: string;
  readonly side?: ReactNode;
  readonly legend?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

export function BillingSection({ title, hint, side, legend, className, children }: BillingSectionProps) {
  return (
    <section className={className ? `cb-card ${className}` : "cb-card"} aria-label={title}>
      <div className="cb-card__head">
        <div>
          <h2 className="cb-card__title">{title}</h2>
          {hint ? <div className="cb-card__hint">{hint}</div> : null}
        </div>
        {side}
        {legend}
      </div>
      {children}
    </section>
  );
}
