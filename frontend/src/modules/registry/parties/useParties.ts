import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listPartyRegistry } from "./parties.service";
import type { PartyRegistryData, PartyRegistryQuery } from "./parties.types";

const EMPTY:PartyRegistryData={rows:[],total:0,page:1,pageSize:25,summary:{active:0,noDocument:0,noAddress:0,withProcess:0},byKind:{},registrationsByMonth:[]};
export function useParties(query:PartyRegistryQuery){const {session}=useAuth();const {activeContext}=useTenantContext();const [data,setData]=useState(EMPTY);const [loading,setLoading]=useState(true);const [error,setError]=useState<string|null>(null);const request=useRef(0);const context=useMemo(()=>({token:session?.accessToken,tenantId:activeContext?.tenantId,branchId:activeContext?.branchId,role:activeContext?.role,permissions:activeContext?.permissions}),[activeContext,session?.accessToken]);const refresh=useCallback(async()=>{if(!activeContext)return;const current=++request.current;setLoading(true);setError(null);try{const next=await listPartyRegistry(context,query);if(current===request.current)setData(next);}catch{if(current===request.current)setError("Não foi possível carregar as pessoas. Tente novamente.");}finally{if(current===request.current)setLoading(false);}},[activeContext,context,query]);useEffect(()=>{void refresh();return()=>{request.current++;};},[refresh]);return {data,loading,error,refresh,context};}
