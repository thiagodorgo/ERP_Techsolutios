// B-LEG-M08-04 — vista de pessoas possivelmente duplicadas (/cadastros/pessoas?vista=duplicadas): cópia em PT-BR, sem termo técnico, nenhum dado
// fabricado, acesso não permitido sem `parties:merge`; e o indicador "Possivelmente duplicadas" em Pessoas
// só aparece para quem pode unir cadastros.
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

const storage=new Map<string,string>();Object.defineProperty(globalThis,"window",{configurable:true,value:{localStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)},addEventListener(){},removeEventListener(){},dispatchEvent(){return true},setTimeout:globalThis.setTimeout.bind(globalThis)}});Object.defineProperty(globalThis,"document",{configurable:true,value:{getElementById:()=>null}});

async function render(page:"duplicadas"|"pessoas",permissions:string[],entry="/cadastros/pessoas"){
  process.env.VITE_USE_MOCKS="true";storage.clear();
  const {mockSessionForEmail}=await import("../src/mocks/auth/context");
  const {setStoredSessionPermissions}=await import("./helpers/session-permissions");
  const {AuthProvider}=await import("../src/providers/AuthProvider");
  const {TenantProvider}=await import("../src/providers/TenantProvider");
  const {PermissionProvider}=await import("../src/providers/PermissionProvider");
  const {DuplicadasPage}=await import("../src/modules/registry/parties/pages/DuplicadasPage");
  const {PessoasPage}=await import("../src/modules/registry/parties/pages/PessoasPage");
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"),permissions);
  storage.set("erp-techsolutions.active-context",JSON.stringify({tenantId:"tenant-synthetic",tenantName:"Organização Sintética",tenantStatus:"active",role:"Gestor Operacional",permissions,enabledModules:[],scope:"tenant"}));
  const body=page==="duplicadas"?<DuplicadasPage/>:<PessoasPage/>;
  return renderToString(<MemoryRouter initialEntries={[entry]}><AuthProvider><TenantProvider><PermissionProvider>{body}</PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>);
}

test("Duplicadas mostra o padrão (cabeçalho, indicadores clicáveis, carregando) sem fabricar registro",async()=>{
  const html=await render("duplicadas",["parties:read","parties:merge"]);
  assert.match(html,/Pessoas possivelmente duplicadas/);
  assert.match(html,/Possivelmente duplicadas/);
  assert.match(html,/Unidas recentemente/);
  assert.match(html,/aria-pressed="true"/);
  assert.match(html,/aria-busy="true"/);
  const text=html.replace(/<[^>]+>/g," ");
  assert.doesNotMatch(text,/tenant|merge|party|canonical|MERGED/i);
});

test("Duplicadas sem parties:merge mostra acesso não permitido e nenhuma ação",async()=>{
  const html=await render("duplicadas",["parties:read"]);
  assert.match(html,/Acesso não permitido/);
  assert.doesNotMatch(html,/Unir cadastros|Desfazer a fusão/);
});

test("Pessoas mostra o indicador de duplicadas só com parties:merge",async()=>{
  assert.match(await render("pessoas",["parties:read","parties:merge"]),/Possivelmente duplicadas/);
  assert.doesNotMatch(await render("pessoas",["parties:read"]),/Possivelmente duplicadas/);
});

test("a vista ?vista=duplicadas de /cadastros/pessoas abre a fila de duplicadas (sem rota nova)",async()=>{
  const html=await render("pessoas",["parties:read","parties:merge"],"/cadastros/pessoas?vista=duplicadas");
  assert.match(html,/Pessoas possivelmente duplicadas/);
  assert.match(html,/Unidas recentemente/);
  assert.doesNotMatch(html,/Pessoas cadastradas/);
});
