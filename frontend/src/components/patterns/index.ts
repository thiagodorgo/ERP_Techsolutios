// PR-A TELAS PADRONIZADAS — componentes compartilhados do padrão transversal
// (docs/juntas/J-TELAS-PADRONIZADAS.md §1). CSS nas classes .pat-* em src/styles/app.css.

export { PageHeader } from "./PageHeader";
export type { PageHeaderProps } from "./PageHeader";
export { kpiRowClass } from "./kpiRow";
export type { KpiRowColumns } from "./kpiRow";
export { KpiStatCard } from "./KpiStatCard";
export type { KpiStatCardProps, KpiStatTag } from "./KpiStatCard";
export { TablePager } from "./TablePager";
export type { TablePagerProps } from "./TablePager";
export { StatusPill } from "./StatusPill";
export type { StatusPillProps } from "./StatusPill";
export { InitialsAvatar, initialsOf } from "./InitialsAvatar";
export type { InitialsAvatarProps } from "./InitialsAvatar";

export { CepAddressFields } from "./CepAddressFields";
export type { CepAddressFieldsProps, AddressFormValue } from "./CepAddressFields";

export { StatePanel, StatePanelAction } from "./StatePanel";
export type { StatePanelTone } from "./StatePanel";
export { StaleDataBanner, formatClockTime } from "./StaleDataBanner";
