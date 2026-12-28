import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './src/providers/AuthProvider';
import { TenantProvider } from './src/providers/TenantProvider';
import { useAuditEvents } from './src/modules/audit/useAuditEvents';
function Probe() { const state = useAuditEvents(); return <><span id="count">{state.data.events.length}</span><span id="ids">{state.data.events.map(e => e.id).join(',')}</span>{state.hasMore && <button onClick={state.loadMore}>more</button>}</>; }
createRoot(document.getElementById('root')!).render(<AuthProvider><TenantProvider><Probe /></TenantProvider></AuthProvider>);
