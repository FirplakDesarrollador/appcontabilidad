"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Search, X, Check, Landmark } from "lucide-react";
import { Switch } from "@/components/ui/Switch";
import { supabase } from "@/lib/supabaseClient";

interface AutoContabilizacionDrawerProps {
    isOpen: boolean;
    onClose: () => void;
}

export function AutoContabilizacionDrawer({ isOpen, onClose }: AutoContabilizacionDrawerProps) {
    const [providers, setProviders] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [search, setSearch] = useState("");
    const [onlyActive, setOnlyActive] = useState(false);
    const [missingCol, setMissingCol] = useState(false);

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

    useEffect(() => {
        if (!isOpen) return;
        const timer = setTimeout(() => {
            if (search.length >= 2 || search.length === 0) {
                fetchProviders(search, onlyActive);
            }
        }, 400);
        return () => clearTimeout(timer);
    }, [search, onlyActive, isOpen]);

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
                        className="relative w-full max-w-md bg-white shadow-2xl h-full flex flex-col border-l border-gray-100"
                    >
                        <div className="p-6 border-b border-gray-50 flex items-center justify-between bg-white sticky top-0 z-10">
                            <div>
                                <h2 className="text-xl font-bold text-[#254153] flex items-center gap-2">
                                    <Landmark className="h-5 w-5 text-blue-600" />
                                    Contabilización Automática
                                </h2>
                                <p className="text-xs text-gray-400 font-medium">
                                    Activa los proveedores habilitados para contabilizar en SAP (Facturas y Documentos Soporte)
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
                                providers.map((p) => (
                                    <div
                                        key={p.id}
                                        className={`p-4 rounded-2xl border transition-all duration-200 flex items-center justify-between gap-3 ${
                                            p.contabilizacion_automatica
                                                ? "bg-blue-50/40 border-blue-200 shadow-xs"
                                                : "bg-white border-gray-100 hover:border-gray-200 shadow-xs"
                                        }`}
                                    >
                                        <div className="flex-1 min-w-0">
                                            <p
                                                className={`text-sm font-bold truncate ${
                                                    p.contabilizacion_automatica ? "text-blue-900" : "text-[#254153]"
                                                }`}
                                            >
                                                {p.razon_social || "S/N"}
                                            </p>
                                            <div className="flex items-center gap-2 mt-1">
                                                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">
                                                    NIT: {p.numero_identificacion || "N/A"}
                                                </span>
                                                {p.contabilizacion_automatica && (
                                                    <span className="flex items-center gap-1 text-[9px] font-black text-blue-700 bg-blue-100 px-1.5 py-0.5 rounded-sm uppercase tracking-tighter">
                                                        <Check className="h-2 w-2" /> Activo
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <Switch
                                            checked={!!p.contabilizacion_automatica}
                                            onChange={() => toggleProvider(p.id, !!p.contabilizacion_automatica)}
                                        />
                                    </div>
                                ))
                            )}
                        </div>

                        <div className="p-5 bg-gray-50/60 border-t border-gray-100">
                            <div className="flex items-start gap-3 p-3.5 bg-white rounded-2xl border border-gray-100 shadow-sm">
                                <div className="mt-0.5 h-8 w-8 rounded-lg bg-blue-50 flex items-center justify-center text-blue-600 shrink-0">
                                    <Landmark className="h-4 w-4" />
                                </div>
                                <div className="text-[10px] text-gray-500 font-medium leading-relaxed">
                                    <p className="text-xs font-bold text-gray-800 mb-0.5">Lista compartida con Facturas y Documentos Soporte</p>
                                    Solo autorretenedores, 1 retención o 1 ReteFuente + 1 ReteICA respetando bases mínimas SAP. Siempre pasan a preliminar manual: Notas Crédito, anticipo/tarjeta, USD o diferencias de IVA/IR.
                                </div>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
}
