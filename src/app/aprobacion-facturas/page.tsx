"use client";

import React, { useEffect, useState, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Sidebar } from "@/components/layout/Sidebar";
import { supabase } from "@/lib/supabaseClient";
import { motion, AnimatePresence } from "framer-motion";
import { Search, Bell, RefreshCw, Paperclip, ChevronLeft, ChevronRight, ChevronDown, Loader2, FileText, Edit2, User, X, Check, Copy, ShieldCheck, DollarSign, CloudUpload, Landmark, Calendar, Hash, ArrowLeft, ArrowUpDown, AlertCircle, Plus, Trash2, RotateCcw, FileSpreadsheet } from "lucide-react";
import { ProviderRuleManager } from '@/components/ProviderRuleManager';
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { CreateInvoiceModal } from "@/components/modals/CreateInvoiceModal";
import { useSidebar } from "@/context/SidebarContext";
import { useAuth } from "@/context/AuthContext";
import { Menu, Download } from "lucide-react";
import * as XLSX from "xlsx";
import { AgGridReact } from 'ag-grid-react';
import type { CustomFloatingFilterProps } from 'ag-grid-react';
import { ModuleRegistry, AllCommunityModule, themeQuartz } from 'ag-grid-community';
import { SearchableSelect } from "@/components/ui/SearchableSelect";

// Configure AG Grid v35+ Modules
ModuleRegistry.registerModules([AllCommunityModule]);

const AG_GRID_LOCALE_ES = {
    // Text Filter
    filterOoo: 'Buscar...',
    empty: 'Elige uno',
    equals: 'Igual a',
    notEqual: 'Diferente a',
    lessThan: 'Menor que',
    greaterThan: 'Mayor que',
    lessThanOrEqual: 'Menor o igual a',
    greaterThanOrEqual: 'Mayor o igual a',
    inRange: 'Rango',
    contains: 'Buscar...',
    notContains: 'No contiene',
    startsWith: 'Inicia con',
    endsWith: 'Termina con',
    blank: 'En blanco',
    notBlank: 'No en blanco',

    // Filter Conditions
    andCondition: 'Y',
    orCondition: 'O',

    // Filter Buttons
    applyFilter: 'Aplicar',
    resetFilter: 'Reiniciar',
    clearFilter: 'Limpiar',
    cancelFilter: 'Cancelar',

    // Core
    noRowsToShow: 'No hay registros para mostrar',
    loadingOoo: 'Cargando...',
};

function parseLocalDateKey(val: any): { key: string; label: string } | null {
    if (!val) return null;
    try {
        let d: Date;
        if (val instanceof Date) {
            d = val;
        } else if (typeof val === 'number') {
            d = new Date(val);
        } else if (typeof val === 'string') {
            const trimmed = val.trim();
            if (!trimmed || trimmed.toLowerCase().includes('sin fecha') || trimmed.toLowerCase().includes('sin procesar')) {
                return null;
            }
            d = new Date(trimmed);
        } else {
            return null;
        }

        if (isNaN(d.getTime())) return null;

        const year = d.getFullYear();
        if (year < 2000 || year > 2100) return null;

        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');

        return {
            key: `${year}-${month}-${day}`,
            label: `${day}/${month}/${year}`
        };
    } catch {
        return null;
    }
}

function DateDropdownFloatingFilter(props: CustomFloatingFilterProps & { invoices?: any[] }) {
    const colId = props.column.getColId();
    const field = (props as any).colDef?.field || (props.column as any)?.getColDef?.()?.field;
    const buttonRef = useRef<HTMLButtonElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);
    const [isOpen, setIsOpen] = useState(false);
    const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; width: number } | null>(null);
    const [searchQuery, setSearchQuery] = useState('');

    const dates = useMemo(() => {
        const datesMap = new Map<string, { key: string; label: string; count: number }>();
        const list = props.invoices || [];
        list.forEach((inv: any) => {
            const rawVal = colId === 'Creado' ? (inv.Creado || inv.Created) : inv[field || colId];
            const parsed = parseLocalDateKey(rawVal);
            if (parsed) {
                const curr = datesMap.get(parsed.key);
                if (curr) curr.count++;
                else datesMap.set(parsed.key, { ...parsed, count: 1 });
            }
        });
        return Array.from(datesMap.values()).sort((a, b) => b.key.localeCompare(a.key));
    }, [props.invoices, colId, field]);

    const selectedFilter = (props.model as any)?.filter || props.model?.value || '';
    const selectedKeys = useMemo(() => {
        if (!selectedFilter) return [];
        return selectedFilter.split(',').filter(Boolean);
    }, [selectedFilter]);

    const onModelChange = props.onModelChange;

    useEffect(() => {
        if (selectedKeys.length > 0 && dates.length > 0) {
            const validKeys = selectedKeys.filter(key => dates.some(d => d.key === key));
            if (validKeys.length !== selectedKeys.length) {
                if (validKeys.length === 0) {
                    onModelChange(null);
                } else {
                    onModelChange({
                        filterType: 'text',
                        type: 'equals',
                        filter: validKeys.join(',')
                    });
                }
            }
        }
    }, [dates, selectedKeys, onModelChange]);

    const handleToggleDate = (key: string) => {
        const next = selectedKeys.includes(key)
            ? selectedKeys.filter(k => k !== key)
            : [...selectedKeys, key];

        if (next.length === 0) {
            onModelChange(null);
        } else {
            onModelChange({
                filterType: 'text',
                type: 'equals',
                filter: next.join(',')
            });
        }
    };

    const handleSelectAll = () => {
        onModelChange({
            filterType: 'text',
            type: 'equals',
            filter: dates.map(d => d.key).join(',')
        });
    };

    const handleClear = (e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        onModelChange(null);
    };

    const toggleOpen = () => {
        if (isOpen) {
            setIsOpen(false);
            return;
        }
        if (buttonRef.current) {
            const rect = buttonRef.current.getBoundingClientRect();
            const popoverWidth = Math.max(rect.width, 240);
            let left = rect.left;
            if (left + popoverWidth > window.innerWidth - 16) {
                left = window.innerWidth - popoverWidth - 16;
            }
            setPopoverPos({
                top: rect.bottom + 4,
                left: Math.max(8, left),
                width: popoverWidth
            });
            setSearchQuery('');
            setIsOpen(true);
        }
    };

    useEffect(() => {
        if (!isOpen) return;
        const handleDown = (e: MouseEvent) => {
            if (
                popoverRef.current && !popoverRef.current.contains(e.target as Node) &&
                buttonRef.current && !buttonRef.current.contains(e.target as Node)
            ) {
                setIsOpen(false);
            }
        };
        const handleScrollOrResize = (e: Event) => {
            if (e.type === 'scroll' && e.target && popoverRef.current) {
                const targetNode = e.target as Node;
                if (popoverRef.current === targetNode || popoverRef.current.contains(targetNode)) {
                    return;
                }
            }
            setIsOpen(false);
        };
        document.addEventListener('mousedown', handleDown);
        window.addEventListener('resize', handleScrollOrResize);
        window.addEventListener('scroll', handleScrollOrResize, true);
        return () => {
            document.removeEventListener('mousedown', handleDown);
            window.removeEventListener('resize', handleScrollOrResize);
            window.removeEventListener('scroll', handleScrollOrResize, true);
        };
    }, [isOpen]);

    const filteredDates = useMemo(() => {
        if (!searchQuery.trim()) return dates;
        const q = searchQuery.toLowerCase();
        return dates.filter(d => d.label.toLowerCase().includes(q) || d.key.includes(q));
    }, [dates, searchQuery]);

    const triggerLabel = useMemo(() => {
        if (selectedKeys.length === 0) return 'Todas las fechas';
        if (selectedKeys.length === 1) {
            const found = dates.find(d => d.key === selectedKeys[0]);
            return found ? found.label : selectedKeys[0];
        }
        if (selectedKeys.length === dates.length && dates.length > 0) {
            return `Todas (${dates.length})`;
        }
        return `${selectedKeys.length} fechas`;
    }, [selectedKeys, dates]);

    return (
        <div className="w-full h-full flex items-center px-1 relative">
            <button
                ref={buttonRef}
                type="button"
                onClick={toggleOpen}
                className={`w-full h-8 text-[11px] font-bold rounded-lg px-2 flex items-center justify-between gap-1 shadow-sm transition-all border outline-none cursor-pointer ${
                    selectedKeys.length > 0
                        ? 'bg-blue-50/70 border-blue-200 text-[#254153] hover:border-blue-400'
                        : 'bg-white border-gray-200 text-gray-700 hover:border-gray-400'
                }`}
                title="Filtrar por una o varias fechas"
            >
                <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                    {selectedKeys.length > 1 && (
                        <span className="bg-[#254153] text-white text-[9px] px-1.5 py-0.2 rounded-full font-black flex-shrink-0">
                            {selectedKeys.length}
                        </span>
                    )}
                    <span className="truncate">{triggerLabel}</span>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                    {selectedKeys.length > 0 && (
                        <span
                            role="button"
                            tabIndex={0}
                            onClick={handleClear}
                            className="p-0.5 rounded-md hover:bg-black/10 text-gray-400 hover:text-gray-700 cursor-pointer"
                            title="Limpiar filtro de fecha"
                        >
                            <X className="h-3 w-3" />
                        </span>
                    )}
                    <ChevronDown className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isOpen ? 'rotate-180 text-[#254153]' : ''}`} />
                </div>
            </button>

            {isOpen && popoverPos && typeof document !== 'undefined' && createPortal(
                <div
                    ref={popoverRef}
                    onMouseDown={(e) => e.stopPropagation()}
                    style={{
                        position: 'fixed',
                        top: popoverPos.top,
                        left: popoverPos.left,
                        minWidth: 230,
                        maxWidth: 290,
                        zIndex: 9999
                    }}
                    className="bg-white rounded-2xl shadow-2xl border border-gray-100 p-2.5 flex flex-col gap-2 select-none animate-in fade-in duration-100"
                >
                    {/* Header & Acciones rápidas */}
                    <div className="flex items-center justify-between pb-1.5 border-b border-gray-100">
                        <div className="flex items-center gap-1.5">
                            <Calendar className="h-3.5 w-3.5 text-[#254153]" />
                            <span className="text-[11px] font-extrabold text-[#254153] tracking-tight">
                                Fechas ({selectedKeys.length}/{dates.length})
                            </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px]">
                            <button
                                type="button"
                                onClick={handleSelectAll}
                                className="text-blue-600 hover:text-blue-800 font-bold px-1.5 py-0.5 rounded hover:bg-blue-50 transition-colors"
                            >
                                Todas
                            </button>
                            <span className="text-gray-300">|</span>
                            <button
                                type="button"
                                onClick={() => handleClear()}
                                className="text-gray-500 hover:text-red-600 font-bold px-1.5 py-0.5 rounded hover:bg-red-50 transition-colors"
                            >
                                Limpiar
                            </button>
                        </div>
                    </div>

                    {/* Buscador si hay más de 5 fechas */}
                    {dates.length > 5 && (
                        <div className="relative">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-gray-400" />
                            <input
                                type="text"
                                placeholder="Buscar fecha..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="w-full h-7 pl-7 pr-2 text-[11px] font-medium bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:border-[#254153] focus:bg-white transition-colors"
                            />
                        </div>
                    )}

                    {/* Lista con checkboxes */}
                    <div className="max-h-56 overflow-y-auto flex flex-col gap-0.5 pr-1 py-0.5 overscroll-contain">
                        {filteredDates.length === 0 ? (
                            <div className="text-[11px] text-gray-400 py-3 text-center italic">No hay fechas coincidentes</div>
                        ) : (
                            filteredDates.map(d => {
                                const isChecked = selectedKeys.includes(d.key);
                                return (
                                    <label
                                        key={d.key}
                                        onClick={(e) => e.stopPropagation()}
                                        className={`flex items-center justify-between p-1.5 rounded-lg cursor-pointer transition-colors ${
                                            isChecked
                                                ? 'bg-blue-50/80 font-bold text-[#254153]'
                                                : 'hover:bg-gray-50 text-gray-700 font-medium'
                                        }`}
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <input
                                                type="checkbox"
                                                checked={isChecked}
                                                onChange={() => handleToggleDate(d.key)}
                                                className="h-3.5 w-3.5 rounded border-gray-300 text-[#254153] focus:ring-[#254153] cursor-pointer"
                                            />
                                            <span className="text-[11px] truncate">{d.label}</span>
                                        </div>
                                        <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded-full bg-gray-100 text-gray-500">
                                            {d.count}
                                        </span>
                                    </label>
                                );
                            })
                        )}
                    </div>

                    {/* Footer con botón Listo */}
                    <div className="pt-1.5 border-t border-gray-100 flex items-center justify-between">
                        <span className="text-[10px] text-gray-400 italic">
                            {selectedKeys.length === 0 ? 'Sin filtro activo' : `${selectedKeys.length} seleccionada(s)`}
                        </span>
                        <button
                            type="button"
                            onClick={() => setIsOpen(false)}
                            className="px-3 py-1 bg-[#254153] text-white rounded-lg text-[11px] font-bold hover:bg-[#1a2e3b] transition-colors shadow-sm"
                        >
                            Listo
                        </button>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
}

interface ManualAttachment {
    name: string;
    url: string;
    path?: string;
    type?: string;
    size?: number;
    uploadedAt?: string;
}

interface SharePointInvoice {
    id: string;
    Proveedor?: string;
    Nro_Factura?: string;
    Nit?: string;
    Monto?: string;
    Responsable_de_Autorizar?: string;
    Aprobacion_Doliente?: string;
    Gestion_Contabilidad?: string;
    Consecutivo?: string;
    Observaciones?: string;
    OData__RegistrationDate?: string;
    Created?: string;
    Documento_x0020_PDF?: string;
    FechaAprobacion?: string;
    FechaProcesado?: string | null;
    DigitadoPor?: string | null;
    ProcesadoPor?: string | null;
    adjuntos_url?: ManualAttachment[] | string | null;
    tiene_anticipo?: string | boolean | null;
    [key: string]: any;
}

function ModalInfoItem({ icon, label, value, subValue }: { icon: React.ReactNode, label: string, value?: string, subValue?: string }) {
    return (
        <div className="flex items-start gap-4">
            <div className="h-10 w-10 rounded-xl bg-gray-50 flex items-center justify-center text-[#254153] flex-shrink-0">
                {React.cloneElement(icon as React.ReactElement<any>, { className: "h-5 w-5" })}
            </div>
            <div className="min-w-0">
                <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mb-0.5">{label}</p>
                <p className="text-sm font-bold text-[#254153] truncate">{value || 'N/A'}</p>
                {subValue && <p className="text-[10px] text-gray-400 mt-0.5 font-medium">{subValue}</p>}
            </div>
        </div>
    );
}

export default function InvoicesPage() {
    const gridRef = useRef<AgGridReact>(null);
    const { toggleSidebar } = useSidebar();
    const { role, user } = useAuth();
    const [colWidths, setColWidths] = useState<Record<string, number>>({ 'C. Costos / Cuenta': 100 });

    // --- Persistencia de orden y dimensiones de columnas por usuario ---
    const getColumnStorageKey = () => {
        const userIdentifier = user?.email || user?.id || 'default_user';
        return `ag_grid_col_state_${userIdentifier}_aprobacion_facturas`;
    };

    const saveColumnState = () => {
        try {
            if (!gridRef.current || !gridRef.current.api) return;
            const state = gridRef.current.api.getColumnState();
            if (state && state.length > 0) {
                localStorage.setItem(getColumnStorageKey(), JSON.stringify(state));
            }
        } catch (err) {
            console.error("Error guardando estado de columnas:", err);
        }
    };

    const restoreColumnState = (apiInstance?: any) => {
        try {
            const api = apiInstance || gridRef.current?.api;
            if (!api) return;
            const saved = localStorage.getItem(getColumnStorageKey());
            if (saved) {
                const state = JSON.parse(saved);
                if (Array.isArray(state) && state.length > 0) {
                    api.applyColumnState({
                        state,
                        applyOrder: true,
                    });
                }
            }
        } catch (err) {
            console.error("Error restaurando estado de columnas:", err);
        }
    };

    const handleResetColumns = () => {
        try {
            if (!gridRef.current || !gridRef.current.api) return;
            localStorage.removeItem(getColumnStorageKey());
            gridRef.current.api.resetColumnState();
        } catch (err) {
            console.error("Error restableciendo columnas:", err);
        }
    };

    // Restaurar el orden personalizado cuando el usuario esté autenticado
    useEffect(() => {
        if (user && gridRef.current?.api) {
            restoreColumnState();
        }
    }, [user]);

    const handleResize = (e: React.MouseEvent, col: string) => {
        e.preventDefault();
        const startX = e.pageX;
        const thElement = (e.target as HTMLElement).closest('th');
        const startWidth = colWidths[col] || thElement?.offsetWidth || 150;
        
        const onMouseMove = (moveEvent: MouseEvent) => {
            const newWidth = Math.max(50, startWidth + (moveEvent.pageX - startX));
            setColWidths(prev => ({ ...prev, [col]: newWidth }));
        };
        
        const onMouseUp = () => {
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
        };
        
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    };

    const [pendingInvoices, setPendingInvoices] = useState<SharePointInvoice[]>([]);
    const [processedInvoices, setProcessedInvoices] = useState<SharePointInvoice[]>([]);
    const [pendingCount, setPendingCount] = useState(0);
    const [processedCount, setProcessedCount] = useState(0);
    const [toProcessCount, setToProcessCount] = useState(0);
    const [hasMoreProcessed, setHasMoreProcessed] = useState(true);
    const [loadingMoreProcessed, setLoadingMoreProcessed] = useState(false);

    const getProcesadoPorName = (email?: string) => {
        if (!email) return "Desconocido";
        const e = email.toLowerCase();
        if (e.includes("mateo.benavides")) return "Mateo Benavides Rios";
        if (e.includes("duvan.ramirez")) return "Duvan Esteban Ramirez Rua";
        if (e.includes("practicontabilidad")) return "Jesús Angel Villalobos Rincon";
        return email;
    };

    const invoices = useMemo(() => {
        const idSet = new Set(pendingInvoices.map(c => c.id));
        const combined = [...pendingInvoices];
        for (const item of processedInvoices) {
            if (!idSet.has(item.id)) combined.push(item);
        }
        return combined.sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
    }, [pendingInvoices, processedInvoices]);

    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState("");
    const [activeTab, setActiveTab] = useState<'pending' | 'to_process' | 'processed'>('pending');
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc' | null>(null);
    const [loadLimit, setLoadLimit] = useState<number | 'all'>(100);
    const [displayedRowCount, setDisplayedRowCount] = useState<number>(0);
    const [selectedInvoice, setSelectedInvoice] = useState<SharePointInvoice | null>(null);
    const [selectedResponsable, setSelectedResponsable] = useState<string>("all");
    const [isEditingResponsible, setIsEditingResponsible] = useState(false);
    const [userSearchQuery, setUserSearchQuery] = useState("");
    const [userSearchResults, setUserSearchResults] = useState<any[]>([]);
    const [isSearchingUsers, setIsSearchingUsers] = useState(false);
    const [isUpdatingResponsible, setIsUpdatingResponsible] = useState(false);
    const [pendingResponsibleUser, setPendingResponsibleUser] = useState<any>(null);
    const [isProvidersSidebarOpen, setIsProvidersSidebarOpen] = useState(false);
    const [providers, setProviders] = useState<any[]>([]);
    const [providersSearch, setProvidersSearch] = useState("");
    const [loadingProviders, setLoadingProviders] = useState(false);
    const [showOnlyActive, setShowOnlyActive] = useState(false);
    const [isAutoAccountingSidebarOpen, setIsAutoAccountingSidebarOpen] = useState(false);
    const [autoAccountingProviders, setAutoAccountingProviders] = useState<any[]>([]);
    const [autoAccountingSearch, setAutoAccountingSearch] = useState("");
    const [loadingAutoAccounting, setLoadingAutoAccounting] = useState(false);
    const [showOnlyAutoAccountingActive, setShowOnlyAutoAccountingActive] = useState(false);
    const [autoAccountingMissingCol, setAutoAccountingMissingCol] = useState(false);
    const [syncingId, setSyncingId] = useState<string | null>(null);
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [sapStatus, setSapStatus] = useState<'loading' | 'found' | 'not_found' | 'error' | null>(null);
    const [actionLoading, setActionLoading] = useState<string | null>(null);
    const [manualAttachmentFiles, setManualAttachmentFiles] = useState<File[]>([]);
    const [uploadingManualAttachments, setUploadingManualAttachments] = useState(false);
    const [expandedPdfUrl, setExpandedPdfUrl] = useState<string | null>(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [previewError, setPreviewError] = useState<string | null>(null);
    
    // Catalogos para reglas de aprobación
    const [centrosCostosList, setCentrosCostosList] = useState<any[]>([]);
    const [cuentasList, setCuentasList] = useState<any[]>([]);

    // Edición completa de detalles de factura (solo roles con permisos)
    const [isEditingDetails, setIsEditingDetails] = useState(false);
    const [isSavingDetails, setIsSavingDetails] = useState(false);
    const [editForm, setEditForm] = useState({
        Nro_Factura: "",
        Proveedor: "",
        Nit: "",
        Consecutivo: "",
        Valor_total: "",
        tiene_anticipo: "Sin anticipo",
        Observaciones: "",
        Aprobacion_Doliente: "Por Aprobar",
    });
    const [editDistribuciones, setEditDistribuciones] = useState<{ centroCosto: string; cuenta: string; valor: string }[]>([]);

    const [columnFilters, setColumnFilters] = useState({
        invoice: "",
        provider: "",
        amount: "",
        responsible: "",
        status: "",
        contabilidad: "",
        nit: "",
        consecutivo: "",
        observaciones: ""
    });

    // Opciones para los filtros dropdown
    const filterOptions = useMemo(() => {
        const options = {
            invoices: new Set<string>(),
            providers: new Set<string>(),
            responsibles: new Set<string>(),
            statuses: new Set<string>(),
            contabilidades: new Set<string>(),
        };

        invoices.forEach(inv => {
            if (inv.Nro_Factura) options.invoices.add(inv.Nro_Factura);
            if (inv.Proveedor) options.providers.add(inv.Proveedor);
            if (inv.Responsable_de_Autorizar) options.responsibles.add(inv.Responsable_de_Autorizar);
            if (inv.Aprobacion_Doliente) options.statuses.add(inv.Aprobacion_Doliente);
            if (inv.Gestion_Contabilidad) options.contabilidades.add(inv.Gestion_Contabilidad);
        });

        return {
            invoices: Array.from(options.invoices).sort(),
            providers: Array.from(options.providers).sort(),
            responsibles: Array.from(options.responsibles).sort(),
            statuses: Array.from(options.statuses).sort(),
            contabilidades: Array.from(options.contabilidades).sort(),
        };
    }, [invoices]);

    const [dataSource, setDataSource] = useState<'cache' | 'sharepoint' | 'loading'>('loading');

    const normalizeManualAttachments = (value: any): ManualAttachment[] => {
        if (!value) return [];
        if (Array.isArray(value)) return value;
        if (typeof value === "string") {
            try {
                const parsed = JSON.parse(value);
                return Array.isArray(parsed) ? parsed : [];
            } catch {
                if (value.startsWith("http")) {
                    return [{ name: "Documento Adjunto", url: value }];
                }
                return [];
            }
        }
        return [];
    };

    const normalizeInvoices = (items: any[]) => items.map((item: any) => {
        let documentInfo = null;
        const docUrl = item.documentos || item.fp;
        if (docUrl && typeof docUrl === 'string') {
            const cleanUrl = docUrl.split('?')[0];
            const urlExtMatch = cleanUrl.match(/\.([a-zA-Z0-9]+)$/);
            const ext = urlExtMatch ? urlExtMatch[1].toLowerCase() : 'pdf';
            const rawFileName = cleanUrl.split('/').pop();
            let parsedName = `${item.Nro_Factura || 'Factura'}.${ext}`;
            if (rawFileName) {
                try {
                    parsedName = decodeURIComponent(rawFileName);
                } catch {
                    parsedName = rawFileName;
                }
            }
            documentInfo = {
                fileName: parsedName,
                serverRelativeUrl: docUrl
            };
        } else if (item.documentInfo) {
            documentInfo = item.documentInfo;
        }
        return {
            ...item,
            id: item.id || item.ID || String(Math.random()),
            Monto: item.Valor_total ?? item["Valor total"] ?? item.Valortotal ?? item.Monto ?? 0,
            Nit: item.Nit || item.Title || "N/A",
            Proveedor: item.Proveedor || "N/A",
            Responsable_de_Autorizar: item.Responsable_de_Autorizar || "Sin asignar",
            FechaAprobacion: item.FechaAprobacion || null,
            FechaProcesado: item.FechaProcesado || null,
            DigitadoPor: item.DigitadoPor || item.ProcesadoPor || null,
            ProcesadoPor: item.ProcesadoPor || item.DigitadoPor || null,
            adjuntos_url: normalizeManualAttachments(item.adjuntos_url),
            documentInfo,
            Attachments: item.Attachments || !!item.documentos || !!item.fp
        };
    });

    const selectedDocInfo = useMemo(() => {
        if (!selectedInvoice) return null;
        const docUrl = selectedInvoice.documentInfo?.serverRelativeUrl || selectedInvoice.documentos || selectedInvoice.fp || '';
        const cleanDocUrl = typeof docUrl === 'string' ? docUrl.split('?')[0] : '';
        const detectedExt = (
            cleanDocUrl.match(/\.([a-zA-Z0-9]+)$/)?.[1] || 
            selectedInvoice.documentInfo?.fileName?.match(/\.([a-zA-Z0-9]+)$/)?.[1] || 
            'pdf'
        ).toLowerCase();
        const isExcel = ['xlsx', 'xls', 'csv'].includes(detectedExt);
        const isImage = ['png', 'jpg', 'jpeg', 'webp'].includes(detectedExt);
        const fileName = selectedInvoice.documentInfo?.fileName || `Factura_${selectedInvoice.Nro_Factura || 'Adjunta'}.${detectedExt}`;
        const downloadUrl = `/api/externo/factura/${selectedInvoice.id}/download/${encodeURIComponent(`${`RAD ${selectedInvoice.Consecutivo || selectedInvoice.id || ''} ${(selectedInvoice.Proveedor || '').replace(/[<>:"/\\|?*]/g, '').trim()} ${(selectedInvoice.Nro_Factura || '').replace(/[<>:"/\\|?*]/g, '').trim()}`.replace(/\s+/g, ' ').trim()}.${detectedExt}`)}?download=true&file=${encodeURIComponent(fileName)}`;

        return {
            docUrl,
            ext: detectedExt,
            isExcel,
            isImage,
            fileName,
            downloadUrl
        };
    }, [selectedInvoice]);

    useEffect(() => {
        if (selectedInvoice) {
            const docUrl = selectedInvoice.documentInfo?.serverRelativeUrl || selectedInvoice.documentos || selectedInvoice.fp || '';
            const cleanDocUrl = typeof docUrl === 'string' ? docUrl.split('?')[0] : '';
            const detectedExt = (
                cleanDocUrl.match(/\.([a-zA-Z0-9]+)$/)?.[1] || 
                selectedInvoice.documentInfo?.fileName?.match(/\.([a-zA-Z0-9]+)$/)?.[1] || 
                'pdf'
            ).toLowerCase();
            const isExcel = ['xlsx', 'xls', 'csv'].includes(detectedExt);

            if (isExcel) {
                setPreviewUrl(null);
                setPreviewError(null);
                setPreviewLoading(false);
            } else {
                handlePreview(selectedInvoice);
            }
        } else {
            setPreviewUrl(null);
            setPreviewError(null);
            setPreviewLoading(false);
        }
    }, [selectedInvoice]);

    const handlePreview = (invoice: any) => {
        setPreviewError(null);
        setPreviewLoading(true);
        const fileName = invoice?.documentInfo?.fileName || 'Factura.pdf';
        const apiUrl = `/api/externo/factura/${invoice.id}/download/${encodeURIComponent(`${`RAD ${invoice?.Consecutivo || invoice?.id || ''} ${(invoice?.Proveedor || '').replace(/[<>:"/\\|?*]/g, '').trim()} ${(invoice?.Nro_Factura || '').replace(/[<>:"/\\|?*]/g, '').trim()}`.replace(/\s+/g, ' ').trim()}.pdf`)}?file=${encodeURIComponent(fileName)}`;
        setPreviewUrl(apiUrl);
    };

    const handleUploadManualAttachments = async () => {
        if (!selectedInvoice || manualAttachmentFiles.length === 0) return;

        setUploadingManualAttachments(true);
        try {
            const formData = new FormData();
            formData.append("invoiceNumber", selectedInvoice.Nro_Factura || String(selectedInvoice.id));
            manualAttachmentFiles.forEach((file) => formData.append("files", file));

            const res = await fetch(`/api/facturas/${selectedInvoice.id}/adjuntos`, {
                method: "POST",
                body: formData,
            });
            const data = await res.json();

            if (!res.ok) throw new Error(data.error || "Error al cargar adjuntos");

            const attachments = normalizeManualAttachments(data.attachments);
            setPendingInvoices(prev => prev.map(inv =>
                String(inv.id) === String(selectedInvoice.id) ? { ...inv, adjuntos_url: attachments } : inv
            ));
            setProcessedInvoices(prev => prev.map(inv =>
                String(inv.id) === String(selectedInvoice.id) ? { ...inv, adjuntos_url: attachments } : inv
            ));
            setSelectedInvoice({ ...selectedInvoice, adjuntos_url: attachments });
            setManualAttachmentFiles([]);
            alert("Adjuntos cargados correctamente");
        } catch (error: any) {
            console.error("Error uploading manual attachments:", error);
            alert(error.message || "Error al cargar adjuntos");
        } finally {
            setUploadingManualAttachments(false);
        }
    };

    const handleDeleteManualAttachment = async (attachment: ManualAttachment) => {
        if (!selectedInvoice) return;
        const confirmed = window.confirm(`¿Quitar el adjunto "${attachment.name}" de esta factura?`);
        if (!confirmed) return;

        try {
            const res = await fetch(`/api/facturas/${selectedInvoice.id}/adjuntos`, {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    path: attachment.path,
                    url: attachment.url,
                }),
            });
            const data = await res.json();

            if (!res.ok) throw new Error(data.error || "Error al quitar adjunto");

            const attachments = normalizeManualAttachments(data.attachments);
            setPendingInvoices(prev => prev.map(inv =>
                inv.id === selectedInvoice.id ? { ...inv, adjuntos_url: attachments } : inv
            ));
            setProcessedInvoices(prev => prev.map(inv =>
                inv.id === selectedInvoice.id ? { ...inv, adjuntos_url: attachments } : inv
            ));
            setSelectedInvoice({ ...selectedInvoice, adjuntos_url: attachments });
        } catch (error: any) {
            console.error("Error deleting manual attachment:", error);
            alert(error.message || "Error al quitar adjunto");
        }
    };

    const fetchInvoices = async (refresh: boolean = false) => {
        try {
            setLoading(true);
            setDataSource('loading');
            
            const params = new URLSearchParams();
            if (refresh) params.append('refresh', 'true');
            params.append('pending', 'true'); 
            
            const response = await fetch(`/api/sharepoint/all?${params.toString()}`);
            const data = await response.json();

            if (data.success) {
                setPendingInvoices(normalizeInvoices(data.items));
                if (data.pendingCount !== undefined) setPendingCount(data.pendingCount);
                if (data.processedCount !== undefined) setProcessedCount(data.processedCount);
                if (data.toProcessCount !== undefined) setToProcessCount(data.toProcessCount);
                setDataSource(data.source);
            }
        } catch (error) {
            console.error("Error fetching invoices:", error);
        } finally {
            setLoading(false);
        }
    };

    const fetchHistory = async (reset: boolean = false, overrideLimit?: number | 'all') => {
        if (!reset && processedInvoices.length > 0) return; // Already loaded history
        
        try {
            setLoading(true);
            const activeLimit = overrideLimit !== undefined ? overrideLimit : loadLimit;
            const actualLimit = activeLimit === 'all' ? 100000 : activeLimit;
            const response = await fetch(`/api/sharepoint/all?history=true&offset=0&limit=${actualLimit}`); 
            const data = await response.json();

            if (data.success) {
                const normalized = normalizeInvoices(data.items);
                setProcessedInvoices(normalized);
                if (data.pendingCount !== undefined) setPendingCount(data.pendingCount);
                if (data.processedCount !== undefined) setProcessedCount(data.processedCount);
                if (data.toProcessCount !== undefined) setToProcessCount(data.toProcessCount);
            }
        } catch (error) {
            console.error("Error fetching history:", error);
        } finally {
            setLoading(false);
        }
    };



    useEffect(() => {
        if (activeTab === 'processed') {
            fetchHistory();
        }
    }, [activeTab]);

    useEffect(() => {
        fetchInvoices();
    }, []);

    useEffect(() => {
        setPendingResponsibleUser(null);
        setIsEditingResponsible(false);
        setIsEditingDetails(false);
    }, [selectedInvoice]);

    useEffect(() => {
        if (isProvidersSidebarOpen) {
            fetchProviders();
        }
    }, [isProvidersSidebarOpen]);

    useEffect(() => {
        const timer = setTimeout(async () => {
            if (userSearchQuery.length >= 3) {
                setIsSearchingUsers(true);
                try {
                    const res = await fetch(`/api/users/search?q=${encodeURIComponent(userSearchQuery)}`);
                    const data = await res.json();
                    setUserSearchResults(data.users || []);
                } catch (error) {
                    console.error("Error searching users:", error);
                } finally {
                    setIsSearchingUsers(false);
                }
            } else {
                setUserSearchResults([]);
            }
        }, 500);

        return () => clearTimeout(timer);
    }, [userSearchQuery]);

    const handleUpdateResponsible = async () => {
        if (!selectedInvoice || !pendingResponsibleUser) return;

        setIsUpdatingResponsible(true);
        try {
            const res = await fetch("/api/sharepoint/update-responsible", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    itemId: selectedInvoice.id,
                    userEmail: pendingResponsibleUser.email,
                    userName: pendingResponsibleUser.name,
                    assignedByName: selectedInvoice.Responsable_de_Autorizar,
                    invoiceNumber: selectedInvoice.Nro_Factura,
                    providerName: selectedInvoice.Proveedor
                })
            });

            if (res.ok) {
                // Update local state
                setPendingInvoices(prev => prev.map(inv =>
                    inv.id === selectedInvoice.id
                        ? { ...inv, Responsable_de_Autorizar: pendingResponsibleUser.name }
                        : inv
                ));
                setProcessedInvoices(prev => prev.map(inv =>
                    inv.id === selectedInvoice.id
                        ? { ...inv, Responsable_de_Autorizar: pendingResponsibleUser.name }
                        : inv
                ));
                setSelectedInvoice({ ...selectedInvoice, Responsable_de_Autorizar: pendingResponsibleUser.name });
                setIsEditingResponsible(false);
                setPendingResponsibleUser(null);
                setUserSearchQuery("");
                alert("Responsable actualizado correctamente");
            } else {
                const data = await res.json();
                alert(`Error al actualizar: ${data.error}`);
            }
        } catch (error) {
            console.error("Error updating responsible:", error);
            alert("Error de conexión al actualizar el responsable");
        } finally {
            setIsUpdatingResponsible(false);
        }
    };



    const fetchProviders = async (search?: string, onlyActive?: boolean) => {
        setLoadingProviders(true);
        try {
            let query = supabase
                .from('proveedores')
                .select('id, razon_social, numero_identificacion, aprobacion_automatica, proveedor_aprobacion_reglas(id, valor, porcentaje_desviacion, centro_costos, cuenta)')
                .order('razon_social', { ascending: true });

            if (search) {
                query = query.or(`razon_social.ilike.%${search}%,numero_identificacion.ilike.%${search}%`);
            }
            if (onlyActive) {
                query = query.eq('aprobacion_automatica', true);
            }
            
            // Limitamos a 500 para que sea rápido, si busca algo específico lo encontrará
            const { data, error } = await query.limit(500);

            if (error) throw error;

            if (search) {
                // Si es búsqueda, reemplazamos los resultados
                const sortedData = (data || []).sort((a, b) => {
                    if (a.aprobacion_automatica && !b.aprobacion_automatica) return -1;
                    if (!a.aprobacion_automatica && b.aprobacion_automatica) return 1;
                    return (a.razon_social || '').localeCompare(b.razon_social || '');
                });
                setProviders(sortedData);
            } else {
                // Si es carga inicial, combinamos con los que ya tienen aprobación automática activos
                // (Para que no desaparezcan de la vista los que ya configuró)
                setProviders(prev => {
                    const activeOnes = prev.filter(p => p.aprobacion_automatica);
                    const newOnes = data || [];
                    const combined = [...activeOnes];
                    
                    newOnes.forEach(p => {
                        if (!combined.find(c => c.id === p.id)) {
                            combined.push(p);
                        }
                    });
                    
                    return combined.sort((a, b) => {
                        if (a.aprobacion_automatica && !b.aprobacion_automatica) return -1;
                        if (!a.aprobacion_automatica && b.aprobacion_automatica) return 1;
                        return (a.razon_social || '').localeCompare(b.razon_social || '');
                    });
                });
            }
        } catch (error) {
            console.error('Error fetching providers:', error);
        } finally {
            setLoadingProviders(false);
        }
    };

    // Efecto para búsqueda con debounce
    useEffect(() => {
        if (!isProvidersSidebarOpen) return;

        const timer = setTimeout(() => {
            if (providersSearch.length >= 2) {
                fetchProviders(providersSearch, showOnlyActive);
            } else if (providersSearch.length === 0) {
                fetchProviders("", showOnlyActive);
            }
        }, 500);

        return () => clearTimeout(timer);
    }, [providersSearch, showOnlyActive, isProvidersSidebarOpen]);

    const fetchCatalogos = async () => {
        if (centrosCostosList.length > 0) return; // Ya están cargados
        try {
            const res = await fetch('/api/externo/catalogos');
            const data = await res.json();
            if (!data.error) {
                setCentrosCostosList(data.centrosCostos || []);
                setCuentasList(data.cuentas || []);
            }
        } catch (err) {
            console.error('Error fetching catalogos:', err);
        }
    };

    useEffect(() => {
        if (isProvidersSidebarOpen) {
            fetchCatalogos();
        }
    }, [isProvidersSidebarOpen]);

    const toggleProviderAutoApproval = async (id: string, currentValue: boolean) => {
        const newValue = !currentValue;
        setProviders(prev => prev.map(p => p.id === id ? { ...p, aprobacion_automatica: newValue } : p));
        try {
            const { error } = await supabase
                .from('proveedores')
                .update({ aprobacion_automatica: newValue })
                .eq('id', id);
            if (error) throw error;
        } catch (error) {
            console.error('Error updating provider:', error);
            setProviders(prev => prev.map(p => p.id === id ? { ...p, aprobacion_automatica: currentValue } : p));
            alert('Error al actualizar el proveedor.');
        }
    };

    const fetchAutoAccountingProviders = async (search = "", onlyActive = false) => {
        setLoadingAutoAccounting(true);
        try {
            let query = supabase
                .from('proveedores')
                .select('id, razon_social, numero_identificacion, contabilizacion_automatica')
                .order('contabilizacion_automatica', { ascending: false })
                .order('razon_social', { ascending: true });

            if (search.trim()) {
                query = query.or(`razon_social.ilike.%${search.trim()}%,numero_identificacion.ilike.%${search.trim()}%`);
            }
            if (onlyActive) {
                query = query.eq('contabilizacion_automatica', true);
            }

            const { data, error } = await query.limit(500);
            if (error) {
                if (error.code === '42703' || String(error.message || '').includes('contabilizacion_automatica')) {
                    setAutoAccountingMissingCol(true);
                    setAutoAccountingProviders([]);
                    return;
                }
                throw error;
            }
            setAutoAccountingMissingCol(false);
            setAutoAccountingProviders(data || []);
        } catch (err) {
            console.error('Error fetching auto-accounting providers:', err);
        } finally {
            setLoadingAutoAccounting(false);
        }
    };

    useEffect(() => {
        if (!isAutoAccountingSidebarOpen) return;
        const timer = setTimeout(() => {
            if (autoAccountingSearch.length >= 2 || autoAccountingSearch.length === 0) {
                fetchAutoAccountingProviders(autoAccountingSearch, showOnlyAutoAccountingActive);
            }
        }, 400);
        return () => clearTimeout(timer);
    }, [autoAccountingSearch, showOnlyAutoAccountingActive, isAutoAccountingSidebarOpen]);

    const toggleProviderAutoAccounting = async (id: string, currentValue: boolean) => {
        const newValue = !currentValue;
        setAutoAccountingProviders(prev =>
            prev.map(p => p.id === id ? { ...p, contabilizacion_automatica: newValue } : p)
        );
        try {
            const { error } = await supabase
                .from('proveedores')
                .update({ contabilizacion_automatica: newValue })
                .eq('id', id);
            if (error) throw error;
        } catch (err: any) {
            console.error('Error updating contabilizacion_automatica:', err);
            setAutoAccountingProviders(prev =>
                prev.map(p => p.id === id ? { ...p, contabilizacion_automatica: currentValue } : p)
            );
            alert(err?.message || 'Error al actualizar el proveedor.');
        }
    };

    const updateProviderField = async (id: string, field: string, value: any) => {
        setProviders(prev => prev.map(p => p.id === id ? { ...p, [field]: value } : p));
        try {
            const { error } = await supabase
                .from('proveedores')
                .update({ [field]: value })
                .eq('id', id);
            if (error) throw error;
        } catch (error) {
            console.error(`Error updating provider ${field}:`, error);
            alert('Error al guardar el cambio.');
        }
    };

    const checkOverlap = (rules: any[], newValue: number, newDev: number) => {
        const newMin = newValue - (newValue * newDev / 100);
        const newMax = newValue + (newValue * newDev / 100);
        
        for (const rule of rules) {
            const rMin = rule.valor - (rule.valor * rule.porcentaje_desviacion / 100);
            const rMax = rule.valor + (rule.valor * rule.porcentaje_desviacion / 100);
            
            // Check for overlap: max(min1, min2) <= min(max1, max2)
            if (Math.max(newMin, rMin) <= Math.min(newMax, rMax)) {
                return true;
            }
        }
        return false;
    };

    const addProviderRule = async (providerId: string, rule: any) => {
        const provider = providers.find(p => p.id === providerId);
        if (!provider) return false;
        
        const rules = provider.proveedor_aprobacion_reglas || [];
        if (checkOverlap(rules, rule.valor, rule.porcentaje_desviacion)) {
            alert('El valor y desviación ingresados se solapan con un valor existente para este proveedor.');
            return false;
        }

        try {
            const { data, error } = await supabase
                .from('proveedor_aprobacion_reglas')
                .insert({
                    proveedor_id: providerId,
                    valor: rule.valor,
                    porcentaje_desviacion: rule.porcentaje_desviacion,
                    centro_costos: rule.centro_costos,
                    cuenta: rule.cuenta
                })
                .select();

            if (error) throw error;

            setProviders(prev => prev.map(p => 
                p.id === providerId 
                ? { ...p, proveedor_aprobacion_reglas: [...(p.proveedor_aprobacion_reglas || []), data[0]] } 
                : p
            ));
            return true;
        } catch (error) {
            console.error('Error adding rule:', error);
            alert('Error al guardar el valor.');
            return false;
        }
    };

    const deleteProviderRule = async (providerId: string, ruleId: string) => {
        try {
            const { error } = await supabase
                .from('proveedor_aprobacion_reglas')
                .delete()
                .eq('id', ruleId);
                
            if (error) throw error;

            setProviders(prev => prev.map(p => 
                p.id === providerId 
                ? { ...p, proveedor_aprobacion_reglas: (p.proveedor_aprobacion_reglas || []).filter((r: any) => r.id !== ruleId) } 
                : p
            ));
        } catch (error) {
            console.error('Error deleting rule:', error);
            alert('Error al eliminar el valor.');
        }
    };

    const handleCopyLink = (inv: SharePointInvoice) => {
        const url = `${window.location.origin}/externo/factura/${inv.id}`;
        navigator.clipboard.writeText(url).then(() => {
            alert("Enlace copiado al portapapeles");
        }).catch(err => {
            console.error("Error al copiar:", err);
            alert("No se pudo copiar el enlace");
        });
    };

    const handleAction = async (action: string, field: string = 'Aprobacion_Doliente', procesadoPor?: string) => {
        if (!selectedInvoice) return;
        if (field === 'Gestion_Contabilidad' && action === 'Procesado' && !procesadoPor) {
            alert("Debes seleccionar quién procesa antes de cambiar el estado a Procesado.");
            return;
        }

        setActionLoading(action);
        try {
            const body: any = {
                itemId: selectedInvoice.id,
                status: action,
                field
            };
            if (procesadoPor) {
                body.procesadoPor = procesadoPor;
            }

            const res = await fetch("/api/sharepoint/update-status", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
            });

            if (res.ok) {
                const responseData = await res.json();
                const nowIso = new Date().toISOString();
                
                const updateInvoiceState = (inv: any) => {
                    if (String(inv.id) !== String(selectedInvoice.id)) return inv;
                    const updated = { ...inv };
                    if (field === 'Gestion_Contabilidad') {
                        updated.Gestion_Contabilidad = action;
                        if (action === 'Procesado') {
                            updated.FechaProcesado = nowIso;
                            if (procesadoPor) {
                                updated.ProcesadoPor = procesadoPor;
                                updated.DigitadoPor = procesadoPor;
                            }
                        }
                    } else {
                        updated.Aprobacion_Doliente = action;
                        updated.FechaAprobacion = nowIso;
                        if (action === 'Aprobado' && !inv.FechaProcesado && inv.Gestion_Contabilidad !== 'Procesado') {
                            updated.Gestion_Contabilidad = 'Por Procesar';
                        }
                    }
                    return updated;
                };

                setPendingInvoices(prev => prev.map(updateInvoiceState));
                setProcessedInvoices(prev => prev.map(updateInvoiceState));
                setSelectedInvoice(prev => prev ? updateInvoiceState(prev) : null);

                // Mostrar resultado con info de SAP si aplica
                if (action === 'Aprobado' && responseData.sapDraft) {
                    alert(`✅ Factura aprobada y cargada a SAP automáticamente\nDocEntry: ${responseData.sapDraft.draftId || 'OK'}`);
                } else {
                    alert(`Factura ${action.toLowerCase()} correctamente`);
                }

                // Al pasar de Por Procesar a Procesado, refrescamos contra el
                // servidor (no solo el parche optimista local) para que las
                // pestañas Por Procesar / Histórico queden consistentes con
                // la base de datos de inmediato.
                if (field === 'Gestion_Contabilidad' && action === 'Procesado') {
                    fetchInvoices(true);
                    if (processedInvoices.length > 0) {
                        fetchHistory(true);
                    }
                }
            } else {
                const data = await res.json();
                alert(`Error: ${data.error}`);
            }
        } catch (error) {
            console.error("Error updating status:", error);
            alert("Error de conexión");
        } finally {
            setActionLoading(null);
        }
    };

    const startEditingDetails = () => {
        if (!selectedInvoice || role !== 'admin') return;
        if (centrosCostosList.length === 0) {
            fetchCatalogos();
        }
        const anticipoFormatted = formatAnticipo(selectedInvoice.tiene_anticipo);
        let anticipoVal = "Sin anticipo";
        if (anticipoFormatted === "Con anticipo") anticipoVal = "Con anticipo";
        else if (anticipoFormatted === "Compra con Tarjeta") anticipoVal = "Compra con tarjeta";

        setEditForm({
            Nro_Factura: selectedInvoice.Nro_Factura || "",
            Proveedor: selectedInvoice.Proveedor || "",
            Nit: selectedInvoice.Nit || "",
            Consecutivo: selectedInvoice.Consecutivo || "",
            Valor_total: selectedInvoice.Monto !== undefined && selectedInvoice.Monto !== null ? String(selectedInvoice.Monto) : "",
            tiene_anticipo: anticipoVal,
            Observaciones: selectedInvoice.Observaciones || "",
            Aprobacion_Doliente: selectedInvoice.Aprobacion_Doliente || "Por Aprobar",
        });

        let parsedCC: { centroCosto: string; cuenta: string; valor: string }[] = [];
        const rawSource = selectedInvoice.centro_costos || selectedInvoice.tablaCostos;
        if (rawSource) {
            try {
                const parsed = typeof rawSource === 'string' ? JSON.parse(rawSource) : rawSource;
                if (Array.isArray(parsed)) {
                    parsedCC = parsed.map((p: any) => ({
                        centroCosto: String(p.centroCosto || p.centroCostos || p.centro_costos || p.CentroCosto || p.Centro_Costos || "").trim(),
                        cuenta: String(p.cuenta || p.Cuenta || "").trim(),
                        valor: p.valor !== undefined && p.valor !== null ? String(p.valor) : (p.Valor !== undefined && p.Valor !== null ? String(p.Valor) : ""),
                    }));
                }
            } catch {
                // fallback
            }
        }
        if (parsedCC.length === 0) {
            parsedCC = [{ centroCosto: "", cuenta: "", valor: selectedInvoice.Monto !== undefined && selectedInvoice.Monto !== null ? String(selectedInvoice.Monto) : "" }];
        }
        setEditDistribuciones(parsedCC);
        setIsEditingDetails(true);
    };

    const getCCOptionsForEdit = (currentValue: string) => {
        const seen = new Set<string>();
        const opts: { value: string; label: string }[] = [];
        for (const c of centrosCostosList) {
            const label = `${c.codigo ? c.codigo + ' - ' : ''}${c.Título}`;
            if (!seen.has(label)) {
                seen.add(label);
                opts.push({ value: label, label });
            }
        }
        if (currentValue && !seen.has(currentValue)) {
            opts.unshift({ value: currentValue, label: currentValue });
        }
        return opts;
    };

    const getCuentaOptionsForEdit = (ccLabel: string, currentValue: string) => {
        const opts: { value: string; label: string }[] = [];
        const seen = new Set<string>();
        if (ccLabel) {
            const isNoAplica = ccLabel.toLowerCase().includes("no aplica");
            let filtered = cuentasList;
            if (isNoAplica) {
                filtered = cuentasList.filter((c: any) =>
                    c.Título?.startsWith("0") ||
                    c.Título?.startsWith("22") ||
                    c.Título?.startsWith("1465") ||
                    c.Título?.startsWith("740105") ||
                    c.Título?.startsWith("530515") ||
                    c.Título?.startsWith("1105")
                );
            } else {
                const selectedCC = centrosCostosList.find(
                    (c: any) => `${c.codigo ? c.codigo + ' - ' : ''}${c.Título}` === ccLabel
                );
                const prefix = selectedCC?.cuentas_asociadas?.toString();
                const isGV = ccLabel.toUpperCase().startsWith("GV");
                if (prefix) {
                    filtered = cuentasList.filter((c: any) =>
                        c.Título?.startsWith(prefix) || (isGV && c.Título?.startsWith("26059510"))
                    );
                }
            }
            for (const c of filtered) {
                if (c.Título && !seen.has(c.Título)) {
                    seen.add(c.Título);
                    opts.push({ value: c.Título, label: c.Título });
                }
            }
        }
        if (currentValue && !seen.has(currentValue)) {
            opts.unshift({ value: currentValue, label: currentValue });
        }
        return opts;
    };

    const handleSaveDetails = async () => {
        if (!selectedInvoice || role !== 'admin') return;
        setIsSavingDetails(true);
        try {
            const cleanedDist = editDistribuciones.filter(
                (r) => r.centroCosto.trim() !== "" || r.cuenta.trim() !== "" || r.valor.trim() !== ""
            );
            const res = await fetch(`/api/facturas/${selectedInvoice.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...editForm,
                    centro_costos: cleanedDist,
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                alert(`❌ ${data.error || "Error al guardar los cambios"}`);
                return;
            }
            const saved = data.item || {};
            const applySaved = (inv: SharePointInvoice): SharePointInvoice => {
                if (String(inv.id) !== String(selectedInvoice.id)) return inv;
                return {
                    ...inv,
                    Nro_Factura: saved.Nro_Factura ?? editForm.Nro_Factura,
                    Proveedor: saved.Proveedor ?? editForm.Proveedor,
                    Nit: saved.Nit ?? editForm.Nit,
                    Consecutivo: saved.Consecutivo ?? editForm.Consecutivo,
                    Monto: saved.Valor_total !== undefined ? saved.Valor_total : editForm.Valor_total,
                    tiene_anticipo: saved.tiene_anticipo ?? editForm.tiene_anticipo,
                    Observaciones: saved.Observaciones ?? editForm.Observaciones,
                    Aprobacion_Doliente: saved.Aprobacion_Doliente ?? editForm.Aprobacion_Doliente,
                    FechaAprobacion: saved.FechaAprobacion ?? inv.FechaAprobacion,
                    centro_costos: saved.centro_costos !== undefined ? saved.centro_costos : inv.centro_costos,
                    tablaCostos: saved.tablaCostos !== undefined ? saved.tablaCostos : inv.tablaCostos,
                };
            };
            setPendingInvoices(prev => prev.map(applySaved));
            setProcessedInvoices(prev => prev.map(applySaved));
            setSelectedInvoice(prev => prev ? applySaved(prev) : null);
            setIsEditingDetails(false);
            alert("✅ Cambios guardados correctamente");
        } catch (err) {
            console.error("Error saving invoice details:", err);
            alert("❌ Error de conexión al guardar cambios");
        } finally {
            setIsSavingDetails(false);
        }
    };

    const handleManualSapSync = async (inv: SharePointInvoice) => {
        if (!confirm(`¿Enviar la factura ${inv.Nro_Factura} a SAP? (Se contabilizará automáticamente si cumple las reglas, o se creará preliminar).`)) return;
        
        setSyncingId(inv.id);
        try {
            const res = await fetch("/api/sap/manual-draft", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ 
                    invoiceId: inv.id,
                    source: "Registro_de_Facturas",
                    centro_costos: inv.centro_costos,
                    tablaCostos: inv.tablaCostos
                })
            });

            // Leer como texto: si el servidor corta por timeout devuelve HTML, no JSON
            const raw = await res.text();
            let data: any = null;
            try {
                data = JSON.parse(raw);
            } catch {
                console.error(`Respuesta no JSON de manual-draft (HTTP ${res.status}):`, raw.slice(0, 300));
                alert(`❌ SAP no respondió a tiempo o el servidor falló (HTTP ${res.status}). Intenta de nuevo en un momento.`);
                return;
            }

            if (data.success) {
                if (data.sap?.autoPosted) {
                    const msg = data.sap.alreadyExists
                        ? `✅ La factura ya estaba contabilizada en SAP\nDocNum: ${data.sap.docNum || data.sap.invoiceId}`
                        : `✅ Factura contabilizada automáticamente en SAP\nDocNum: ${data.sap.docNum || data.sap.invoiceId}${data.sap.transNum ? `\nAsiento: ${data.sap.transNum}` : ''}`;
                    alert(msg);
                    fetchInvoices(true);
                } else {
                    const reasonLine = data.sap?.fallbackReason ? `\nMotivo preliminar: ${data.sap.fallbackReason}` : '';
                    alert(`✅ Preliminar SAP creado exitosamente\nDocEntry: ${data.sap?.draftId}${reasonLine}`);
                }
            } else {
                alert(`❌ Error al sincronizar con SAP: ${data.error}`);
            }
        } catch (error) {
            console.error("Error manual SAP sync:", error);
            alert("❌ Error de conexión al sincronizar con SAP. Revisa la consola.");
        } finally {
            setSyncingId(null);
        }
    };

    const formatCostCenter = (costCenterStr: any, tableCostStr: any) => {
        if (!costCenterStr && !tableCostStr) return "Sin asignar";
        
        if (costCenterStr) {
            try {
                const parsed = typeof costCenterStr === 'string' ? JSON.parse(costCenterStr) : costCenterStr;
                if (Array.isArray(parsed) && parsed.length > 0) {
                    return (
                        <div className="flex flex-col gap-1.5 py-1">
                            {parsed.map((p, i) => {
                                const ccName = p.centroCostos || p.centroCosto || p.centro_costos || p.CentroCosto || p.Centro_Costos || '';
                                const cuentaName = p.cuenta || p.Cuenta || '';
                                return (
                                    <div key={i} className="whitespace-normal break-words leading-tight bg-gray-50/50 rounded p-1">
                                        <span className="text-[#254153] font-extrabold">{ccName.split(' - ')[0] || ccName}</span>
                                        {cuentaName && (
                                            <>
                                                <span className="text-gray-300 mx-1.5">|</span>
                                                <span className="text-gray-600">{cuentaName}</span>
                                            </>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    );
                }
            } catch (e) {
                return <div className="whitespace-normal break-words leading-tight">{String(costCenterStr)}</div>;
            }
        }
        
        if (tableCostStr) {
            if (typeof tableCostStr === 'object' && tableCostStr.Url) {
                return "Ver tabla adjunta";
            }
            return <div className="whitespace-normal break-words leading-tight">{String(tableCostStr)}</div>;
        }
        
        return "Sin asignar";
    };

    const renderCostCenterForModal = (costCenterStr: any, tableCostStr: any) => {
        if (!costCenterStr && !tableCostStr) return <span className="text-gray-400 italic">Sin asignar</span>;
        
        let costCenterContent = null;
        if (costCenterStr) {
            try {
                const parsed = typeof costCenterStr === 'string' ? JSON.parse(costCenterStr) : costCenterStr;
                if (Array.isArray(parsed) && parsed.length > 0) {
                    costCenterContent = (
                        <div className="flex flex-col gap-2">
                            {parsed.map((p: any, i: number) => {
                                const ccName = p.centroCostos || p.centroCosto || p.centro_costos || p.CentroCosto || p.Centro_Costos || 'N/A';
                                const cuentaName = p.cuenta || p.Cuenta || 'N/A';
                                const valorName = p.valor ?? p.Valor;
                                return (
                                    <div key={i} className="flex flex-col bg-gray-50 p-3 rounded-lg border border-gray-100">
                                        <div className="text-[10px] text-gray-500 font-bold uppercase mb-0.5">Centro de Costo</div>
                                        <div className="text-sm font-black text-[#254153] mb-2 cursor-text select-text">{ccName}</div>
                                        <div className="text-[10px] text-gray-500 font-bold uppercase mb-0.5">Cuenta</div>
                                        <div className="text-sm font-black text-[#254153] mb-2 cursor-text select-text">{cuentaName}</div>
                                        {valorName !== undefined && valorName !== "" && (
                                            <>
                                                <div className="text-[10px] text-gray-500 font-bold uppercase mb-0.5">Valor Asignado</div>
                                                <div className="text-sm font-black text-[#254153] cursor-text select-text">
                                                    {!isNaN(Number(valorName)) ? new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0 }).format(Number(valorName)) : valorName}
                                                </div>
                                            </>
                                        )}
                                        {Array.isArray(p.entradasMercancia) && p.entradasMercancia.length > 0 && (
                                            <div className="mt-2 pt-2 border-t border-gray-200">
                                                <div className="text-[10px] text-gray-500 font-bold uppercase mb-1">Entrada(s) de Mercancías (IR)</div>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {p.entradasMercancia.map((ent: any, idxEnt: number) => (
                                                        <span key={idxEnt} className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-black bg-blue-100 text-[#254153] border border-blue-200">
                                                            IR {ent.docNum || ent.DocNum || ent}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    );
                }
            } catch (e) {
                costCenterContent = <div className="text-sm font-bold text-[#254153] whitespace-pre-wrap cursor-text select-text">{String(costCenterStr)}</div>;
            }
        }
        
        let tableCostContent = null;
        if (tableCostStr) {
            let parsedTable = tableCostStr;
            if (typeof tableCostStr === 'string') {
                try {
                    parsedTable = JSON.parse(tableCostStr);
                } catch(e) {}
            }
            if (typeof parsedTable === 'object' && parsedTable && parsedTable.Url) {
                tableCostContent = <a href={parsedTable.Url} target="_blank" rel="noopener noreferrer" className="inline-flex mt-3 bg-blue-50 text-blue-600 px-4 py-2 rounded-xl hover:bg-blue-100 transition-colors text-sm font-bold items-center gap-2"><FileText className="h-4 w-4" /> Ver tabla adjunta</a>;
            } else if (!(costCenterContent && Array.isArray(parsedTable))) {
                tableCostContent = <div className="text-sm font-bold text-[#254153] whitespace-pre-wrap cursor-text select-text mt-2">{String(tableCostStr)}</div>;
            }
        }
        
        return (
            <div className="flex flex-col">
                {costCenterContent}
                {tableCostContent}
            </div>
        );

        return <span className="text-gray-400 italic">Sin asignar</span>;
    };

    const formatAnticipo = (val: any) => {
        if (val === true || val === 'true') return "Con anticipo";
        if (val === false || val === 'false') return "Sin anticipo";
        if (typeof val === 'string') {
            const lower = val.toLowerCase();
            if (lower.includes('compra')) return "Compra con Tarjeta";
            if (lower.includes('con anticipo')) return "Con anticipo";
            if (lower.includes('sin anticipo')) return "Sin anticipo";
            return val.charAt(0).toUpperCase() + val.slice(1).toLowerCase();
        }
        return "N/A";
    };

    const renderAnticipoBadge = (val: any) => {
        const str = formatAnticipo(val);
        if (str === "N/A" || str === "Sin anticipo") {
            return <span className="text-xs font-bold text-gray-500">{str}</span>;
        }
        
        let bgColor = "bg-amber-100 text-amber-700 border-amber-200";
        if (str === "Compra con Tarjeta") {
            bgColor = "bg-purple-100 text-purple-700 border-purple-200";
        }
        
        return (
            <span className={`inline-flex items-center px-2.5 py-1 rounded-md text-[10px] font-black uppercase tracking-wider border ${bgColor}`}>
                {str}
            </span>
        );
    };

    const formatCurrency = (value: any) => {
        if (value === undefined || value === null || value === "") return "$ 0,00";

        let numericValue: number;
        if (typeof value === "number") {
            numericValue = value;
        } else {
            const cleaned = value.toString().replace(/[^\d.,-]/g, "").replace(",", ".");
            numericValue = parseFloat(cleaned);
        }

        if (isNaN(numericValue)) return value.toString();

        return new Intl.NumberFormat("es-CO", {
            style: "currency",
            currency: "COP",
            minimumFractionDigits: 2
        }).format(numericValue);
    };

    const getStatusStyles = (status: string | undefined) => {
        if (!status) return "bg-gray-100 text-gray-600 border-gray-200";
        const s = status.toLowerCase();
        if (s.includes("aprobado") || s.includes("procesado")) return "bg-emerald-50 text-emerald-700 border-emerald-100";
        if (s.includes("rechazado")) return "bg-rose-50 text-rose-700 border-rose-100";
        return "bg-amber-50 text-amber-700 border-amber-100";
    };

    const isPending = (inv: SharePointInvoice) => {
        const state = (inv.Aprobacion_Doliente || "Pendiente").toLowerCase();
        return state.includes("pendiente") || state.includes("por aprobar");
    };

    const isToProcess = (inv: SharePointInvoice) => {
        const state = (inv.Aprobacion_Doliente || "").toLowerCase();
        const contabilidad = (inv.Gestion_Contabilidad || "").toLowerCase();
        return state.includes("aprobado") && !contabilidad.includes("procesado") && !inv.FechaProcesado && !state.includes("rechazado");
    };

    const isProcessed = (inv: SharePointInvoice) => {
        const state = (inv.Aprobacion_Doliente || "").toLowerCase();
        const contabilidad = (inv.Gestion_Contabilidad || "").toLowerCase();
        return contabilidad.includes("procesado") || !!inv.FechaProcesado || state.includes("rechazado");
    };

    const filteredInvoices = useMemo(() => {
        const lowerSearch = searchTerm ? searchTerm.toLowerCase() : '';
        const lowerColInvoice = columnFilters.invoice ? columnFilters.invoice.toLowerCase() : '';
        const lowerColProvider = columnFilters.provider ? columnFilters.provider.toLowerCase() : '';
        const lowerColResponsible = columnFilters.responsible ? columnFilters.responsible.toLowerCase() : '';
        const lowerColStatus = columnFilters.status ? columnFilters.status.toLowerCase() : '';
        const lowerColContabilidad = columnFilters.contabilidad ? columnFilters.contabilidad.toLowerCase() : '';
        const lowerColNit = columnFilters.nit ? columnFilters.nit.toLowerCase() : '';
        const lowerColConsecutivo = columnFilters.consecutivo ? columnFilters.consecutivo.toLowerCase() : '';
        const lowerColObservaciones = columnFilters.observaciones ? columnFilters.observaciones.toLowerCase() : '';

        return invoices.filter(inv => {
            const matchesSearch = !lowerSearch ||
                inv.Nro_Factura?.toLowerCase().includes(lowerSearch) ||
                inv.Proveedor?.toLowerCase().includes(lowerSearch) ||
                inv.Nit?.toLowerCase().includes(lowerSearch) ||
                inv.Consecutivo?.toLowerCase().includes(lowerSearch) ||
                inv.Observaciones?.toLowerCase().includes(lowerSearch);

            if (!matchesSearch) return false;

            const matchesTab = activeTab === 'pending' ? isPending(inv) : activeTab === 'to_process' ? isToProcess(inv) : isProcessed(inv);
            if (!matchesTab) return false;

            if (selectedResponsable !== "all" && inv.Responsable_de_Autorizar !== selectedResponsable) return false;

            // Filtros por columna (Excel-style) — short-circuit rápido
            if (lowerColInvoice && !inv.Nro_Factura?.toLowerCase().includes(lowerColInvoice)) return false;
            if (lowerColProvider && !inv.Proveedor?.toLowerCase().includes(lowerColProvider)) return false;
            if (columnFilters.amount && !String(inv.Monto).includes(columnFilters.amount)) return false;
            if (lowerColResponsible && !inv.Responsable_de_Autorizar?.toLowerCase().includes(lowerColResponsible)) return false;
            if (lowerColStatus && !(inv.Aprobacion_Doliente || "Pendiente").toLowerCase().includes(lowerColStatus)) return false;
            if (lowerColContabilidad && !(inv.Gestion_Contabilidad || "Pendiente").toLowerCase().includes(lowerColContabilidad)) return false;
            if (lowerColNit && !(inv.Nit || "").toLowerCase().includes(lowerColNit)) return false;
            if (lowerColConsecutivo && !(inv.Consecutivo || "").toLowerCase().includes(lowerColConsecutivo)) return false;
            if (lowerColObservaciones && !(inv.Observaciones || "").toLowerCase().includes(lowerColObservaciones)) return false;

            return true;
        });
    }, [invoices, searchTerm, activeTab, selectedResponsable, columnFilters]);

    const sortedInvoices = useMemo(() => {
        if (!sortOrder) return filteredInvoices;
        return [...filteredInvoices].sort((a, b) => {
            const dateA = a.FechaAprobacion ? new Date(a.FechaAprobacion).getTime() : 0;
            const dateB = b.FechaAprobacion ? new Date(b.FechaAprobacion).getTime() : 0;
            return sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
        });
    }, [filteredInvoices, sortOrder]);

    const colDefs = useMemo(() => [
        {
            headerName: 'Acciones',
            field: 'id',
            width: 160,
            pinned: 'left' as const,
            filter: false,
            sortable: false,
            cellRenderer: (params: any) => {
                const inv = params.data;
                if (!inv) return null;
                return (
                    <div className="flex items-center justify-start gap-2 h-full">
                        <Button variant="outline" onClick={() => handleCopyLink(inv)} className="h-8 w-8 p-0 text-gray-400 border-gray-100 hover:bg-gray-50 bg-white rounded-lg transition-all shadow-sm flex items-center justify-center" title="Copiar Link Público">
                            <Copy className="h-3.5 w-3.5" />
                        </Button>
                        {role !== 'viewer' && (
                        <Button variant="outline" onClick={() => handleManualSapSync(inv)} disabled={syncingId === inv.id} className="h-8 w-8 p-0 text-gray-400 border-gray-100 hover:bg-emerald-50 hover:text-emerald-600 bg-white rounded-lg transition-all shadow-sm flex items-center justify-center disabled:opacity-50" title="Sincronizar con SAP Manualmente">
                            {syncingId === inv.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />}
                        </Button>
                        )}
                        <Button variant="outline" onClick={() => { setSelectedInvoice(inv); setIsModalOpen(true); }} className="h-8 w-8 p-0 text-gray-400 border-gray-100 hover:bg-gray-50 bg-white rounded-lg transition-all shadow-sm flex items-center justify-center" title="Ver Detalle">
                            <Search className="h-3.5 w-3.5" />
                        </Button>
                    </div>
                );
            }
        },
        { headerName: 'NIT', field: 'Nit', width: 130, cellRenderer: (p: any) => <div className="text-xs font-bold text-gray-600 h-full flex items-center">{p.value || "N/A"}</div> },
        { headerName: 'Proveedor', field: 'Proveedor', width: 250, cellRenderer: (p: any) => <div className="text-sm font-bold text-gray-800 h-full flex items-center">{p.value || "N/A"}</div> },
        { headerName: 'Factura', field: 'Nro_Factura', width: 160, cellRenderer: (p: any) => <div className="flex flex-col justify-center h-full"><div className="font-bold text-[#254153] leading-none">{p.value || "S/N"}</div><div className="text-[10px] text-gray-400 mt-1 font-medium tracking-tight">REF: {p.data?.id}</div></div> },
        { headerName: 'Valor total', field: 'Monto', width: 140, cellRenderer: (p: any) => <div className="text-sm font-extrabold text-[#254153] h-full flex items-center">{formatCurrency(p.value)}</div> },
        { headerName: 'Responsable', field: 'Responsable_de_Autorizar', width: 200, cellRenderer: (p: any) => <div className="flex flex-col justify-center h-full"><div className="text-xs font-semibold text-gray-600">{p.value || "Sin asignar"}</div><div className="text-[10px] text-gray-400 font-medium">{p.data?.Created ? new Date(p.data.Created).toLocaleDateString() : ""}</div></div> },
        { headerName: 'Estado', field: 'Aprobacion_Doliente', width: 140, cellRenderer: (p: any) => <div className="h-full flex items-center"><span className={`inline-flex items-center px-3 py-1 rounded-full text-[10px] font-bold border ${getStatusStyles(p.value)}`}>{p.value || "Pendiente"}</span></div> },
        { headerName: 'G. Contabilidad', field: 'Gestion_Contabilidad', width: 160, cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-600 uppercase tracking-tight h-full flex items-center">{p.value || "Por Procesar"}</div> },
        { headerName: 'Observaciones', field: 'Observaciones', width: 300, cellRenderer: (p: any) => <div className="w-full text-xs font-medium text-gray-500 h-full flex items-center truncate" title={p.value}>{p.value || "Sin observaciones"}</div> },
        { headerName: 'Consecutivo', field: 'Consecutivo', width: 130, cellRenderer: (p: any) => <div className="text-xs font-bold text-gray-600 h-full flex items-center">{p.value || ""}</div> },
        {
            headerName: 'Fecha Aprobación',
            field: 'FechaAprobacion',
            width: 170,
            cellDataType: false,
            filter: 'agTextColumnFilter',
            filterParams: {
                filterOptions: ['equals', 'contains'],
                defaultOption: 'equals',
                maxNumConditions: 1,
                textMatcher: ({ value, filterText }: any) => {
                    if (!filterText) return true;
                    const keys = filterText.split(',').filter(Boolean);
                    if (keys.length === 0) return true;
                    return keys.includes(value);
                },
            },
            filterValueGetter: (params: any) => {
                const parsed = parseLocalDateKey(params.data?.FechaAprobacion);
                return parsed ? parsed.key : '';
            },
            floatingFilter: true,
            floatingFilterComponent: DateDropdownFloatingFilter,
            floatingFilterComponentParams: { invoices: sortedInvoices, suppressFilterButton: true },
            suppressHeaderMenuButton: true,
            comparator: (a: any, b: any) => {
                const tA = a ? new Date(a).getTime() : 0;
                const tB = b ? new Date(b).getTime() : 0;
                return tA - tB;
            },
            cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-500 uppercase tracking-tight h-full flex items-center">{p.value ? new Date(p.value).toLocaleString() : "Sin fecha"}</div>
        },
        { headerName: 'C. Costos / Cuenta', field: 'centro_costos', width: 250, cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-500 w-full h-full flex items-center">{formatCostCenter(p.value, p.data?.tablaCostos)}</div> },
        {
            headerName: 'Fecha Creación',
            field: 'Creado',
            width: 170,
            cellDataType: false,
            filter: 'agTextColumnFilter',
            filterParams: {
                filterOptions: ['equals', 'contains'],
                defaultOption: 'equals',
                maxNumConditions: 1,
                textMatcher: ({ value, filterText }: any) => {
                    if (!filterText) return true;
                    const keys = filterText.split(',').filter(Boolean);
                    if (keys.length === 0) return true;
                    return keys.includes(value);
                },
            },
            filterValueGetter: (params: any) => {
                const parsed = parseLocalDateKey(params.data?.Creado || params.data?.Created);
                return parsed ? parsed.key : '';
            },
            floatingFilter: true,
            floatingFilterComponent: DateDropdownFloatingFilter,
            floatingFilterComponentParams: { invoices: sortedInvoices, suppressFilterButton: true },
            suppressHeaderMenuButton: true,
            comparator: (a: any, b: any, nodeA: any, nodeB: any) => {
                const valA = a || nodeA.data?.Created;
                const valB = b || nodeB.data?.Created;
                const tA = valA ? new Date(valA).getTime() : 0;
                const tB = valB ? new Date(valB).getTime() : 0;
                return tA - tB;
            },
            cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-500 uppercase tracking-tight h-full flex items-center">{(p.value || p.data?.Created) ? new Date(p.value || p.data?.Created).toLocaleString() : "Sin fecha"}</div>
        },
        { headerName: 'Datos adjuntos', field: 'adjuntos_url', width: 220, filter: false, sortable: false, cellRenderer: (p: any) => {
            const hasMain = (p.data?.documentInfo || p.data?.Attachments);
            const manuals = normalizeManualAttachments(p.value || p.data?.adjuntos_url);
            
            if (!hasMain && manuals.length === 0) {
                return <div className="h-full flex items-center"><span className="text-[10px] text-gray-300 font-medium italic">Sin adjuntos</span></div>;
            }
            
            return (
                <div className="h-full flex items-center gap-1.5 overflow-hidden">
                    {hasMain && (
                        <a href={`/api/externo/factura/${p.data?.id}/download?file=${encodeURIComponent(p.data?.documentInfo?.fileName || 'Factura.pdf')}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 transition-all border border-blue-100/50" title="Ver Documento Principal">
                            <FileText className="h-3.5 w-3.5 shrink-0" />
                            <span className="text-[9px] font-black uppercase tracking-tight">Principal</span>
                        </a>
                    )}
                    {manuals.length > 0 && manuals.map((m: any, i: number) => (
                        <a key={i} href={m.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2 py-1 rounded bg-gray-50 text-gray-600 hover:bg-gray-100 transition-all border border-gray-100" title={m.name}>
                            <Paperclip className="h-3.5 w-3.5 shrink-0" />
                            <span className="text-[9px] font-black uppercase tracking-tight max-w-[40px] truncate">{m.name?.split('.')[0] || `Adj ${i+1}`}</span>
                        </a>
                    ))}
                </div>
            );
        } },
        { headerName: 'Anticipo / Tarjeta', field: 'tiene_anticipo', width: 150, cellRenderer: (p: any) => <div className="h-full flex items-center">{renderAnticipoBadge(p.value)}</div> },
        {
            headerName: 'Fecha de Procesado',
            field: 'FechaProcesado',
            width: 180,
            cellDataType: false,
            filter: 'agTextColumnFilter',
            filterParams: {
                filterOptions: ['equals', 'contains'],
                defaultOption: 'equals',
                maxNumConditions: 1,
                textMatcher: ({ value, filterText }: any) => {
                    if (!filterText) return true;
                    const keys = filterText.split(',').filter(Boolean);
                    if (keys.length === 0) return true;
                    return keys.includes(value);
                },
            },
            filterValueGetter: (params: any) => {
                const parsed = parseLocalDateKey(params.data?.FechaProcesado);
                return parsed ? parsed.key : '';
            },
            floatingFilter: true,
            floatingFilterComponent: DateDropdownFloatingFilter,
            floatingFilterComponentParams: { invoices: sortedInvoices, suppressFilterButton: true },
            suppressHeaderMenuButton: true,
            comparator: (a: any, b: any) => {
                const tA = a ? new Date(a).getTime() : 0;
                const tB = b ? new Date(b).getTime() : 0;
                return tA - tB;
            },
            cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-500 uppercase tracking-tight h-full flex items-center">{p.value ? new Date(p.value).toLocaleString() : "Sin procesar"}</div>
        },
        { headerName: 'Procesado Por', field: 'DigitadoPor', width: 180, cellRenderer: (p: any) => {
            const val = p.value || p.data?.ProcesadoPor;
            return <div className="text-xs font-semibold text-gray-700 h-full flex items-center">{val ? getProcesadoPorName(val) : "Sin asignar"}</div>;
        } }
    ], [syncingId, sortedInvoices]);

    const handleExportExcel = () => {
        if (!gridRef.current || !gridRef.current.api) {
            alert("El grid no está listo para exportar.");
            return;
        }

        const dataToExport: any[] = [];
        gridRef.current.api.forEachNodeAfterFilterAndSort((node) => {
            if (node.data) {
                const inv = node.data;
                dataToExport.push({
                    "NIT": inv.Nit || "N/A",
                    "Proveedor": inv.Proveedor || "N/A",
                    "Factura": inv.Nro_Factura || "S/N",
                    "Valor Total": typeof inv.Monto === 'number' ? inv.Monto : parseFloat(String(inv.Monto).replace(/[^\d.,-]/g, "").replace(",", ".")) || 0,
                    "Anticipo / Tarjeta": formatAnticipo(inv.tiene_anticipo),
                    "Responsable": inv.Responsable_de_Autorizar || "Sin asignar",
                    "Estado": inv.Aprobacion_Doliente || "Pendiente",
                    "Gestión Contabilidad": inv.Gestion_Contabilidad || "Pendiente",
                    "Fecha de Procesado": inv.FechaProcesado ? new Date(inv.FechaProcesado).toLocaleString() : "Sin fecha",
                    "Procesado Por": inv.DigitadoPor ? getProcesadoPorName(inv.DigitadoPor) : (inv.ProcesadoPor ? getProcesadoPorName(inv.ProcesadoPor) : "Sin asignar"),
                    "Consecutivo": inv.Consecutivo || "N/A",
                    "Fecha Creación": (inv.Creado || inv.Created) ? new Date(inv.Creado || inv.Created).toLocaleString() : "Sin fecha",
                    "Observaciones": inv.Observaciones || "Sin observaciones",
                });
            }
        });

        if (dataToExport.length === 0) {
            alert("No hay datos para exportar con los filtros actuales.");
            return;
        }

        const ws = XLSX.utils.json_to_sheet(dataToExport);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Facturas");
        XLSX.writeFile(wb, `Facturas_Exportadas_${new Date().toISOString().split('T')[0]}.xlsx`);
    };

    return (
        <div className="h-screen bg-[#f8fafc] flex overflow-hidden">
            <Sidebar />

            <main 
                className="flex-1 relative bg-[#f8fafc] transition-all duration-300 ease-in-out flex flex-col h-screen overflow-y-auto overflow-x-hidden"
                style={{ marginLeft: 'var(--sidebar-width, 256px)' }}
            >
                {/* Header Superior */}
                <header className="h-20 bg-white/80 backdrop-blur-xl border-b border-gray-100 flex items-center justify-between px-8 sticky top-0 z-10 w-full">
                    <div className="flex items-center gap-4">
                        <button 
                            onClick={toggleSidebar}
                            className="p-2 hover:bg-gray-100 rounded-xl transition-colors text-[#254153]"
                        >
                            <Menu className="h-6 w-6" />
                        </button>
                        <div className="flex items-center gap-3">
                            <div className="h-8 w-1.5 bg-[#254153] rounded-full" />
                            <h1 className="text-xl font-bold text-gray-800 tracking-tight">Aprobación de Facturas</h1>
                        </div>
                    </div>

                    <div className="flex items-center gap-4">
                        <div className="relative group">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 group-focus-within:text-[#254153] transition-colors" />
                            <input
                                type="text"
                                placeholder="Buscar facturas..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="h-10 pl-10 pr-4 rounded-xl bg-gray-50 border border-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-[#254153]/10 focus:bg-white w-64 transition-all"
                            />
                        </div>

                        <select
                            value={selectedResponsable}
                            onChange={(e) => setSelectedResponsable(e.target.value)}
                            className="h-10 px-4 rounded-xl bg-gray-50 border border-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-[#254153]/10 focus:bg-white transition-all text-gray-600 font-bold min-w-[200px]"
                        >
                            <option value="all">Todos los Responsables</option>
                            {Array.from(new Set(invoices.map(i => i.Responsable_de_Autorizar).filter(Boolean))).sort().map(resp => (
                                <option key={resp} value={resp}>{resp}</option>
                            ))}
                        </select>

                        <button className="h-10 w-10 flex items-center justify-center rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-100 transition-colors relative">
                            <Bell className="h-5 w-5 text-gray-600" />
                            <span className="absolute top-2.5 right-2.5 h-2 w-2 bg-rose-500 rounded-full border-2 border-white" />
                        </button>
                    </div>
                </header>

                <div className="px-4 md:px-8 pt-6 pb-2 w-full mx-auto flex-1 flex flex-col min-h-min space-y-4">
                    {/* Título y Resumen */}
                    <div className="flex justify-between items-end">
                        <motion.div
                            initial={{ opacity: 0, x: -20 }}
                            animate={{ opacity: 1, x: 0 }}
                        >
                            <h2 className="text-3xl font-extrabold text-[#254153]">Gestión de Facturas</h2>
                            <p className="text-gray-500 mt-1 font-medium flex items-center gap-2">
                                <span className={`h-2 w-2 rounded-full animate-pulse ${dataSource === 'supabase' || dataSource === 'cache' ? 'bg-emerald-500' : dataSource === 'sharepoint' ? 'bg-blue-500' : 'bg-gray-400'}`} />
                                {dataSource === 'supabase' || dataSource === 'cache' ? 'Cargado desde Base de Datos (Alta Velocidad)' : dataSource === 'sharepoint' ? 'Cargado desde SharePoint Online' : 'Cargando datos...'}
                            </p>
                        </motion.div>

                        <div className="flex gap-2">
                            {role !== 'viewer' && (
                            <button
                                onClick={() => setIsProvidersSidebarOpen(true)}
                                className="h-10 px-4 flex items-center gap-2 rounded-full bg-[#254153]/5 text-[#254153] hover:bg-[#254153]/10 transition-colors text-xs font-bold"
                            >
                                <ShieldCheck className="h-4 w-4" />
                                <span className="hidden lg:inline">Aprobación Automática</span>
                            </button>
                            )}
                            {role === 'admin' && (
                            <button
                                onClick={() => setIsAutoAccountingSidebarOpen(true)}
                                className="h-10 px-4 flex items-center gap-2 rounded-full bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200/70 transition-colors text-xs font-bold"
                            >
                                <Landmark className="h-4 w-4" />
                                <span className="hidden lg:inline">Contabilización Automática</span>
                            </button>
                            )}
                            <Button
                                onClick={() => {
                                    const url = `${window.location.origin}/externo/crear-factura`;
                                    navigator.clipboard.writeText(url).then(() => {
                                        alert("Enlace público copiado al portapapeles");
                                    }).catch(err => {
                                        console.error("Error al copiar:", err);
                                        alert("No se pudo copiar el enlace");
                                    });
                                }}
                                className="bg-emerald-600 text-white rounded-xl h-11 px-4 font-black hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-900/10 flex items-center gap-2"
                                title="Copiar link público para crear facturas"
                            >
                                <Copy className="h-4 w-4" />
                                <span className="hidden lg:inline">Link Público</span>
                            </Button>
                            {role !== 'viewer' && (
                            <Button
                                onClick={() => setIsCreateModalOpen(true)}
                                className="bg-[#254153] text-white rounded-xl h-11 px-6 font-black hover:bg-[#1a2f3d] transition-all shadow-lg shadow-blue-900/10 flex items-center gap-2"
                            >
                                <CloudUpload className="h-4 w-4" />
                                Crear Factura
                            </Button>
                            )}
                            <Button
                                onClick={handleExportExcel}
                                className="bg-[#254153]/10 text-[#254153] rounded-xl h-11 px-4 font-black hover:bg-[#254153]/20 transition-all flex items-center gap-2"
                                title="Descargar lista actual en Excel"
                            >
                                <Download className="h-4 w-4" />
                                <span className="hidden lg:inline">Descargar Excel</span>
                            </Button>
                        </div>
                    </div>

                    {/* Indicadores / Estadísticas */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                        {[
                            {
                                label: "Total Facturas",
                                value: pendingCount + toProcessCount + processedCount,
                                icon: Paperclip,
                                color: "bg-blue-500",
                                bg: "bg-blue-50"
                            },
                            {
                                label: "Pendientes por Aprobar",
                                value: pendingCount,
                                icon: RefreshCw,
                                color: "bg-amber-500",
                                bg: "bg-amber-50"
                            },
                            {
                                label: "Aprobadas y Por Procesar",
                                value: toProcessCount,
                                icon: Check,
                                color: "bg-purple-500",
                                bg: "bg-purple-50"
                            },
                            {
                                label: "Histórico Procesadas",
                                value: processedCount,
                                icon: Bell,
                                color: "bg-emerald-500",
                                bg: "bg-emerald-50"
                            }
                        ].map((stat, i) => (
                            <motion.div
                                key={stat.label}
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: i * 0.1 }}
                                className="bg-white p-6 rounded-3xl border border-gray-100 shadow-[0_8px_30px_rgb(0,0,0,0.02)] flex items-center gap-5 group hover:shadow-[0_8px_30px_rgb(0,0,0,0.04)] transition-all cursor-default"
                            >
                                <div className={`${stat.bg} p-4 rounded-2xl group-hover:scale-110 transition-transform duration-300`}>
                                    <div className={`h-6 w-6 ${stat.color} rounded-lg flex items-center justify-center`}>
                                        <stat.icon className="h-4 w-4 text-white" />
                                    </div>
                                </div>
                                <div>
                                    <p className="text-sm font-bold text-gray-400 uppercase tracking-widest">{stat.label}</p>
                                    <p className="text-3xl font-black text-[#254153] mt-1">{loading ? "..." : stat.value}</p>
                                </div>
                            </motion.div>
                        ))}
                    </div>

                    {/* Tabs de Vistas y Acciones de Grid */}
                    <div className="flex flex-wrap items-center gap-3">
                        {activeTab === 'processed' && (
                            <div className="order-2 flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-gray-200 shadow-sm">
                                <span className="text-xs text-gray-500 font-bold">Cargar:</span>
                                <select
                                    value={loadLimit}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        const newLimit = val === 'all' ? 'all' : Number(val);
                                        setLoadLimit(newLimit);
                                        fetchHistory(true, newLimit);
                                    }}
                                    className="h-7 px-2 rounded-lg bg-gray-50 border border-gray-100 text-xs focus:outline-none focus:ring-2 focus:ring-[#254153]/10 focus:border-[#254153] transition-all text-[#254153] font-bold cursor-pointer"
                                >
                                    <option value={100}>100 registros</option>
                                    <option value={200}>200 registros</option>
                                    <option value={500}>500 registros</option>
                                    <option value={1000}>1000 registros</option>
                                    <option value="all">Todas las facturas</option>
                                </select>
                            </div>
                        )}
                        <div className="order-1 mr-auto flex items-center gap-2 bg-gray-100/50 p-1.5 rounded-2xl w-fit border border-gray-100">
                            <button
                                onClick={() => setActiveTab('pending')}
                                className={`px-6 py-2.5 rounded-xl text-sm font-bold transition-all duration-300 flex items-center gap-2 ${activeTab === 'pending'
                                    ? "bg-[#254153] text-white shadow-lg shadow-blue-900/10"
                                    : "text-gray-500 hover:text-gray-700 hover:bg-white/50"}`}
                            >
                                <RefreshCw className={`h-4 w-4 ${activeTab === 'pending' ? 'animate-spin-slow' : ''}`} />
                                Por Aprobar
                                {pendingCount > 0 && (
                                    <span className={`px-2 py-0.5 rounded-md text-[10px] ${activeTab === 'pending' ? "bg-white/20" : "bg-gray-200"}`}>
                                        {pendingCount}
                                    </span>
                                )}
                            </button>
                            <button
                                onClick={() => setActiveTab('to_process')}
                                className={`px-6 py-2.5 rounded-xl text-sm font-bold transition-all duration-300 flex items-center gap-2 ${activeTab === 'to_process'
                                    ? "bg-[#254153] text-white shadow-lg shadow-blue-900/10"
                                    : "text-gray-500 hover:text-gray-700 hover:bg-white/50"}`}
                            >
                                <Loader2 className={`h-4 w-4 ${activeTab === 'to_process' ? 'animate-spin-slow' : ''}`} />
                                Por Procesar
                                {toProcessCount > 0 && (
                                    <span className={`px-2 py-0.5 rounded-md text-[10px] ${activeTab === 'to_process' ? "bg-white/20" : "bg-gray-200"}`}>
                                        {toProcessCount}
                                    </span>
                                )}
                            </button>
                            <button
                                onClick={() => setActiveTab('processed')}
                                className={`px-6 py-2.5 rounded-xl text-sm font-bold transition-all duration-300 flex items-center gap-2 ${activeTab === 'processed'
                                    ? "bg-[#254153] text-white shadow-lg shadow-blue-900/10"
                                    : "text-gray-500 hover:text-gray-700 hover:bg-white/50"}`}
                            >
                                <Bell className="h-4 w-4" />
                                Histórico
                                {processedCount > 0 && (
                                    <span className={`px-2 py-0.5 rounded-md text-[10px] ${activeTab === 'processed' ? "bg-white/20" : "bg-gray-200"}`}>
                                        {processedCount}
                                    </span>
                                )}
                            </button>
                        </div>

                        <button
                            onClick={handleResetColumns}
                            className="order-3 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-gray-500 hover:text-[#254153] bg-white hover:bg-gray-50 border border-gray-200 shadow-sm transition-all"
                            title="Restablecer el orden y ancho predeterminado de las columnas"
                        >
                            <RotateCcw className="h-3.5 w-3.5 text-gray-400" />
                            <span>Restablecer Columnas</span>
                        </button>
                    </div>

                    {/* Tabla de Facturas AG Grid */}
                    <div className="bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100 overflow-hidden flex-1 flex flex-col min-h-[500px]">
                        <div className="w-full flex-1 min-h-0">
                            <AgGridReact
                                ref={gridRef}
                                theme={themeQuartz}
                                localeText={AG_GRID_LOCALE_ES}
                                rowData={sortedInvoices}
                                getRowId={(params) => String(params.data.id || params.data.Nit + params.data.Nro_Factura)}
                                columnDefs={colDefs}
                                maintainColumnOrder={true}
                                onGridReady={(params) => {
                                    restoreColumnState(params.api);
                                }}
                                onSortChanged={() => {
                                    saveColumnState();
                                }}
                                onColumnMoved={(e) => {
                                    if (e.finished) {
                                        saveColumnState();
                                    }
                                }}
                                onColumnResized={(e) => {
                                    if (e.finished) {
                                        saveColumnState();
                                    }
                                }}
                                onColumnPinned={() => {
                                    saveColumnState();
                                }}
                                onColumnVisible={() => {
                                    saveColumnState();
                                }}
                                components={{ DateDropdownFloatingFilter }}
                                onModelUpdated={(e) => setDisplayedRowCount(e.api.getDisplayedRowCount())}
                                defaultColDef={{
                                    sortable: true,
                                    cellDataType: false,
                                    filter: true,
                                    filterParams: {
                                        filterOptions: ['contains', 'equals'],
                                        suppressAndOrCondition: true,
                                        maxNumConditions: 1,
                                    },
                                    resizable: true,
                                    floatingFilter: true,
                                    suppressMovable: false,
                                }}
                                rowHeight={70}
                                headerHeight={60}
                                floatingFiltersHeight={50}
                                animateRows={true}
                                pagination={false}
                                overlayLoadingTemplate='<span class="ag-overlay-loading-center text-gray-500 font-bold">Cargando facturas...</span>'
                                overlayNoRowsTemplate='<span class="ag-overlay-loading-center text-gray-500 font-bold">No se encontraron resultados</span>'
                            />
                        </div>
                    </div>
                    {/* Paginación - Eliminada para carga completa */}
                    {!loading && (
                        <div className="flex items-center justify-between pt-2">
                            <div className="text-sm text-gray-400 font-medium italic">
                                Mostrando <span className="text-[#254153] font-bold">{displayedRowCount}</span> de <span className="text-gray-600 font-bold">{filteredInvoices.length}</span> registros cargados (Total servidor: {activeTab === 'pending' ? `${pendingCount} pendientes` : activeTab === 'to_process' ? `${toProcessCount} por procesar` : `${processedCount} procesados`})
                            </div>
                            
                            {activeTab === 'processed' && (
                                <div className="flex items-center gap-2">
                                    <span className="text-sm text-gray-500 font-medium">Cargar:</span>
                                    <select
                                        value={loadLimit}
                                        onChange={(e) => {
                                            const val = e.target.value;
                                            const newLimit = val === 'all' ? 'all' : Number(val);
                                            setLoadLimit(newLimit);
                                            fetchHistory(true, newLimit);
                                        }}
                                        className="h-9 px-3 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#254153]/10 focus:border-[#254153] transition-all text-gray-600 font-bold"
                                    >
                                        <option value={100}>100 registros</option>
                                        <option value={200}>200 registros</option>
                                        <option value={500}>500 registros</option>
                                        <option value={1000}>1000 registros</option>
                                        <option value="all">Todas las facturas</option>
                                    </select>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Invoice Details Modal */}
                <AnimatePresence>
                    {isModalOpen && selectedInvoice && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 md:p-6">
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                onClick={() => setIsModalOpen(false)}
                                className="absolute inset-0 bg-[#254153]/40 backdrop-blur-sm"
                            />
                            <motion.div
                                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                                animate={{ opacity: 1, scale: 1, y: 0 }}
                                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                                className="bg-white rounded-[2.5rem] shadow-2xl border border-white overflow-hidden max-w-2xl w-full relative z-10"
                            >
                                <div className="h-3 bg-linear-to-r from-[#254153] to-[#4a6b8a]" />
                                <button 
                                    onClick={() => setIsModalOpen(false)}
                                    className="absolute top-6 right-6 h-10 w-10 flex items-center justify-center rounded-full bg-gray-100 text-gray-400 hover:bg-gray-200 hover:text-gray-600 transition-colors"
                                >
                                    <X className="h-5 w-5" />
                                </button>

                                <div className="p-8 md:p-12">
                                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 mb-12">
                                        <div>
                                            <div className="flex items-center gap-2 mb-3">
                                                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#254153]/5 text-[#254153] text-[10px] font-bold uppercase tracking-wider">
                                                    <FileText className="h-3 w-3" /> Detalles de Factura
                                                </div>
                                                
                                                {sapStatus === 'loading' && (
                                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 text-blue-600 text-[10px] font-bold uppercase tracking-wider border border-blue-200">
                                                        <RefreshCw className="h-3 w-3 animate-spin" /> Consultando SAP...
                                                    </div>
                                                )}
                                                {sapStatus === 'found' && (
                                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-green-50 text-green-700 text-[10px] font-bold uppercase tracking-wider border border-green-200">
                                                        <Check className="h-3 w-3" /> Ingresado a SAP
                                                    </div>
                                                )}
                                                {sapStatus === 'not_found' && (
                                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-50 text-red-700 text-[10px] font-bold uppercase tracking-wider border border-red-200">
                                                        <X className="h-3 w-3" /> Factura no ingresada a SAP
                                                    </div>
                                                )}
                                                {sapStatus === 'error' && (
                                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-yellow-50 text-yellow-700 text-[10px] font-bold uppercase tracking-wider border border-yellow-200">
                                                        <RefreshCw className="h-3 w-3" /> Error al consultar
                                                    </div>
                                                )}
                                            </div>
                                            <h1 className="text-3xl font-extrabold text-[#254153] tracking-tight">
                                                {selectedInvoice.Nro_Factura || 'S/N'}
                                            </h1>
                                        </div>
                                        <div className="text-right">
                                            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mb-1">Monto Total</p>
                                            <p className="text-3xl font-black text-[#254153] font-mono tracking-tighter">
                                                {formatCurrency(selectedInvoice.Valor_total ?? selectedInvoice["Valor total"])}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-8 mb-12">
                                        <ModalInfoItem icon={<User />} label="Proveedor" value={selectedInvoice.Proveedor} />
                                        <ModalInfoItem icon={<Landmark />} label="NIT" value={selectedInvoice.Nit} />
                                        <ModalInfoItem icon={<Calendar />} label="Fecha" value={selectedInvoice.FechaAprobacion || selectedInvoice.Creado ? new Date(selectedInvoice.FechaAprobacion || selectedInvoice.Creado!).toLocaleDateString() : 'N/A'} />
                                        <ModalInfoItem icon={<Hash />} label="ID de Registro" value={String(selectedInvoice.ID ?? selectedInvoice.id ?? 'N/A')} />
                                        <div className="col-span-full pt-4 border-t border-gray-50">
                                            <ModalInfoItem icon={<User />} label="Responsable" value={selectedInvoice.Responsable_de_Autorizar} subValue="Autoridad asignada para esta gestión" />
                                        </div>
                                    </div>

                                    {selectedInvoice.Gestion_Contabilidad === 'Aprobado' || selectedInvoice.Gestion_Contabilidad === 'Rechazado' ? (
                                        <div className={`w-full rounded-2xl p-6 mb-4 text-center border ${selectedInvoice.Gestion_Contabilidad === 'Aprobado'
                                            ? 'bg-green-50/50 border-green-100 text-green-800'
                                            : 'bg-red-50/50 border-red-100 text-red-800'
                                            }`}>
                                            <div className="flex items-center justify-center gap-3 mb-2 font-bold uppercase tracking-wide">
                                                {selectedInvoice.Gestion_Contabilidad === 'Aprobado' ? <Check className="h-5 w-5" /> : <X className="h-5 w-5" />}
                                                Factura {selectedInvoice.Gestion_Contabilidad}
                                            </div>
                                            <p className="opacity-70 text-xs font-medium italic">Esta factura ya ha sido procesada.</p>
                                        </div>
                                    ) : (
                                        <div className="flex flex-col sm:flex-row gap-4 w-full mb-6">
                                            <Button
                                                className="flex-1 h-14 rounded-2xl bg-[#254153] hover:bg-[#1a2e3b] text-white font-bold text-lg shadow-lg shadow-[#254153]/20 transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50"
                                                onClick={() => handleAction('Aprobado')}
                                                disabled={!!actionLoading || role === 'viewer'}
                                                title={role === 'viewer' ? "No tienes permisos de edición" : undefined}
                                            >
                                                {actionLoading === 'Aprobado' ? <RefreshCw className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />}
                                                Aprobar
                                            </Button>
                                            <Button
                                                variant="outline"
                                                className="flex-1 h-14 rounded-2xl border-2 border-red-100 text-red-600 hover:bg-red-50 font-bold text-lg transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50"
                                                onClick={() => handleAction('Rechazado')}
                                                disabled={!!actionLoading || role === 'viewer'}
                                                title={role === 'viewer' ? "No tienes permisos de edición" : undefined}
                                            >
                                                {actionLoading === 'Rechazado' ? <RefreshCw className="h-5 w-5 animate-spin" /> : <X className="h-5 w-5" />}
                                                Rechazar
                                            </Button>
                                        </div>
                                    )}

                                </div>
                            </motion.div>
                        </div>
                    )}
                </AnimatePresence>

                {/* Providers Sidebar - Slide over */}
                <AnimatePresence>
                    {isProvidersSidebarOpen && (
                        <div className="fixed inset-0 z-50 flex justify-end">
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                onClick={() => setIsProvidersSidebarOpen(false)}
                                className="absolute inset-0 bg-[#254153]/20 backdrop-blur-sm"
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
                                            <ShieldCheck className="h-5 w-5 text-green-600" />
                                            Aprobación Automática
                                        </h2>
                                        <p className="text-xs text-gray-400 font-medium">Gestiona proveedores de confianza</p>
                                    </div>
                                    <button
                                        onClick={() => setIsProvidersSidebarOpen(false)}
                                        className="h-9 w-9 flex items-center justify-center rounded-full bg-gray-100 text-gray-400 hover:bg-red-50 hover:text-red-500 transition-colors"
                                    >
                                        <X className="h-5 w-5" />
                                    </button>
                                </div>

                                <div className="p-4 border-b border-gray-50 bg-gray-50/50">
                                    <div className="relative">
                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                                        <input
                                            type="text"
                                            placeholder="Buscar proveedor o Nit..."
                                            value={providersSearch}
                                            onChange={(e) => setProvidersSearch(e.target.value)}
                                            className="w-full h-11 pl-10 pr-4 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#254153]/10 focus:border-[#254153]/30 transition-all font-medium"
                                        />
                                    </div>
                                    <div className="flex items-center mt-3">
                                        <button
                                            onClick={() => setShowOnlyActive(!showOnlyActive)}
                                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${
                                                showOnlyActive 
                                                ? 'bg-green-100 text-green-700 border border-green-200' 
                                                : 'bg-white text-gray-500 hover:bg-gray-100 border border-gray-200 shadow-xs'
                                            }`}
                                        >
                                            <Check className="h-3 w-3" /> Proveedores Activos
                                        </button>
                                    </div>
                                </div>

                                <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar">
                                    {loadingProviders ? (
                                        Array.from({ length: 8 }).map((_, i) => (
                                            <div key={i} className="h-20 bg-gray-50 rounded-2xl animate-pulse" />
                                        ))
                                    ) : (
                                        providers
                                            .filter(p => 
                                                (!showOnlyActive || p.aprobacion_automatica) &&
                                                (p.razon_social?.toLowerCase().includes(providersSearch.toLowerCase()) || 
                                                p.numero_identificacion?.includes(providersSearch))
                                            )
                                            .map((p) => (
                                                <div 
                                                    key={p.id}
                                                    className={`p-4 rounded-2xl border transition-all duration-300 flex flex-col group ${
                                                        p.aprobacion_automatica 
                                                        ? 'bg-green-50/30 border-green-100 shadow-xs' 
                                                        : 'bg-white border-gray-100 hover:border-gray-200 shadow-xs'
                                                    }`}
                                                >
                                                    <div className="flex items-center justify-between w-full">
                                                        <div className="flex-1 min-w-0 pr-4">
                                                            <p className={`text-sm font-bold truncate ${p.aprobacion_automatica ? 'text-green-800' : 'text-[#254153]'}`}>
                                                                {p.razon_social || 'S/N'}
                                                            </p>
                                                            <div className="flex items-center gap-2 mt-1">
                                                                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">Nit: {p.numero_identificacion || 'N/A'}</span>
                                                                {p.aprobacion_automatica && (
                                                                    <span className="flex items-center gap-1 text-[9px] font-black text-green-600 bg-green-100 px-1.5 py-0.5 rounded-sm uppercase tracking-tighter">
                                                                        <Check className="h-2 w-2" /> Activo
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <Switch 
                                                            checked={!!p.aprobacion_automatica}
                                                            onChange={() => toggleProviderAutoApproval(p.id, !!p.aprobacion_automatica)}
                                                        />
                                                    </div>

                                                    {p.aprobacion_automatica && (
                                                        <ProviderRuleManager 
                                                            provider={p} 
                                                            onAddRule={(r) => addProviderRule(p.id, r)} 
                                                            onDeleteRule={(rId) => deleteProviderRule(p.id, rId)} 
                                                            centrosCostosList={centrosCostosList}
                                                            cuentasList={cuentasList}
                                                        />
                                                    )}
                                                </div>
                                            ))
                                    )}
                                </div>

                                <div className="p-6 bg-gray-50/50 border-t border-gray-100">
                                    <div className="flex items-start gap-3 p-4 bg-white rounded-2xl border border-gray-100 shadow-sm">
                                        <div className="mt-0.5 h-8 w-8 rounded-lg bg-green-50 flex items-center justify-center text-green-600 shrink-0">
                                            <ShieldCheck className="h-4 w-4" />
                                        </div>
                                        <div>
                                            <p className="text-xs font-bold text-gray-800">Control Inteligente</p>
                                            <p className="text-[10px] text-gray-500 font-medium leading-relaxed mt-0.5">
                                                Los proveedores activados aprobarán sus facturas automáticamente al ingresar.
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        </div>
                    )}
                </AnimatePresence>
            </main>

            {/* Panel Contabilización Automática (Lista Blanca de Terceros) */}
            <AnimatePresence>
                {isAutoAccountingSidebarOpen && role === 'admin' && (
                    <div className="fixed inset-0 z-[95] flex justify-end">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setIsAutoAccountingSidebarOpen(false)}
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
                                        Activa los proveedores habilitados para contabilizar en SAP
                                    </p>
                                </div>
                                <button
                                    onClick={() => setIsAutoAccountingSidebarOpen(false)}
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
                                        value={autoAccountingSearch}
                                        onChange={(e) => setAutoAccountingSearch(e.target.value)}
                                        className="w-full h-11 pl-10 pr-4 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/15 focus:border-blue-400 transition-all font-medium"
                                    />
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <button
                                        onClick={() => setShowOnlyAutoAccountingActive(!showOnlyAutoAccountingActive)}
                                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${
                                            showOnlyAutoAccountingActive
                                                ? 'bg-blue-100 text-blue-700 border border-blue-200'
                                                : 'bg-white text-gray-500 hover:bg-gray-100 border border-gray-200 shadow-xs'
                                        }`}
                                    >
                                        <Check className="h-3 w-3" /> Solo Activos
                                    </button>
                                    <span className="text-[11px] font-bold text-gray-400">
                                        {autoAccountingProviders.filter(p => p.contabilizacion_automatica).length} activos en lista
                                    </span>
                                </div>
                            </div>

                            <div className="flex-1 overflow-y-auto p-4 space-y-2.5 custom-scrollbar">
                                {autoAccountingMissingCol ? (
                                    <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
                                        <p className="font-black">Falta crear la columna en Supabase</p>
                                        <p className="font-medium">
                                            Ejecuta este SQL en el SQL Editor de Supabase para habilitar los interruptores:
                                        </p>
                                        <pre className="p-2.5 rounded-xl bg-white border border-amber-200 text-[11px] font-mono overflow-x-auto select-all">
ALTER TABLE public.proveedores ADD COLUMN IF NOT EXISTS contabilizacion_automatica BOOLEAN NOT NULL DEFAULT false;
                                        </pre>
                                    </div>
                                ) : loadingAutoAccounting ? (
                                    Array.from({ length: 8 }).map((_, i) => (
                                        <div key={i} className="h-16 bg-gray-50 rounded-2xl animate-pulse" />
                                    ))
                                ) : autoAccountingProviders.length === 0 ? (
                                    <div className="p-6 text-center text-xs font-bold text-gray-400">
                                        No se encontraron proveedores con ese filtro.
                                    </div>
                                ) : (
                                    autoAccountingProviders.map((p) => (
                                        <div
                                            key={p.id}
                                            className={`p-4 rounded-2xl border transition-all duration-200 flex items-center justify-between gap-3 ${
                                                p.contabilizacion_automatica
                                                    ? 'bg-blue-50/40 border-blue-200 shadow-xs'
                                                    : 'bg-white border-gray-100 hover:border-gray-200 shadow-xs'
                                            }`}
                                        >
                                            <div className="flex-1 min-w-0">
                                                <p className={`text-sm font-bold truncate ${p.contabilizacion_automatica ? 'text-blue-900' : 'text-[#254153]'}`}>
                                                    {p.razon_social || 'S/N'}
                                                </p>
                                                <div className="flex items-center gap-2 mt-1">
                                                    <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">
                                                        NIT: {p.numero_identificacion || 'N/A'}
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
                                                onChange={() => toggleProviderAutoAccounting(p.id, !!p.contabilizacion_automatica)}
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
                                        <p className="text-xs font-bold text-gray-800 mb-0.5">Reglas de seguridad activas</p>
                                        Solo autorretenedores o con 1 retención en SAP, usando fecha de emisión. Siempre pasan a preliminar manual: Notas Crédito, anticipo/tarjeta, USD, diferencias de IVA o diferencias contra Entrada IR.
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Panel Aprobación Automática */}
            <AnimatePresence>
                {isProvidersSidebarOpen && (
                    <div className="fixed inset-0 z-[90] flex justify-end">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setIsProvidersSidebarOpen(false)}
                            className="absolute inset-0 bg-[#254153]/20 backdrop-blur-sm"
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
                                        <ShieldCheck className="h-5 w-5 text-green-600" />
                                        Aprobación Automática
                                        <span className="text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full font-normal">
                                            {providers.length.toLocaleString()}
                                        </span>
                                    </h2>
                                    <p className="text-xs text-gray-400 font-medium">Gestiona proveedores de confianza</p>
                                </div>
                                <button
                                    onClick={() => setIsProvidersSidebarOpen(false)}
                                    className="h-9 w-9 flex items-center justify-center rounded-full bg-gray-100 text-gray-400 hover:bg-red-50 hover:text-red-500 transition-colors"
                                >
                                    <X className="h-5 w-5" />
                                </button>
                            </div>

                            <div className="p-4 border-b border-gray-50 bg-gray-50/50">
                                <div className="relative">
                                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                                    <input
                                        type="text"
                                        placeholder="Buscar proveedor o Nit..."
                                        value={providersSearch}
                                        onChange={(e) => setProvidersSearch(e.target.value)}
                                        className="w-full h-11 pl-10 pr-4 rounded-xl bg-white border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#254153]/10 focus:border-[#254153]/30 transition-all font-medium"
                                    />
                                </div>
                                <div className="flex items-center mt-3">
                                    <button
                                        onClick={() => setShowOnlyActive(!showOnlyActive)}
                                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${
                                            showOnlyActive 
                                            ? 'bg-green-100 text-green-700 border border-green-200' 
                                            : 'bg-white text-gray-500 hover:bg-gray-100 border border-gray-200 shadow-xs'
                                        }`}
                                    >
                                        <Check className="h-3 w-3" /> Proveedores Activos
                                    </button>
                                </div>
                            </div>

                            <div className="flex-1 overflow-y-auto p-4 space-y-3">
                                {loadingProviders ? (
                                    Array.from({ length: 8 }).map((_, i) => (
                                        <div key={i} className="h-20 bg-gray-50 rounded-2xl animate-pulse" />
                                    ))
                                ) : (
                                    providers
                                        .filter(p =>
                                            (!showOnlyActive || p.aprobacion_automatica) &&
                                            (p.razon_social?.toLowerCase().includes(providersSearch.toLowerCase()) ||
                                            p.numero_identificacion?.includes(providersSearch))
                                        )
                                        .map((p) => (
                                            <div
                                                key={p.id}
                                                className={`p-4 rounded-2xl border transition-all duration-300 flex flex-col ${
                                                    p.aprobacion_automatica
                                                    ? 'bg-green-50/30 border-green-100 shadow-xs'
                                                    : 'bg-white border-gray-100 hover:border-gray-200 shadow-xs'
                                                }`}
                                            >
                                                <div className="flex items-center justify-between w-full">
                                                    <div className="flex-1 min-w-0 pr-4">
                                                        <p className={`text-sm font-bold truncate ${p.aprobacion_automatica ? 'text-green-800' : 'text-[#254153]'}`}>
                                                            {p.razon_social || 'S/N'}
                                                        </p>
                                                        <div className="flex items-center gap-2 mt-1">
                                                            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tight">Nit: {p.numero_identificacion || 'N/A'}</span>
                                                            {p.aprobacion_automatica && (
                                                                <span className="flex items-center gap-1 text-[9px] font-black text-green-600 bg-green-100 px-1.5 py-0.5 rounded-sm uppercase tracking-tighter">
                                                                    <Check className="h-2 w-2" /> Activo
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <Switch
                                                        checked={!!p.aprobacion_automatica}
                                                        onChange={() => toggleProviderAutoApproval(p.id, !!p.aprobacion_automatica)}
                                                    />
                                                </div>

                                                {p.aprobacion_automatica && (
                                                    <ProviderRuleManager 
                                                        provider={p} 
                                                        onAddRule={(r) => addProviderRule(p.id, r)} 
                                                        onDeleteRule={(rId) => deleteProviderRule(p.id, rId)}
                                                        centrosCostosList={centrosCostosList}
                                                        cuentasList={cuentasList}
                                                    />
                                                )}
                                            </div>
                                        ))
                                )}
                            </div>

                            <div className="p-6 bg-gray-50/50 border-t border-gray-100">
                                <div className="flex items-start gap-3 p-4 bg-white rounded-2xl border border-gray-100 shadow-sm">
                                    <div className="mt-0.5 h-8 w-8 rounded-lg bg-green-50 flex items-center justify-center text-green-600 shrink-0">
                                        <ShieldCheck className="h-4 w-4" />
                                    </div>
                                    <div>
                                        <p className="text-xs font-bold text-gray-800">Control Inteligente</p>
                                        <p className="text-[10px] text-gray-500 font-medium leading-relaxed mt-0.5">
                                            Los proveedores activados aprobarán sus facturas automáticamente al ingresar.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Modal de Detalle de Factura */}
            <AnimatePresence>
                {selectedInvoice && (
                    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setSelectedInvoice(null)}
                            className="absolute inset-0 bg-[#254153]/40 backdrop-blur-md"
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            className="bg-white rounded-[32px] shadow-2xl w-full max-w-4xl relative overflow-hidden border border-white/20 flex flex-col max-h-[95vh]"
                        >
                            <div className="p-8 overflow-y-auto custom-scrollbar">
                                <div className="flex justify-between items-start gap-4 mb-8">
                                    <div className="flex items-center gap-4">
                                        <div className="h-14 w-14 bg-blue-50 rounded-2xl flex items-center justify-center shadow-inner shrink-0">
                                            <Paperclip className="h-7 w-7 text-blue-500" />
                                        </div>
                                        <div>
                                            <h3 className="text-2xl font-black text-[#254153]">Detalle de Factura</h3>
                                            {isEditingDetails ? (
                                                <div className="flex items-center gap-1.5 mt-1">
                                                    <span className="text-gray-400 font-bold">#</span>
                                                    <input
                                                        type="text"
                                                        value={editForm.Nro_Factura}
                                                        onChange={(e) => setEditForm(prev => ({ ...prev, Nro_Factura: e.target.value }))}
                                                        placeholder="Nro. Factura"
                                                        className="px-2.5 py-1 bg-white border border-blue-200 rounded-lg text-sm font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                                                    />
                                                </div>
                                            ) : (
                                                <p className="text-gray-400 font-bold tabular-nums">#{selectedInvoice.Nro_Factura || selectedInvoice.id}</p>
                                            )}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {role === 'admin' && !isEditingDetails && (
                                            <button
                                                type="button"
                                                onClick={startEditingDetails}
                                                className="h-11 px-4 rounded-2xl bg-[#254153]/5 hover:bg-[#254153] text-[#254153] hover:text-white transition-all text-xs font-extrabold flex items-center gap-2 border border-[#254153]/15 cursor-pointer"
                                            >
                                                <Edit2 className="h-3.5 w-3.5" />
                                                Editar campos
                                            </button>
                                        )}
                                        {role === 'admin' && isEditingDetails && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => setIsEditingDetails(false)}
                                                    disabled={isSavingDetails}
                                                    className="h-11 px-4 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-600 transition-all text-xs font-extrabold cursor-pointer disabled:opacity-50"
                                                >
                                                    Cancelar
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={handleSaveDetails}
                                                    disabled={isSavingDetails}
                                                    className="h-11 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white transition-all text-xs font-extrabold flex items-center gap-2 shadow-sm cursor-pointer disabled:opacity-50"
                                                >
                                                    {isSavingDetails ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                                                    Guardar
                                                </button>
                                            </>
                                        )}
                                        <button
                                            onClick={() => setSelectedInvoice(null)}
                                            className="h-12 w-12 rounded-2xl bg-gray-50 flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 transition-all text-gray-400 border border-gray-100"
                                        >
                                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
                                        </button>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                    {/* Información Básica */}
                                    <div className="space-y-6">
                                        <div className="bg-gray-50/50 p-6 rounded-[24px] border border-gray-100 space-y-4">
                                            <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Información del Proveedor</h4>
                                            <div className="space-y-3">
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase">Proveedor</p>
                                                    {isEditingDetails ? (
                                                        <input
                                                            type="text"
                                                            value={editForm.Proveedor}
                                                            onChange={(e) => setEditForm(prev => ({ ...prev, Proveedor: e.target.value }))}
                                                            className="mt-1 w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                        />
                                                    ) : (
                                                        <p className="text-lg font-black text-[#254153]">{selectedInvoice.Proveedor || "N/A"}</p>
                                                    )}
                                                </div>
                                                <div className="grid grid-cols-2 gap-4">
                                                    <div>
                                                        <p className="text-[11px] font-bold text-gray-400 uppercase">NIT</p>
                                                        {isEditingDetails ? (
                                                            <input
                                                                type="text"
                                                                value={editForm.Nit}
                                                                onChange={(e) => setEditForm(prev => ({ ...prev, Nit: e.target.value }))}
                                                                className="mt-1 w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                            />
                                                        ) : (
                                                            <p className="font-bold text-gray-600">{selectedInvoice.Nit || "N/A"}</p>
                                                        )}
                                                    </div>
                                                    <div>
                                                        <p className="text-[11px] font-bold text-gray-400 uppercase">Consecutivo</p>
                                                        {isEditingDetails ? (
                                                            <input
                                                                type="text"
                                                                value={editForm.Consecutivo}
                                                                onChange={(e) => setEditForm(prev => ({ ...prev, Consecutivo: e.target.value }))}
                                                                className="mt-1 w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                            />
                                                        ) : (
                                                            <p className="font-bold text-gray-600">{selectedInvoice.Consecutivo || ""}</p>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="bg-gray-50/50 p-6 rounded-[24px] border border-gray-100 space-y-4">
                                            <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Montos y Fechas</h4>
                                            <div className="grid grid-cols-2 gap-4">
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase">Valor Total</p>
                                                    {isEditingDetails ? (
                                                        <input
                                                            type="number"
                                                            step="any"
                                                            value={editForm.Valor_total}
                                                            onChange={(e) => setEditForm(prev => ({ ...prev, Valor_total: e.target.value }))}
                                                            className="mt-1 w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                        />
                                                    ) : (
                                                        <p className="text-xl font-black text-[#254153]">{formatCurrency(selectedInvoice.Monto)}</p>
                                                    )}
                                                </div>
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase">Fecha Registro</p>
                                                    <p className="font-bold text-gray-600">{selectedInvoice.Created ? new Date(selectedInvoice.Created).toLocaleDateString() : "N/A"}</p>
                                                </div>
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase">Fecha Aprobación</p>
                                                    <p className="font-bold text-gray-600">
                                                        {selectedInvoice.FechaAprobacion ? new Date(selectedInvoice.FechaAprobacion).toLocaleString() : "Pendiente"}
                                                    </p>
                                                </div>
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase">Anticipo / Tarjeta</p>
                                                    {isEditingDetails ? (
                                                        <select
                                                            value={editForm.tiene_anticipo}
                                                            onChange={(e) => setEditForm(prev => ({ ...prev, tiene_anticipo: e.target.value }))}
                                                            className="mt-1 w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-xs font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                        >
                                                            <option value="Sin anticipo">Sin anticipo</option>
                                                            <option value="Con anticipo">Con anticipo</option>
                                                            <option value="Compra con tarjeta">Compra con Tarjeta</option>
                                                        </select>
                                                    ) : (
                                                        <div className="mt-1">
                                                            {renderAnticipoBadge(selectedInvoice.tiene_anticipo)}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="bg-gray-50/50 p-6 rounded-[24px] border border-gray-100 space-y-4">
                                            <div className="flex items-center justify-between">
                                                <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Centro de Costos y Cuenta</h4>
                                                {isEditingDetails && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditDistribuciones(prev => [...prev, { centroCosto: "", cuenta: "", valor: "" }])}
                                                        className="h-7 px-2.5 rounded-lg bg-[#254153]/10 hover:bg-[#254153] text-[#254153] hover:text-white transition-colors text-[10px] font-black uppercase flex items-center gap-1 cursor-pointer"
                                                    >
                                                        <Plus className="h-3 w-3" /> Agregar fila
                                                    </button>
                                                )}
                                            </div>
                                            <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm">
                                                {isEditingDetails ? (
                                                    <div className="space-y-3">
                                                        {editDistribuciones.map((row, idx) => (
                                                            <div key={idx} className="p-3 rounded-xl bg-gray-50 border border-gray-200 space-y-2.5 relative">
                                                                {editDistribuciones.length > 1 && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setEditDistribuciones(prev => prev.filter((_, i) => i !== idx))}
                                                                        className="absolute top-2.5 right-2.5 text-gray-400 hover:text-rose-500 transition-colors p-1 cursor-pointer"
                                                                        title="Eliminar fila"
                                                                    >
                                                                        <Trash2 className="h-3.5 w-3.5" />
                                                                    </button>
                                                                )}
                                                                <div>
                                                                    <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Centro de Costo</label>
                                                                    <SearchableSelect
                                                                        options={getCCOptionsForEdit(row.centroCosto)}
                                                                        value={row.centroCosto}
                                                                        onChange={(val) =>
                                                                            setEditDistribuciones(prev =>
                                                                                prev.map((r, i) => i === idx ? { ...r, centroCosto: val, cuenta: "" } : r)
                                                                            )
                                                                        }
                                                                        placeholder="Seleccionar centro de costo..."
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Cuenta</label>
                                                                    <SearchableSelect
                                                                        options={getCuentaOptionsForEdit(row.centroCosto, row.cuenta)}
                                                                        value={row.cuenta}
                                                                        onChange={(val) =>
                                                                            setEditDistribuciones(prev =>
                                                                                prev.map((r, i) => i === idx ? { ...r, cuenta: val } : r)
                                                                            )
                                                                        }
                                                                        placeholder="Seleccionar cuenta..."
                                                                        disabled={!row.centroCosto}
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="text-[10px] font-bold text-gray-500 uppercase block mb-1">Valor Asignado</label>
                                                                    <input
                                                                        type="number"
                                                                        step="any"
                                                                        value={row.valor}
                                                                        onChange={(e) =>
                                                                            setEditDistribuciones(prev =>
                                                                                prev.map((r, i) => i === idx ? { ...r, valor: e.target.value } : r)
                                                                            )
                                                                        }
                                                                        placeholder="Valor..."
                                                                        className="w-full h-10 px-3 bg-white border border-gray-200 rounded-xl text-sm font-bold text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                                    />
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    renderCostCenterForModal(selectedInvoice.centro_costos, selectedInvoice.tablaCostos)
                                                )}
                                            </div>
                                        </div>

                                        {/* Observaciones */}
                                        <div className="bg-gray-50/50 p-6 rounded-[24px] border border-gray-100 space-y-4">
                                            <div className="flex items-center justify-between">
                                                <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Observaciones</h4>
                                                {!isEditingDetails && selectedInvoice.Observaciones && (
                                                    <button
                                                        onClick={() => {
                                                            navigator.clipboard.writeText(selectedInvoice.Observaciones || "");
                                                            alert("Observaciones copiadas al portapapeles");
                                                        }}
                                                        className="h-7 px-3 flex items-center gap-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-600 transition-colors font-bold text-[10px] uppercase"
                                                        title="Copiar observaciones"
                                                    >
                                                        <Copy className="h-3 w-3" /> Copiar
                                                    </button>
                                                )}
                                            </div>
                                            {isEditingDetails ? (
                                                <textarea
                                                    rows={4}
                                                    value={editForm.Observaciones}
                                                    onChange={(e) => setEditForm(prev => ({ ...prev, Observaciones: e.target.value }))}
                                                    placeholder="Escribe las observaciones..."
                                                    className="w-full p-3.5 bg-white rounded-xl border border-gray-200 text-sm font-medium text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153] resize-y"
                                                />
                                            ) : (
                                                <div className="bg-white p-4 rounded-xl border border-gray-100 shadow-sm text-sm font-medium text-gray-600 whitespace-pre-wrap max-h-32 overflow-y-auto custom-scrollbar">
                                                    {selectedInvoice.Observaciones || <span className="text-gray-400 italic font-bold">Sin observaciones</span>}
                                                </div>
                                            )}
                                        </div>

                                        {isEditingDetails && role === 'admin' && (
                                            <div className="flex items-center gap-3 pt-1">
                                                <button
                                                    type="button"
                                                    onClick={handleSaveDetails}
                                                    disabled={isSavingDetails}
                                                    className="flex-1 h-12 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50"
                                                >
                                                    {isSavingDetails ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                                                    Guardar cambios
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setIsEditingDetails(false)}
                                                    disabled={isSavingDetails}
                                                    className="h-12 px-5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-600 font-bold text-sm transition-all cursor-pointer disabled:opacity-50"
                                                >
                                                    Cancelar
                                                </button>
                                            </div>
                                        )}

                                        {/* Documento Adjunto */}
                                        {(selectedInvoice.documentInfo || selectedInvoice.Attachments || selectedInvoice.fp || selectedInvoice.documentos) && (
                                            <div className={`p-6 rounded-[24px] border space-y-4 ${
                                                selectedDocInfo?.isExcel ? 'bg-emerald-50/40 border-emerald-100' : 'bg-[#254153]/5 border-[#254153]/10'
                                            }`}>
                                                <div className="flex items-center justify-between">
                                                    <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Documento Adjunto</h4>
                                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                                        selectedDocInfo?.isExcel ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-600'
                                                    }`}>
                                                        {selectedDocInfo?.ext.toUpperCase() || "PDF"}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-4">
                                                    <div className="h-12 w-12 bg-white rounded-xl flex items-center justify-center shadow-sm border border-gray-100">
                                                        {selectedDocInfo?.isExcel ? (
                                                            <FileSpreadsheet className="h-6 w-6 text-emerald-600" />
                                                        ) : (
                                                            <FileText className="h-6 w-6 text-blue-500" />
                                                        )}
                                                    </div>
                                                    <div className="flex-1 overflow-hidden">
                                                        <p className="text-sm font-bold text-[#254153] truncate">{selectedDocInfo?.fileName || `Factura_${selectedInvoice.Nro_Factura || 'Adjunta'}.pdf`}</p>
                                                        <p className="text-[10px] text-gray-400 font-medium italic">
                                                            {selectedDocInfo?.isExcel ? "Hoja de cálculo Excel" : "Archivo de SharePoint"}
                                                        </p>
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <a
                                                            href={selectedDocInfo?.downloadUrl || `/api/externo/factura/${selectedInvoice.id}/download?download=true`}
                                                            className={`h-10 px-4 flex items-center justify-center gap-2 rounded-xl text-white text-xs font-bold transition-all shadow-sm ${
                                                                selectedDocInfo?.isExcel ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-500/20' : 'bg-blue-600 hover:bg-blue-700 shadow-blue-500/20'
                                                            }`}
                                                            title={selectedDocInfo?.isExcel ? "Descargar archivo Excel a tu equipo" : "Descargar factura directamente a tu equipo"}
                                                        >
                                                            <Download className="h-4 w-4" />
                                                            {selectedDocInfo?.isExcel ? "Descargar Excel" : "Descargar Factura"}
                                                        </a>
                                                        {!selectedDocInfo?.isExcel && (
                                                            <a
                                                                href={previewUrl || `/api/externo/factura/${selectedInvoice.id}/download?file=${encodeURIComponent(selectedDocInfo?.fileName || 'Factura.pdf')}`}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                className="h-10 px-4 flex items-center justify-center rounded-xl bg-white border border-gray-200 text-xs font-bold text-[#254153] hover:bg-gray-50 transition-all shadow-sm"
                                                                title="Ver en una pestaña nueva"
                                                            >
                                                                Ver PDF
                                                            </a>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        <div className="bg-white p-6 rounded-[24px] border border-gray-100 space-y-4">
                                            <div className="flex items-center justify-between gap-3">
                                                <div>
                                                    <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Adjuntos manuales</h4>
                                                    <p className="text-[10px] text-gray-400 font-bold mt-1">Excel, PDF, imagenes o Word</p>
                                                </div>
                                                <Paperclip className="h-5 w-5 text-[#254153]" />
                                            </div>

                                            {normalizeManualAttachments(selectedInvoice.adjuntos_url).length > 0 ? (
                                                <div className="space-y-2">
                                                    {normalizeManualAttachments(selectedInvoice.adjuntos_url).map((attachment) => (
                                                        <div
                                                            key={attachment.path || attachment.url}
                                                            className="flex items-center gap-3 rounded-xl border border-gray-100 bg-gray-50 px-3 py-3 text-sm font-bold text-[#254153]"
                                                        >
                                                            <FileText className="h-4 w-4 text-blue-500 shrink-0" />
                                                            <span className="truncate flex-1">{attachment.name}</span>
                                                            <a
                                                                href={attachment.url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                className="rounded-lg px-2 py-1 text-[10px] text-gray-400 uppercase hover:bg-white hover:text-[#254153] transition-colors"
                                                            >
                                                                Abrir
                                                            </a>
                                                            {role !== 'viewer' && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleDeleteManualAttachment(attachment)}
                                                                className="rounded-lg px-2 py-1 text-[10px] uppercase text-red-400 hover:bg-red-50 hover:text-red-600 transition-colors"
                                                            >
                                                                Quitar
                                                            </button>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <p className="text-xs font-bold text-gray-300 italic">No hay adjuntos manuales cargados.</p>
                                            )}

                                            {role !== 'viewer' && (
                                            <div className="space-y-3">
                                                <input
                                                    type="file"
                                                    multiple
                                                    accept=".pdf,.xlsx,.xls,.csv,.doc,.docx,image/*"
                                                    onChange={(event) => setManualAttachmentFiles(Array.from(event.target.files || []))}
                                                    className="block w-full text-xs font-bold text-gray-500 file:mr-4 file:rounded-xl file:border-0 file:bg-[#254153]/10 file:px-4 file:py-2 file:text-xs file:font-black file:text-[#254153] hover:file:bg-[#254153]/15"
                                                />
                                                {manualAttachmentFiles.length > 0 && (
                                                    <div className="rounded-xl bg-gray-50 px-3 py-2 text-[11px] font-bold text-gray-500">
                                                        {manualAttachmentFiles.length} archivo(s) seleccionado(s)
                                                    </div>
                                                )}
                                                <Button
                                                    type="button"
                                                    onClick={handleUploadManualAttachments}
                                                    disabled={uploadingManualAttachments || manualAttachmentFiles.length === 0}
                                                    isLoading={uploadingManualAttachments}
                                                    className="w-full h-10 text-xs"
                                                >
                                                    <CloudUpload className="h-4 w-4 mr-2" />
                                                    Cargar adjuntos
                                                </Button>
                                            </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Estados y Responsables */}
                                    <div className="space-y-6">
                                        <div className="bg-gray-50/50 p-6 rounded-[24px] border border-gray-100 space-y-4">
                                            <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Gestión y Aprobación</h4>
                                            <div className="space-y-4">
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase mb-1.5">Estado Aprobación</p>
                                                    {isEditingDetails && role === 'admin' ? (
                                                        <select
                                                            value={editForm.Aprobacion_Doliente}
                                                            onChange={(e) => setEditForm(prev => ({ ...prev, Aprobacion_Doliente: e.target.value }))}
                                                            className="w-full px-3 py-2 bg-white border border-gray-200 rounded-xl text-xs font-black text-[#254153] focus:outline-none focus:ring-2 focus:ring-[#254153]/15 focus:border-[#254153]"
                                                        >
                                                            <option value="Por Aprobar">Por Aprobar</option>
                                                            <option value="Pendiente">Pendiente</option>
                                                            <option value="Aprobado">Aprobado</option>
                                                            <option value="Rechazado">Rechazado</option>
                                                        </select>
                                                    ) : (
                                                        <span className={`inline-flex items-center px-4 py-1.5 rounded-full text-xs font-black border ${getStatusStyles(selectedInvoice.Aprobacion_Doliente)}`}>
                                                            {selectedInvoice.Aprobacion_Doliente || "Pendiente"}
                                                        </span>
                                                    )}
                                                </div>
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase mb-1">Responsable de Autorizar</p>
                                                    {!isEditingResponsible ? (
                                                        <div className="flex flex-col gap-1">
                                                            <div className={`flex items-center gap-2 group ${role !== 'viewer' ? 'cursor-pointer' : ''}`} onClick={() => role !== 'viewer' && setIsEditingResponsible(true)}>
                                                                <p className={`font-extrabold ${pendingResponsibleUser ? 'text-blue-600 italic' : 'text-[#254153]'} ${role !== 'viewer' ? 'hover:text-blue-600 transition-colors' : ''}`}>
                                                                    {pendingResponsibleUser ? pendingResponsibleUser.name : (selectedInvoice.Responsable_de_Autorizar || "No asignado")}
                                                                </p>
                                                                {role !== 'viewer' && <Edit2 className="h-3 w-3 text-gray-300 group-hover:text-blue-500 transition-colors" />}
                                                            </div>
                                                            {pendingResponsibleUser && (
                                                                <p className="text-[9px] font-bold text-blue-400 uppercase tracking-tighter">âš ï¸ Cambio pendiente por guardar</p>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div className="relative space-y-2">
                                                            <div className="flex items-center gap-2">
                                                                <div className="relative flex-1">
                                                                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                                                                    <input
                                                                        autoFocus
                                                                        type="text"
                                                                        placeholder="Buscar persona..."
                                                                        className="w-full pl-9 pr-4 py-2 bg-white border border-blue-100 rounded-xl text-xs font-bold focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                                                                        value={userSearchQuery}
                                                                        onChange={(e) => setUserSearchQuery(e.target.value)}
                                                                    />
                                                                    {isSearchingUsers && (
                                                                        <div className="absolute right-3 top-1/2 -translate-y-1/2">
                                                                            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500" />
                                                                        </div>
                                                                    )}
                                                                </div>
                                                                <button
                                                                    onClick={() => {
                                                                        setIsEditingResponsible(false);
                                                                        setUserSearchQuery("");
                                                                        setUserSearchResults([]);
                                                                    }}
                                                                    className="p-2 hover:bg-rose-50 text-rose-500 rounded-lg transition-colors border border-rose-100"
                                                                >
                                                                    <X className="h-4 w-4" />
                                                                </button>
                                                            </div>

                                                            {userSearchResults.length > 0 && (
                                                                <div className="absolute z-[110] left-0 right-0 mt-1 bg-white border border-gray-100 rounded-2xl shadow-xl overflow-hidden max-h-[220px] overflow-y-auto custom-scrollbar">
                                                                    {userSearchResults.map((user) => (
                                                                        <button
                                                                            key={user.id}
                                                                            onClick={() => {
                                                                                setPendingResponsibleUser(user);
                                                                                setIsEditingResponsible(false);
                                                                                setUserSearchQuery("");
                                                                                setUserSearchResults([]);
                                                                            }}
                                                                            className="w-full px-4 py-3 flex items-center gap-3 hover:bg-blue-50/50 transition-colors text-left border-b border-gray-50 last:border-0"
                                                                        >
                                                                            <div className="h-8 w-8 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
                                                                                <User className="h-4 w-4 text-blue-600" />
                                                                            </div>
                                                                            <div className="min-w-0">
                                                                                <p className="text-[13px] font-bold text-[#254153] truncate">{user.name}</p>
                                                                                <p className="text-[10px] text-gray-400 truncate">{user.email}</p>
                                                                            </div>
                                                                            {isUpdatingResponsible && (
                                                                                <Loader2 className="h-3 w-3 animate-spin ml-auto text-blue-500" />
                                                                            )}
                                                                        </button>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                                <div>
                                                    <p className="text-[11px] font-bold text-gray-400 uppercase mb-1">Gestión Contabilidad</p>
                                                    <select
                                                        value={selectedInvoice.Gestion_Contabilidad || "Por Procesar"}
                                                        onChange={(e) => {
                                                            const val = e.target.value;
                                                            if (val === 'Procesado') {
                                                                handleAction(val, 'Gestion_Contabilidad', getProcesadoPorName(user?.email));
                                                            } else {
                                                                handleAction(val, 'Gestion_Contabilidad');
                                                            }
                                                        }}
                                                        disabled={!!actionLoading || role === 'viewer'}
                                                        className="w-full h-10 px-3 bg-white border border-gray-200 rounded-xl text-sm font-bold text-gray-700 focus:outline-none focus:ring-2 focus:ring-[#254153]/20 transition-all cursor-pointer hover:border-[#254153]/30 disabled:opacity-50 disabled:cursor-not-allowed"
                                                    >
                                                        <option value="Por Procesar">Por Procesar</option>
                                                        <option value="Procesado">Procesado</option>
                                                    </select>
                                                </div>
                                                {selectedInvoice.FechaProcesado && (
                                                    <div>
                                                        <p className="text-[11px] font-bold text-gray-400 uppercase mb-0.5">Fecha de Procesado</p>
                                                        <p className="text-xs font-bold text-gray-600">{new Date(selectedInvoice.FechaProcesado).toLocaleString()}</p>
                                                    </div>
                                                )}
                                                {(selectedInvoice.DigitadoPor || selectedInvoice.ProcesadoPor) && (
                                                    <div>
                                                        <p className="text-[11px] font-bold text-gray-400 uppercase mb-0.5">Procesado Por</p>
                                                        <p className="text-xs font-bold text-gray-700">{getProcesadoPorName(selectedInvoice.DigitadoPor || selectedInvoice.ProcesadoPor || undefined)}</p>
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        <div className="flex gap-3 pt-2">
                                            {pendingResponsibleUser ? (
                                                <Button
                                                    onClick={handleUpdateResponsible}
                                                    disabled={isUpdatingResponsible}
                                                    className="flex-1 h-14 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-black text-sm shadow-xl shadow-blue-900/10 flex items-center justify-center gap-2"
                                                >
                                                    {isUpdatingResponsible ? (
                                                        <Loader2 className="h-5 w-5 animate-spin" />
                                                    ) : (
                                                        <Check className="h-5 w-5" />
                                                    )}
                                                    Actualizar Responsable
                                                </Button>
                                            ) : (
                                                <div className="flex-1" />
                                            )}
                                            {role !== 'viewer' && (
                                            <Button
                                                variant="outline"
                                                onClick={() => handleManualSapSync(selectedInvoice)}
                                                disabled={syncingId === selectedInvoice.id}
                                                className="h-14 rounded-2xl px-6 border-gray-100 font-bold text-gray-500 hover:bg-emerald-50 hover:text-emerald-600 transition-all flex items-center justify-center gap-2"
                                            >
                                                {syncingId === selectedInvoice.id ? (
                                                    <Loader2 className="h-5 w-5 animate-spin" />
                                                ) : (
                                                    <CloudUpload className="h-5 w-5" />
                                                )}
                                                Cargar a SAP
                                            </Button>
                                            )}
                                            <a
                                                href={selectedDocInfo?.downloadUrl || `/api/externo/factura/${selectedInvoice.id}/download?download=true`}
                                                className={`h-14 rounded-2xl px-6 ${
                                                    selectedDocInfo?.isExcel 
                                                        ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-600 border-emerald-100' 
                                                        : 'bg-blue-50 hover:bg-blue-100 text-blue-600 border-blue-100'
                                                } font-bold border transition-all flex items-center justify-center gap-2 text-sm shadow-sm`}
                                                title={selectedDocInfo?.isExcel ? "Descargar archivo Excel a tu equipo" : "Descargar factura directamente"}
                                            >
                                                {selectedDocInfo?.isExcel ? <FileSpreadsheet className="h-5 w-5" /> : <Download className="h-5 w-5" />}
                                                {selectedDocInfo?.isExcel ? "Descargar Excel" : "Descargar Factura"}
                                            </a>
                                            <Button 
                                                variant="outline" 
                                                className="h-14 rounded-2xl px-8 border-gray-100 font-bold text-gray-500 hover:bg-gray-50"
                                                onClick={() => window.print()}
                                            >
                                                Imprimir
                                            </Button>
                                        </div>

                                        <div className="bg-gray-50/50 p-4 rounded-[24px] border border-gray-100 relative group h-[400px] flex flex-col mt-4">
                                             <div className="flex justify-between items-center mb-3 px-2">
                                                 <h4 className="text-[11px] font-black text-gray-400 uppercase tracking-[2px]">Previsualización</h4>
                                                 <div className="flex items-center gap-2">
                                                     <a 
                                                         href={selectedDocInfo?.downloadUrl || `/api/externo/factura/${selectedInvoice.id}/download?download=true`}
                                                         className="text-[#254153] hover:bg-[#254153]/10 px-3 py-1.5 rounded-lg transition-all text-xs font-bold flex items-center gap-1.5"
                                                         title="Descargar archivo de factura"
                                                     >
                                                         <Download className="h-3.5 w-3.5" />
                                                         Descargar
                                                     </a>
                                                     {!selectedDocInfo?.isExcel && (
                                                         <button 
                                                             onClick={() => previewUrl && setExpandedPdfUrl(previewUrl)} 
                                                             className="text-[#254153] hover:bg-[#254153]/10 px-3 py-1.5 rounded-lg transition-all text-xs font-bold flex items-center gap-1.5"
                                                             disabled={!previewUrl}
                                                         >
                                                             <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>
                                                             Ampliar
                                                         </button>
                                                     )}
                                                 </div>
                                             </div>
                                             <div className="flex-1 relative rounded-xl overflow-hidden border border-gray-200 bg-white shadow-sm flex items-center justify-center">
                                                {previewError ? (
                                                    <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-red-50/50">
                                                        <div className="bg-white p-3 rounded-full shadow-sm mb-3">
                                                            <AlertCircle className="h-6 w-6 text-red-500" />
                                                        </div>
                                                        <p className="text-[11px] font-black text-red-900 mb-3 px-2">{previewError}</p>
                                                        <Button 
                                                            onClick={() => handlePreview(selectedInvoice)} 
                                                            className="h-8 text-[10px] bg-red-500 hover:bg-red-600 text-white font-bold rounded-xl transition-all"
                                                        >
                                                            Reintentar
                                                        </Button>
                                                    </div>
                                                ) : selectedDocInfo?.isExcel ? (
                                                    <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-emerald-50/40">
                                                        <div className="h-16 w-16 bg-emerald-100/80 rounded-2xl flex items-center justify-center mb-3 shadow-sm border border-emerald-200/50">
                                                            <FileSpreadsheet className="h-8 w-8 text-emerald-600" />
                                                        </div>
                                                        <p className="text-sm font-black text-[#254153] mb-1 px-4 truncate max-w-full" title={selectedDocInfo.fileName}>
                                                            {selectedDocInfo.fileName}
                                                        </p>
                                                        <p className="text-[11px] text-gray-500 font-medium mb-4 max-w-xs">
                                                            Hoja de cálculo Excel lista para descargar en su formato original y revisar en tu equipo.
                                                        </p>
                                                        <a 
                                                            href={selectedDocInfo.downloadUrl}
                                                            className="h-10 px-5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl flex items-center gap-2 shadow-sm text-xs transition-all shadow-emerald-500/20"
                                                        >
                                                            <Download className="h-4 w-4" />
                                                            Descargar Archivo Excel
                                                        </a>
                                                    </div>
                                                ) : previewUrl ? (
                                                    <>
                                                        {previewLoading && (
                                                            <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 backdrop-blur-sm z-10 transition-all">
                                                                <Loader2 className="h-8 w-8 text-[#254153] animate-spin mb-3" />
                                                                <p className="text-[10px] font-black text-[#254153] uppercase tracking-[2px]">Cargando vista previa...</p>
                                                            </div>
                                                        )}
                                                        <div 
                                                            className="absolute inset-0 z-10 cursor-pointer bg-transparent" 
                                                            onClick={() => setExpandedPdfUrl(previewUrl)} 
                                                            title="Hacer clic para ampliar"
                                                            style={{ display: previewLoading ? 'none' : 'block' }}
                                                        />
                                                        <iframe 
                                                            src={`${previewUrl}#toolbar=0&navpanes=0`} 
                                                            className="w-full h-full border-none pointer-events-none" 
                                                            onLoad={() => setPreviewLoading(false)}
                                                            onError={(e) => {
                                                                console.log('Error loading preview iframe', e);
                                                                setPreviewLoading(false);
                                                            }}
                                                        />
                                                    </>
                                                ) : (
                                                    <div className="flex flex-col items-center justify-center text-gray-400">
                                                        <FileText className="h-8 w-8 mb-2 opacity-50" />
                                                        <p className="text-[10px] font-bold">Esperando archivo...</p>
                                                    </div>
                                                )}
                                             </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            <AnimatePresence>
                {expandedPdfUrl && (
                    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setExpandedPdfUrl(null)}
                            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className="bg-white rounded-3xl shadow-2xl w-full max-w-6xl h-[90vh] relative overflow-hidden flex flex-col"
                        >
                            <div className="p-4 border-b border-gray-100 flex items-center justify-between bg-gray-50">
                                <h3 className="text-lg font-black text-[#254153] flex items-center gap-2">
                                    <FileText className="h-5 w-5 text-blue-500" />
                                    Factura {selectedInvoice ? selectedInvoice.Nro_Factura : ''}
                                </h3>
                                <div className="flex items-center gap-2">
                                    {selectedInvoice && (
                                        <a
                                            href={selectedDocInfo?.downloadUrl || `/api/externo/factura/${selectedInvoice.id}/download?download=true`}
                                            className={`h-10 px-4 rounded-xl text-white flex items-center gap-2 text-xs font-bold transition-all shadow-sm ${
                                                selectedDocInfo?.isExcel ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-blue-600 hover:bg-blue-700'
                                            }`}
                                            title="Descargar factura"
                                        >
                                            <Download className="h-4 w-4" />
                                            {selectedDocInfo?.isExcel ? "Descargar Excel" : "Descargar Factura"}
                                        </a>
                                    )}
                                    <button
                                        onClick={() => setExpandedPdfUrl(null)}
                                        className="h-10 w-10 rounded-xl bg-white flex items-center justify-center hover:bg-rose-50 hover:text-rose-500 transition-all text-gray-400 border border-gray-200 shadow-sm"
                                    >
                                        <X className="h-5 w-5" />
                                    </button>
                                </div>
                            </div>
                            <div className="flex-1 w-full bg-gray-100 relative">
                                <iframe 
                                    src={`${expandedPdfUrl}#view=FitH`} 
                                    className="absolute inset-0 w-full h-full border-none" 
                                />
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            <CreateInvoiceModal 
                isOpen={isCreateModalOpen}
                onClose={() => setIsCreateModalOpen(false)}
                onSuccess={() => fetchInvoices(true)}
            />
        </div>
    );
}

