"use client";

import { useEffect, useState, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Search, X, Check, Landmark, SlidersHorizontal, Plus, Trash2, Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/Switch";
import { supabase } from "@/lib/supabaseClient";

interface AutoContabilizacionDrawerProps {
    isOpen: boolean;
    onClose: () => void;
}

interface ReglaRetencion {
    id: number;
    nit: string;
    proveedor: string | null;
    cuenta_contable: string;
    wt_codes: string[];
    activo: boolean;
    notas?: string | null;
}

interface CuentaOption {
    codigo: string;
    descripcion: string;
}

const normalizeNitBase = (nit: any) => String(nit || "").split("-")[0].replace(/\D/g, "");

export function AutoContabilizacionDrawer({ isOpen, onClose }: AutoContabilizacionDrawerProps) {
    const [providers, setProviders] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [search, setSearch] = useState("");
    const [onlyActive, setOnlyActive] = useState(false);
    const [missingCol, setMissingCol] = useState(false);

    // Reglas de retención (NIT + Cuenta -> WTCode[])
    const [reglasByNit, setReglasByNit] = useState<Record<string, ReglaRetencion[]>>({});
    const [cuentasCatalog, setCuentasCatalog] = useState<CuentaOption[]>([]);
    const [expandedNit, setExpandedNit] = useState<string | null>(null);
    const [newCuentaInput, setNewCuentaInput] = useState("");
    const [newWtInput, setNewWtInput] = useState("");
    const [savingRule, setSavingRule] = useState(false);
    const [deletingRuleId, setDeletingRuleId] = useState<number | null>(null);

    const fetchProviders = async (searchTerm = "", activeOnly = false) => {
        setLoading(true);
        try {
            let query = supabase
                .from("proveedores")
                .select("id, razon_social, numero_identificacion, contabilizacion_automatica")
                .order("contabilizacion_automatica", { ascending: false })
                .order("razon_social", { ascending: true });

            if (searchTerm.trim()) {
                query = query.or(
                    `razon_social.ilike.%${searchTerm.trim()}%,numero_identificacion.ilike.%${searchTerm.trim()}%`
                );
            }
            if (activeOnly) {
                query = query.eq("contabilizacion_automatica", true);
            }

            const { data, error } = await query.limit(500);
            if (error) {
                if (error.code === "42703" || String(error.message || "").includes("contabilizacion_automatica")) {
                    setMissingCol(true);
                    setProviders([]);
                    return;
                }
                throw error;
            }
            setMissingCol(false);
            setProviders(data || []);
        } catch (err) {
            console.error("Error fetching auto-accounting providers:", err);
        } finally {
            setLoading(false);
        }
    };

    const fetchReglas = async () => {
        try {
            const { data, error } = await supabase
                .from("reglas_retencion_proveedor")
                .select("id, nit, proveedor, cuenta_contable, wt_codes, activo, notas")
                .eq("activo", true)
                .order("cuenta_contable", { ascending: true })
                .limit(1000);
            if (error) return;
            const grouped: Record<string, ReglaRetencion[]> = {};
            for (const r of (data || []) as ReglaRetencion[]) {
                const key = normalizeNitBase(r.nit);
                if (!key) continue;
                if (!grouped[key]) grouped[key] = [];
                grouped[key].push(r);
            }
            setReglasByNit(grouped);
        } catch (err) {
            console.error("Error fetching reglas_retencion_proveedor:", err);
        }
    };

    const fetchCuentas = async () => {
        if (cuentasCatalog.length > 0) return;
        try {
            const { data } = await supabase
                .from("Articulos")
                .select("AcctCode, Dscription")
                .order("AcctCode", { ascending: true })
                .limit(1000);
            const map = new Map<string, string>();
            map.set("22050510", "CUENTA PUENTE PROVEEDORES NAL");
            for (const row of data || []) {
                const code = String((row as any).AcctCode || "").trim();
                const desc = String((row as any).Dscription || "").trim();
                if (code && !map.has(code)) map.set(code, desc);
            }
            setCuentasCatalog(
                Array.from(map.entries()).map(([codigo, descripcion]) => ({ codigo, descripcion }))
            );
        } catch (err) {
            console.error("Error fetching Articulos accounts:", err);
        }
    };

    useEffect(() => {
        if (!isOpen) return;
        fetchReglas();
        fetchCuentas();
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        const timer = setTimeout(() => {
            if (search.length >= 2 || search.length === 0) {
                fetchProviders(search, onlyActive);
            }
        }, 400);
        return () => clearTimeout(timer);
    }, [search, onlyActive, isOpen]);

    const cuentaDescMap = useMemo(() => {
        const m = new Map<string, string>();
        for (const c of cuentasCatalog) m.set(c.codigo, c.descripcion);
        return m;
    }, [cuentasCatalog]);

    const toggleProvider = async (id: string, currentValue: boolean) => {
        const newValue = !currentValue;
        setProviders((prev) =>
            prev.map((p) => (p.id === id ? { ...p, contabilizacion_automatica: newValue } : p))
        );
        try {
            const { error } = await supabase
                .from("proveedores")
                .update({ contabilizacion_automatica: newValue })
                .eq("id", id);
            if (error) throw error;
        } catch (err: any) {
            console.error("Error updating contabilizacion_automatica:", err);
            setProviders((prev) =>
                prev.map((p) => (p.id === id ? { ...p, contabilizacion_automatica: currentValue } : p))
            );
            alert(err?.message || "Error al actualizar el proveedor.");
        }
    };

    const handleSaveRule = async (nitRaw: string, proveedorName: string) => {
        const nit = normalizeNitBase(nitRaw);
        const acctMatch = newCuentaInput.trim().match(/^(\d+)/);
        const cuenta = acctMatch ? acctMatch[1] : newCuentaInput.trim();
        if (!nit || !cuenta) {
            alert("Ingresa una cuenta contable válida (ej. 73451505).");
            return;
        }

        const wtCodes = Array.from(
            new Set(
                newWtInput
                    .split(/[,+;\s]+/)
                    .map((c) => c.trim().toUpperCase())
                    .filter(Boolean)
            )
        );

        setSavingRule(true);
        try {
            const { data, error } = await supabase
                .from("reglas_retencion_proveedor")
                .upsert(
                    {
                        nit,
                        proveedor: proveedorName || null,
                        cuenta_contable: cuenta,
                        wt_codes: wtCodes,
                        activo: true,
                        notas: "Configurada desde panel Contabilización Automática",
                        updated_at: new Date().toISOString(),
                    },
                    { onConflict: "nit,cuenta_contable" }
                )
                .select("id, nit, proveedor, cuenta_contable, wt_codes, activo, notas")
                .single();

            if (error) throw error;

            setReglasByNit((prev) => {
                const list = (prev[nit] || []).filter((r) => r.cuenta_contable !== cuenta);
                return {
                    ...prev,
                    [nit]: [...list, data as ReglaRetencion].sort((a, b) =>
                        a.cuenta_contable.localeCompare(b.cuenta_contable)
                    ),
                };
            });
            setNewCuentaInput("");
            setNewWtInput("");
        } catch (err: any) {
            console.error("Error saving retention rule:", err);
            alert(err?.message || "No se pudo guardar la regla de retención.");
        } finally {
            setSavingRule(false);
        }
    };

    const handleDeleteRule = async (nit: string, ruleId: number) => {
        setDeletingRuleId(ruleId);
        try {
            const { error } = await supabase
                .from("reglas_retencion_proveedor")
                .delete()
                .eq("id", ruleId);
            if (error) throw error;
            setReglasByNit((prev) => ({
                ...prev,
                [nit]: (prev[nit] || []).filter((r) => r.id !== ruleId),
            }));
        } catch (err: any) {
            console.error("Error deleting retention rule:", err);
            alert(err?.message || "No se pudo eliminar la regla.");
        } finally {
            setDeletingRuleId(null);
        }
    };

    return (
        <AnimatePresence>
            {isOpen && (
                <div className="fixed inset-0 z-[95] flex justify-end">
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={onClose}
                        className="absolute inset-0 bg-[#254153]/25 backdrop-blur-sm"
                    />
                    <motion.div
                        initial={{ x: "100%" }}
                        animate={{ x: 0 }}
                        exit={{ x: "100%" }}
                        transition={{ type: "spring", damping: 25, stiffness: 200 }}
                        className="relative w-full max-w-lg bg-white shadow-2xl h-full flex flex-col border-l border-gray-100"
                    >
                        <div className="p-6 border-b border-gray-50 flex items-center justify-between bg-white sticky top-0 z-10">
                            <div>
                                <h2 className="text-xl font-bold text-[#254153] flex items-center gap-2">
                                    <Landmark className="h-5 w-5 text-blue-600" />
                                    Contabilización Automática
                                </h2>
                                <p className="text-xs text-gray-400 font-medium">
                                    Activa proveedores y configura reglas de retención por cuenta
                                </p>
                            </div>
                            <button
                                onClick={onClose}
                                className="h-9 w-9 flex items-center justify-center rounded-full bg-gray-100 text-gray-400 hover:bg-red-50 hover:text-red-500 transition-colors"
                            >
                                <X className="h-5 w-5" />
                            </button>
                        </div>

                        <div className="p-4 border-b border-gray-50 bg-gray-50/50 space-y-3">
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                                <input
                                    type="text"
                                    placeholder="Buscar proveedor o NIT..."
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    className="w-full h-11 pl-10 pr-4 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/15 focus:border-blue-400 transition-all font-medium"
                                />
                            </div>
                            <div className="flex items-center justify-between gap-2">
                                <button
                                    onClick={() => setOnlyActive(!onlyActive)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${
                                        onlyActive
                                            ? "bg-blue-100 text-blue-700 border border-blue-200"
                                            : "bg-white text-gray-500 hover:bg-gray-100 border border-gray-200 shadow-xs"
                                    }`}
                                >
                                    <Check className="h-3 w-3" /> Solo Activos
                                </button>
                                <span className="text-[11px] font-bold text-gray-400">
                                    {providers.filter((p) => p.contabilizacion_automatica).length} activos en lista
                                </span>
                            </div>
                        </div>

                        <datalist id="cuentas-contables-reglas-list">
                            {cuentasCatalog.map((c) => (
                                <option key={c.codigo} value={`${c.codigo} - ${c.descripcion}`} />
                            ))}
                        </datalist>

                        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 custom-scrollbar">
                            {missingCol ? (
                                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
                                    <p className="font-black">Falta crear la columna en Supabase</p>
                                    <p className="font-medium">
                                        Ejecuta este SQL en el SQL Editor de Supabase para habilitar los interruptores:
                                    </p>
                                    <pre className="p-2.5 rounded-xl bg-white border border-amber-200 text-[11px] font-mono overflow-x-auto select-all">
                                        ALTER TABLE public.proveedores ADD COLUMN IF NOT EXISTS contabilizacion_automatica BOOLEAN NOT NULL DEFAULT false;
                                    </pre>
                                </div>
                            ) : loading ? (
                                Array.from({ length: 8 }).map((_, i) => (
                                    <div key={i} className="h-16 bg-gray-50 rounded-2xl animate-pulse" />
                                ))
                            ) : providers.length === 0 ? (
                                <div className="p-6 text-center text-xs font-bold text-gray-400">
                                    No se encontraron proveedores con ese filtro.
                                </div>
                            ) : (
                                providers.map((p) => {
                                    const nitBase = normalizeNitBase(p.numero_identificacion);
                                    const provRules = reglasByNit[nitBase] || [];
                                    const isExpanded = expandedNit === nitBase && nitBase !== "";

                                    return (
                                        <div
                                            key={p.id}
                                            className={`rounded-2xl border transition-all duration-200 ${
                                                p.contabilizacion_automatica
                                                    ? "bg-blue-50/40 border-blue-200 shadow-xs"
                                                    : "bg-white border-gray-100 hover:border-gray-200 shadow-xs"
                                            }`}
                                        >
                                            <div className="p-4 flex items-center justify-between gap-3">
                                                <div className="flex-1 min-w-0">
                                                    <p
                                                        className={`text-sm font-bold truncate ${
                                                            p.contabilizacion_automatica ? "text-blue-900" : "text-[#254153]"
                                                        }`}
                                                    >
                                                        {p.razon_social || "S/N"}
                                                    </p>
                                                    <div className="flex flex-wrap items-center gap-2 mt-1">
                                                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">
                                                            NIT: {p.numero_identificacion || "N/A"}
                                                        </span>
                                                        {p.contabilizacion_automatica && (
                                                            <span className="flex items-center gap-1 text-[9px] font-black text-blue-700 bg-blue-100 px-1.5 py-0.5 rounded-sm uppercase tracking-tighter">
                                                                <Check className="h-2 w-2" /> Activo
                                                            </span>
                                                        )}
                                                        {p.contabilizacion_automatica && nitBase && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setExpandedNit(isExpanded ? null : nitBase);
                                                                    setNewCuentaInput("");
                                                                    setNewWtInput("");
                                                                }}
                                                                className={`flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border transition-colors ${
                                                                    isExpanded || provRules.length > 0
                                                                        ? "bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100"
                                                                        : "bg-white text-gray-500 border-gray-200 hover:bg-gray-50"
                                                                }`}
                                                            >
                                                                <SlidersHorizontal className="h-2.5 w-2.5" />
                                                                {provRules.length > 0 ? `Reglas (${provRules.length})` : "+ Reglas"}
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                                <Switch
                                                    checked={!!p.contabilizacion_automatica}
                                                    onChange={() => toggleProvider(p.id, !!p.contabilizacion_automatica)}
                                                />
                                            </div>

                                            {isExpanded && (
                                                <div className="px-4 pb-4 pt-2 border-t border-blue-100 bg-white/80 rounded-b-2xl space-y-3">
                                                    <p className="text-[11px] font-bold text-[#254153]">
                                                        Reglas de retención por cuenta contable
                                                    </p>

                                                    {provRules.length > 0 ? (
                                                        <div className="space-y-1.5">
                                                            {provRules.map((rule) => (
                                                                <div
                                                                    key={rule.id}
                                                                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gray-50 border border-gray-100 text-xs"
                                                                >
                                                                    <div className="min-w-0 flex-1">
                                                                        <p className="font-bold text-[#254153] truncate">
                                                                            {rule.cuenta_contable}
                                                                            {cuentaDescMap.get(rule.cuenta_contable)
                                                                                ? ` - ${cuentaDescMap.get(rule.cuenta_contable)}`
                                                                                : ""}
                                                                        </p>
                                                                        <div className="flex flex-wrap gap-1 mt-1">
                                                                            {rule.wt_codes.length > 0 ? (
                                                                                rule.wt_codes.map((code) => (
                                                                                    <span
                                                                                        key={code}
                                                                                        className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-black"
                                                                                    >
                                                                                        {code}
                                                                                    </span>
                                                                                ))
                                                                            ) : (
                                                                                <span className="px-1.5 py-0.5 rounded bg-gray-200 text-gray-600 text-[10px] font-bold">
                                                                                    Sin retención
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                    <button
                                                                        type="button"
                                                                        disabled={deletingRuleId === rule.id}
                                                                        onClick={() => handleDeleteRule(nitBase, rule.id)}
                                                                        className="h-7 w-7 rounded-lg flex items-center justify-center text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                                                                        title="Eliminar regla"
                                                                    >
                                                                        {deletingRuleId === rule.id ? (
                                                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                                        ) : (
                                                                            <Trash2 className="h-3.5 w-3.5" />
                                                                        )}
                                                                    </button>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <p className="text-[11px] text-gray-400 italic">
                                                            Sin reglas específicas (usa la ficha de SAP si tiene 0, 1 o 1 RF + 1 ICA).
                                                        </p>
                                                    )}

                                                    <div className="p-3 rounded-xl bg-blue-50/50 border border-blue-100 space-y-2">
                                                        <input
                                                            type="text"
                                                            list="cuentas-contables-reglas-list"
                                                            placeholder="Cuenta contable (ej. 73451505)"
                                                            value={newCuentaInput}
                                                            onChange={(e) => setNewCuentaInput(e.target.value)}
                                                            className="w-full h-9 px-3 rounded-lg bg-white border border-gray-200 text-xs font-medium focus:outline-none focus:border-blue-400"
                                                        />
                                                        <input
                                                            type="text"
                                                            placeholder="Códigos WT SAP (ej. RFCD o ICA7, RFS6 — vacío = sin ret.)"
                                                            value={newWtInput}
                                                            onChange={(e) => setNewWtInput(e.target.value)}
                                                            className="w-full h-9 px-3 rounded-lg bg-white border border-gray-200 text-xs font-medium uppercase focus:outline-none focus:border-blue-400"
                                                        />
                                                        <button
                                                            type="button"
                                                            disabled={savingRule || !newCuentaInput.trim()}
                                                            onClick={() => handleSaveRule(nitBase, p.razon_social || "")}
                                                            className="w-full h-9 rounded-lg bg-[#254153] hover:bg-[#1a2f3d] disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
                                                        >
                                                            {savingRule ? (
                                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                            ) : (
                                                                <Plus className="h-3.5 w-3.5" />
                                                            )}
                                                            Guardar regla
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        <div className="p-5 bg-gray-50/60 border-t border-gray-100">
                            <div className="flex items-start gap-3 p-3.5 bg-white rounded-2xl border border-gray-100 shadow-sm">
                                <div className="mt-0.5 h-8 w-8 rounded-lg bg-blue-50 flex items-center justify-center text-blue-600 shrink-0">
                                    <Landmark className="h-4 w-4" />
                                </div>
                                <div className="text-[10px] text-gray-500 font-medium leading-relaxed">
                                    <p className="text-xs font-bold text-gray-800 mb-0.5">Lista y reglas compartidas (Facturas y Doc. Soporte)</p>
                                    Los proveedores con 0, 1 o 1 RF + 1 ICA funcionan directo desde SAP. Para proveedores con varias ReteFuentes, agrega aquí sus reglas por cuenta contable (soporta hasta 2+ ReteFuentes simultáneas con bases parciales).
                                </div>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
}
