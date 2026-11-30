import { useCallback, useEffect, useState, type CSSProperties } from "react";

import { Alert, Button, Skeleton } from "../../../components/ui";
import {
  getOrganizationProfile,
  putOrganizationProfile,
  type OrganizationProfile,
} from "../organization-profile.service";
import type { TenantSettingsApiContext } from "../tenant-settings.types";

const cardStyle: CSSProperties = { background: "#fff", border: "1px solid #E2E8F0", borderRadius: 13, padding: 20 };
const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 };

type FieldProps = { readonly label: string; readonly value: string | null; readonly disabled: boolean; readonly onChange: (value: string) => void };
function Field({ label, value, disabled, onChange }: FieldProps) {
  return <label className="ui-field"><span>{label}</span><input className="ui-input" value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value)} /></label>;
}

type Props = { readonly context: TenantSettingsApiContext; readonly canUpdate: boolean };

export function OrganizationProfileCard({ context, canUpdate }: Props) {
  const [profile, setProfile] = useState<OrganizationProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProfile(await getOrganizationProfile(context));
    } catch {
      setError("Não foi possível carregar os dados cadastrais da organização.");
    } finally {
      setLoading(false);
    }
  }, [context]);

  useEffect(() => { void load(); }, [load]);

  function patch(fields: Partial<OrganizationProfile>) {
    setProfile((current) => current ? { ...current, ...fields } : current);
  }

  function patchAddress(key: keyof OrganizationProfile["address"], value: string) {
    setProfile((current) => current ? { ...current, address: { ...current.address, [key]: value || null } } : current);
  }

  function patchContact(group: "contact" | "accountant", key: "name" | "email" | "phone", value: string) {
    setProfile((current) => current ? { ...current, [group]: { ...current[group], [key]: value || null } } : current);
  }

  async function save() {
    if (!profile || !canUpdate || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      setProfile(await putOrganizationProfile(context, profile));
      setNotice("Dados cadastrais salvos.");
    } catch {
      setError("Não foi possível salvar os dados cadastrais. Nada foi alterado.");
    } finally {
      setSaving(false);
    }
  }

  return <section aria-labelledby="organization-profile-title" style={cardStyle}>
    <div className="page-heading page-heading--row">
      <div><h2 id="organization-profile-title">Dados da organização</h2><p>Cadastro empresarial, contato principal e contador.</p></div>
    </div>
    {loading ? <Skeleton lines={5} /> : null}
    {error ? <Alert title="Dados cadastrais indisponíveis" tone="warning">{error}</Alert> : null}
    {profile && !loading ? <>
      <div style={gridStyle}>
        <Field label="Nome empresarial cadastrado" value={profile.legalName} disabled={!canUpdate || saving} onChange={(value) => patch({ legalName: value || null })} />
        <Field label="Nome fantasia" value={profile.tradeName} disabled={!canUpdate || saving} onChange={(value) => patch({ tradeName: value || null })} />
        <Field label="CNPJ ou CPF" value={profile.document} disabled={!canUpdate || saving} onChange={(value) => patch({ document: value || null })} />
        <Field label="Inscrição estadual" value={profile.stateRegistration} disabled={!canUpdate || saving} onChange={(value) => patch({ stateRegistration: value || null })} />
        <Field label="E-mail" value={profile.email} disabled={!canUpdate || saving} onChange={(value) => patch({ email: value || null })} />
        <Field label="Telefone" value={profile.phone} disabled={!canUpdate || saving} onChange={(value) => patch({ phone: value || null })} />
        <Field label="CEP" value={profile.address.postalCode} disabled={!canUpdate || saving} onChange={(value) => patchAddress("postalCode", value)} />
        <Field label="Logradouro" value={profile.address.street} disabled={!canUpdate || saving} onChange={(value) => patchAddress("street", value)} />
        <Field label="Número" value={profile.address.number} disabled={!canUpdate || saving} onChange={(value) => patchAddress("number", value)} />
        <Field label="Complemento" value={profile.address.complement} disabled={!canUpdate || saving} onChange={(value) => patchAddress("complement", value)} />
        <Field label="Bairro" value={profile.address.district} disabled={!canUpdate || saving} onChange={(value) => patchAddress("district", value)} />
        <Field label="Cidade" value={profile.address.city} disabled={!canUpdate || saving} onChange={(value) => patchAddress("city", value)} />
        <Field label="Código IBGE" value={profile.address.cityIbge} disabled={!canUpdate || saving} onChange={(value) => patchAddress("cityIbge", value)} />
        <Field label="UF" value={profile.address.state} disabled={!canUpdate || saving} onChange={(value) => patchAddress("state", value)} />
        <Field label="Contato principal" value={profile.contact.name} disabled={!canUpdate || saving} onChange={(value) => patchContact("contact", "name", value)} />
        <Field label="E-mail do contato" value={profile.contact.email} disabled={!canUpdate || saving} onChange={(value) => patchContact("contact", "email", value)} />
        <Field label="Telefone do contato" value={profile.contact.phone} disabled={!canUpdate || saving} onChange={(value) => patchContact("contact", "phone", value)} />
        <Field label="Contador" value={profile.accountant.name} disabled={!canUpdate || saving} onChange={(value) => patchContact("accountant", "name", value)} />
        <Field label="E-mail do contador" value={profile.accountant.email} disabled={!canUpdate || saving} onChange={(value) => patchContact("accountant", "email", value)} />
        <Field label="Telefone do contador" value={profile.accountant.phone} disabled={!canUpdate || saving} onChange={(value) => patchContact("accountant", "phone", value)} />
      </div>
      {notice ? <div role="status" className="ui-alert ui-alert--info">{notice}</div> : null}
      {canUpdate ? <Button type="button" disabled={saving} onClick={() => void save()}>{saving ? "Salvando…" : "Salvar dados da organização"}</Button> : null}
    </> : null}
  </section>;
}
