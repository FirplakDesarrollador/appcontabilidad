"use client";

import React, { useState, useEffect, useRef } from "react";
import { Sidebar } from "@/components/layout/Sidebar";
import { motion } from "framer-motion";
import { Menu, Search, Ship, Download, Filter, Plus, Loader2, Link, UploadCloud } from "lucide-react";
import { useSidebar } from "@/context/SidebarContext";
import { useAuth } from "@/context/AuthContext";
import { AgGridReact } from 'ag-grid-react';
import { ModuleRegistry, AllCommunityModule, themeQuartz, ClientSideRowModelModule, CsvExportModule } from 'ag-grid-community';
import { supabase } from "@/lib/supabaseClient";
import { NuevoRadicadoModal } from "@/components/modals/NuevoRadicadoModal";
import { DetalleRadicadoModal } from "@/components/modals/DetalleRadicadoModal";

ModuleRegistry.registerModules([AllCommunityModule, ClientSideRowModelModule, CsvExportModule]);

const AG_GRID_LOCALE_ES = {
    noRowsToShow: 'No hay radicados para mostrar',
    filterOoo: 'Filtrar...',
    equals: 'Igual a',
    notEqual: 'Diferente de',
    blank: 'En blanco',
    notBlank: 'No vacío',
    lessThan: 'Menor que',
    greaterThan: 'Mayor que',
    lessThanOrEqual: 'Menor o igual que',
    greaterThanOrEqual: 'Mayor o igual que',
    inRange: 'En rango',
    contains: 'Contiene',
    notContains: 'No contiene',
    startsWith: 'Empieza por',
    endsWith: 'Termina en',
    andCondition: 'Y',
    orCondition: 'O',
    applyFilter: 'Aplicar',
    resetFilter: 'Restablecer',
    clearFilter: 'Limpiar',
    cancelFilter: 'Cancelar',
};

const getStatusStyles = (status: string) => {
    switch (status?.toLowerCase()) {
        case "aprobado": return "bg-emerald-50 text-emerald-600 border-emerald-200 shadow-sm";
        case "rechazado": return "bg-red-50 text-red-600 border-red-200 shadow-sm";
        case "por procesar": return "bg-blue-50 text-blue-600 border-blue-200 shadow-sm";
        case "procesado": return "bg-purple-50 text-purple-600 border-purple-200 shadow-sm";
        case "por aprobar":
        case "pendiente": return "bg-amber-50 text-amber-600 border-amber-200 shadow-sm";
        default: return "bg-gray-50 text-gray-600 border-gray-200 shadow-sm";
    }
};

const MOCK_DATA = [
    {
        id: "IMP-001",
        Nit: "901234567-8",
        Proveedor: "Global Logistics Ltd",
        Nro_Factura: "INV-2026-001",
        Monto: 45000000,
        Responsable_de_Autorizar: "Carlos Mario Restrepo",
        Aprobacion_Doliente: "Por Aprobar",
        Gestion_Contabilidad: "Pendiente",
        Consecutivo: "CON-7001",
        Created: "2026-07-10T08:00:00Z",
        centro_costos: "[]",
        Observaciones: "Servicios logísticos",
        Attachments: true
    },
    {
        id: "IMP-002",
        Nit: "890112233-4",
        Proveedor: "Tech Imports Co.",
        Nro_Factura: "INV-2026-089",
        Monto: 12500000,
        Responsable_de_Autorizar: "Andrea Gómez",
        Aprobacion_Doliente: "Aprobado",
        Gestion_Contabilidad: "Por Procesar",
        Consecutivo: "CON-7002",
        Created: "2026-07-12T10:30:00Z",
        FechaAprobacion: "2026-07-13T09:00:00Z",
        centro_costos: "[]",
        Observaciones: "Compra de equipos",
        Attachments: false
    }
];

export default function RadicadosImportacionPage() {
    const { toggleSidebar } = useSidebar();
    const { role } = useAuth();
    const [searchTerm, setSearchTerm] = useState("");
    const [data, setData] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isDetalleModalOpen, setIsDetalleModalOpen] = useState(false);
    const [selectedRadicado, setSelectedRadicado] = useState<any>(null);
    const [syncingId, setSyncingId] = useState<number | null>(null);
    const [showFilters, setShowFilters] = useState(true);
    const [activeTab, setActiveTab] = useState("Por Procesar");
    const gridRef = useRef<any>(null);

    useEffect(() => {
        fetchData();
    }, []);

    const fetchData = async () => {
        setLoading(true);
        try {
            const { data: radicados, error } = await supabase
                .from('Radicados_de_importacion')
                .select('*')
                .order('Created', { ascending: false });

            if (error) {
                console.error("Error fetching data:", error);
                return;
            }
            setData(radicados || []);
        } catch (err) {
            console.error("Error:", err);
        } finally {
            setLoading(false);
        }
    };

    const filteredData = data.filter(item => {
        let matchTab = true;
        if (activeTab === "Por Procesar") {
            const isApproved = item.Aprobacion_Doliente === "Aprobado";
            const isPendingManagement = !item.Gestion_Contabilidad || item.Gestion_Contabilidad === "Pendiente" || item.Gestion_Contabilidad === "Por Procesar";
            matchTab = isApproved && isPendingManagement;
        }
        
        if (!matchTab) return false;

        if (!searchTerm) return true;
        const term = searchTerm.toLowerCase();
        return (
            item.id?.toString().toLowerCase().includes(term) ||
            item.Proveedor?.toLowerCase().includes(term) ||
            item.Nro_Factura?.toLowerCase().includes(term) ||
            item.Nit?.toLowerCase().includes(term) ||
            item.Consecutivo?.toLowerCase().includes(term)
        );
    });

    const formatCurrency = (value: any) => {
        if (!value) return "USD $0";
        return new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency: 'USD',
            minimumFractionDigits: 2
        }).format(Number(value));
    };

    const handleExport = () => {
        if (gridRef.current && gridRef.current.api) {
            gridRef.current.api.exportDataAsCsv({
                fileName: `Radicados_Importacion_${new Date().toISOString().split('T')[0]}.csv`,
                columnSeparator: ';',
                columnKeys: ['Nit', 'Proveedor', 'Nro_Factura', 'Monto', 'Responsable_de_Autorizar', 'Aprobacion_Doliente', 'Gestion_Contabilidad', 'Consecutivo', 'Created', 'centro_costos', 'Observaciones']
            });
        }
    };

    const handleManualSapSync = async (radicado: any) => {
        if (!confirm(`¿Estás seguro de enviar a SAP la factura de importación ${radicado.Nro_Factura}?`)) return;
        
        setSyncingId(radicado.id);
        try {
            const res = await fetch("/api/sap/manual-draft", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ 
                    invoiceId: radicado.id,
                    source: "Radicados_de_importacion"
                }),
            });
            
            const data = await res.json();
            
            if (res.ok) {
                if (data.sap?.autoPosted) {
                    alert(`✅ Factura de importación contabilizada automáticamente en SAP\nDocNum: ${data.sap.docNum || 'N/A'}\nDocEntry: ${data.sap.invoiceId || 'N/A'}`);
                    fetchData();
                } else {
                    const reason = data.sap?.fallbackReason ? `\nMotivo: ${data.sap.fallbackReason}` : '';
                    alert(`✅ Preliminar SAP creado exitosamente\nDocEntry: ${data.sap?.draftId || 'N/A'}${reason}`);
                }
            } else {
                alert(`❌ Error al enviar a SAP: ${data.error}`);
            }
        } catch (error) {
            console.error("Error manual SAP sync:", error);
            alert("❌ Error de conexión al sincronizar con SAP. Revisa la consola.");
        } finally {
            setSyncingId(null);
        }
    };

    const columnDefs: any = [
        {
            headerName: 'Acciones',
            field: 'id',
            width: 160,
            pinned: 'left',
            filter: false,
            sortable: false,
            cellRenderer: (params: any) => (
                <div className="flex items-center justify-start gap-2 h-full">
                    <button 
                        onClick={() => {
                            setSelectedRadicado(params.data);
                            setIsDetalleModalOpen(true);
                        }}
                        className="h-8 w-8 p-0 text-gray-400 border border-gray-100 hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200 bg-white rounded-lg transition-all shadow-sm flex items-center justify-center"
                        title="Ver Detalles"
                    >
                        <Search className="h-3.5 w-3.5" />
                    </button>
                    <button 
                        onClick={() => handleManualSapSync(params.data)}
                        disabled={syncingId === params.data.id || role === 'viewer'}
                        className="h-8 w-8 p-0 text-gray-400 border border-gray-100 hover:bg-emerald-50 hover:text-emerald-600 hover:border-emerald-200 bg-white rounded-lg transition-all shadow-sm flex items-center justify-center disabled:opacity-50"
                        title={role === 'viewer' ? "No tienes permisos" : "Enviar a SAP"}
                    >
                        {syncingId === params.data.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                        ) : (
                            <UploadCloud className="h-3.5 w-3.5" />
                        )}
                    </button>
                </div>
            )
        },
        { headerName: 'NIT', field: 'Nit', width: 130, cellRenderer: (p: any) => <div className="text-xs font-bold text-gray-600 h-full flex items-center">{p.value || "N/A"}</div> },
        { headerName: 'Proveedor', field: 'Proveedor', width: 250, cellRenderer: (p: any) => <div className="text-sm font-bold text-gray-800 h-full flex items-center">{p.value || "N/A"}</div> },
        { headerName: 'Factura', field: 'Nro_Factura', width: 160, cellRenderer: (p: any) => <div className="flex flex-col justify-center h-full"><div className="font-bold text-[#254153] leading-none">{p.value || "S/N"}</div><div className="text-[10px] text-gray-400 mt-1 font-medium tracking-tight">REF: {p.data?.id}</div></div> },
        { headerName: 'Valor total', field: 'Monto', width: 140, filter: 'agNumberColumnFilter', cellRenderer: (p: any) => <div className="text-sm font-extrabold text-[#254153] h-full flex items-center">{formatCurrency(p.value)}</div> },
        { headerName: 'Responsable', field: 'Responsable_de_Autorizar', width: 200, cellRenderer: (p: any) => <div className="flex flex-col justify-center h-full"><div className="text-xs font-semibold text-gray-600">{p.value || "Sin asignar"}</div><div className="text-[10px] text-gray-400 font-medium">{p.data?.Created ? new Date(p.data.Created).toLocaleDateString() : ""}</div></div> },
        { headerName: 'Estado', field: 'Aprobacion_Doliente', width: 140, cellRenderer: (p: any) => <div className="h-full flex items-center"><span className={`inline-flex items-center px-3 py-1 rounded-full text-[10px] font-bold border ${getStatusStyles(p.value)}`}>{p.value || "Pendiente"}</span></div> },
        { headerName: 'G. Contabilidad', field: 'Gestion_Contabilidad', width: 160, valueGetter: (p: any) => (!p.data?.Gestion_Contabilidad || p.data.Gestion_Contabilidad === "Pendiente") ? "Por Procesar" : p.data.Gestion_Contabilidad, cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-600 uppercase tracking-tight h-full flex items-center">{p.value}</div> },
        {
            headerName: 'Digitado por',
            field: 'DigitadoPor',
            width: 195,
            valueGetter: (p: any) => p.data?.DigitadoPor || p.data?.ProcesadoPor || '',
            cellRenderer: (p: any) => {
                const val = String(p.value || '').trim();
                if (!val) {
                    return <div className="text-[10px] text-gray-300 font-medium italic h-full flex items-center">Sin asignar</div>;
                }
                const isAuto = val.toLowerCase().includes('autom');
                return (
                    <div className="h-full flex items-center">
                        {isAuto ? (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 truncate">
                                {val}
                            </span>
                        ) : (
                            <span className="text-xs font-semibold text-gray-700 truncate" title={val}>
                                {val}
                            </span>
                        )}
                    </div>
                );
            }
        },
        { headerName: 'Consecutivo', field: 'Consecutivo', width: 130, cellRenderer: (p: any) => <div className="text-xs font-bold text-gray-600 h-full flex items-center">{p.value || "N/A"}</div> },
        { headerName: 'Fecha Creación', field: 'Created', width: 160, cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-500 uppercase tracking-tight h-full flex items-center">{p.value ? new Date(p.value).toLocaleString() : "Sin fecha"}</div> },
        { headerName: 'C. Costos / Cuenta', field: 'centro_costos', width: 250, cellRenderer: (p: any) => <div className="text-[10px] font-bold text-gray-500 w-full h-full flex items-center">{p.value}</div> },
        { headerName: 'Observaciones', field: 'Observaciones', width: 300, cellRenderer: (p: any) => <div className="w-full text-xs font-medium text-gray-500 h-full flex items-center truncate" title={p.value}>{p.value || "Sin observaciones"}</div> }
    ].map((col: any) => ({ ...col, floatingFilter: col.filter === false ? false : showFilters }));

    return (
        <div className="flex h-screen bg-[#f8fafc] overflow-hidden font-sans">
            <Sidebar />
            <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
                {/* Header Navbar */}
                <header className="h-16 bg-white border-b border-gray-200 shrink-0 flex items-center justify-between px-4 sm:px-6 z-10 shadow-sm">
                    <div className="flex items-center gap-4">
                        <button
                            onClick={toggleSidebar}
                            className="p-2 hover:bg-gray-100 rounded-xl transition-colors text-gray-500 hover:text-[#254153]"
                        >
                            <Menu className="h-5 w-5" />
                        </button>
                    </div>

                    <div className="flex items-center gap-3">
                        <button 
                            onClick={() => {
                                const url = `${window.location.origin}/externo/radicados-importacion`;
                                navigator.clipboard.writeText(url).then(() => {
                                    alert("✅ Enlace público copiado al portapapeles.");
                                });
                            }}
                            className="h-10 px-4 bg-blue-50 text-blue-600 hover:bg-blue-100 rounded-xl font-bold transition-all flex items-center gap-2 text-sm shadow-sm border border-blue-100/50"
                            title="Copiar link para radicados externos"
                        >
                            <Link className="h-4 w-4" />
                            <span className="hidden sm:inline">Copiar Link Público</span>
                        </button>
                        {role !== 'viewer' && (
                            <button 
                                onClick={() => setIsModalOpen(true)}
                                className="h-10 px-4 bg-[#254153] text-white hover:bg-[#1a2d3a] rounded-xl font-bold transition-colors flex items-center gap-2 text-sm shadow-sm"
                            >
                                <Plus className="h-4 w-4" />
                                <span className="hidden sm:inline">Nuevo Radicado</span>
                            </button>
                        )}
                    </div>
                </header>

                <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
                    <div className="w-full max-w-[1800px] mx-auto space-y-6">
                        
                        {/* Title & Stats */}
                        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                            <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="space-y-1"
                            >
                                <div className="flex items-center gap-3 text-blue-600 mb-2">
                                    <div className="p-2 bg-blue-100 rounded-lg">
                                        <Ship className="h-5 w-5" />
                                    </div>
                                    <span className="text-sm font-bold tracking-wider uppercase">Módulo de Importaciones</span>
                                </div>
                                <h2 className="text-3xl font-extrabold text-[#254153]">Radicados de Importación</h2>
                            </motion.div>
                        </div>

                        {/* Search & Filters */}
                        <div className="bg-white p-4 rounded-2xl shadow-sm border border-gray-100 flex flex-col sm:flex-row gap-4 items-center justify-between">
                            <div className="relative w-full sm:max-w-md">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
                                <input
                                    type="text"
                                    placeholder="Buscar por radicado, proveedor o B/L..."
                                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-200 focus:border-[#254153] focus:ring-1 focus:ring-[#254153] outline-none transition-all text-sm"
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                />
                            </div>
                            
                            <div className="flex bg-gray-100 p-1 rounded-xl w-full sm:w-auto overflow-x-auto custom-scrollbar">
                                <button
                                    onClick={() => setActiveTab("Por Procesar")}
                                    className={`flex-1 sm:flex-none px-4 py-2 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeTab === "Por Procesar" ? "bg-white text-blue-600 shadow-sm" : "text-gray-500 hover:text-gray-700 hover:bg-gray-200/50"}`}
                                >
                                    Por Procesar
                                </button>
                                <button
                                    onClick={() => setActiveTab("Historico")}
                                    className={`flex-1 sm:flex-none px-4 py-2 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeTab === "Historico" ? "bg-white text-blue-600 shadow-sm" : "text-gray-500 hover:text-gray-700 hover:bg-gray-200/50"}`}
                                >
                                    Histórico de Todas
                                </button>
                            </div>

                            <div className="flex items-center gap-2 w-full sm:w-auto">
                                <button 
                                    onClick={() => setShowFilters(!showFilters)}
                                    className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 border text-sm font-medium transition-colors rounded-xl ${
                                        showFilters ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-gray-50 hover:bg-gray-100 border-gray-200 text-gray-700'
                                    }`}
                                >
                                    <Filter className="h-4 w-4" />
                                    Filtros
                                </button>
                                <button 
                                    onClick={handleExport}
                                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 bg-gray-50 hover:bg-gray-100 border border-gray-200 text-emerald-600 hover:text-emerald-700 rounded-xl text-sm font-medium transition-colors"
                                >
                                    <Download className="h-4 w-4" />
                                    Exportar
                                </button>
                            </div>
                        </div>

                        {/* Data Grid */}
                        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden flex flex-col h-[500px]">
                            <div className="flex-1 w-full relative">
                                <AgGridReact
                                    ref={gridRef}
                                    rowData={filteredData}
                                    columnDefs={columnDefs}
                                    theme={themeQuartz}
                                    localeText={AG_GRID_LOCALE_ES}
                                    headerHeight={48}
                                    rowHeight={60}
                                    className="h-full w-full custom-ag-grid"
                                    defaultColDef={{
                                        sortable: true,
                                        filter: true,
                                        floatingFilter: showFilters,
                                        resizable: true,
                                        suppressMovable: true,
                                        flex: 1,
                                        minWidth: 100,
                                    }}
                                />
                                {loading && (
                                    <div className="absolute inset-0 bg-white/50 backdrop-blur-sm flex items-center justify-center z-10">
                                        <Loader2 className="h-8 w-8 text-[#254153] animate-spin" />
                                    </div>
                                )}
                            </div>
                        </div>

                    </div>
                </main>
            </div>
            
            <NuevoRadicadoModal 
                isOpen={isModalOpen} 
                onClose={() => setIsModalOpen(false)} 
                onSuccess={() => {
                    fetchData();
                }} 
            />
            
            <DetalleRadicadoModal
                isOpen={isDetalleModalOpen}
                onClose={() => setIsDetalleModalOpen(false)}
                data={selectedRadicado}
                onSuccess={() => fetchData()}
            />
        </div>
    );
}
