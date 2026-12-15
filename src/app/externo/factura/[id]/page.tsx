/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useState, useRef } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
    CheckCircle2,
    XCircle,
    FileText,
    User,
    Calendar,
    DollarSign,
    AlertCircle,
    AlertTriangle,
    Building2,
    Hash,
    ChevronLeft,
    ChevronRight,
    Loader2,
    Plus,
    Trash2,
    Download,
    Upload,
    X,
    Home,
    Package,
    RefreshCw,
    Search
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SearchableSelect } from "@/components/ui/SearchableSelect";
import { PdfViewerWithZoom } from "@/components/ui/PdfViewerWithZoom";
import * as XLSX from "xlsx";
import { validarObservacionRechazo, esObservacionPorDefecto } from "@/lib/validarObservacionRechazo";
import {
    tieneCuentaPuenteProveedores,
    normalizarEntradasMercancia,
    type EntradaMercanciaSeleccionada
} from "@/lib/cuentaPuente";


interface InvoiceData {
    id: string;
    proveedor: string;
    nit: string;
    valorTotal: string;
    nroFactura: string;
    consecutivo?: string;
    fechaRegistro: string;
    estadoFactura: string;
    aprobacionDoliente: string;
    gestionContabilidad: string;
    responsableActual?: string;
    documentInfo?: any;
    adjuntosUrl?: ManualAttachment[];
    observaciones?: string;
    documentos?: any;
    fp?: any;
}

interface ManualAttachment {
    name: string;
    url: string;
    path?: string;
    type?: string;
    size?: number;
    uploadedAt?: string;
}

const parseSafeFloat = (val: any): number => {
    if (!val) return 0;
    if (typeof val === 'number') return val;
    let s = val.toString().replace(/[^\d,. -]/g, '').trim();
    if (!s) return 0;
    
    // Check if it's European format (e.g. 1.234,56)
    const hasComma = s.includes(',');
    const hasDot = s.includes('.');
    
    if (hasComma && hasDot) {
        if (s.indexOf('.') < s.indexOf(',')) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            s = s.replace(/,/g, '');
        }
    } else if (hasComma) {
        // If there's only a comma, treat as decimal point (Spanish standard)
        s = s.replace(',', '.');
    }
    const res = parseFloat(s);
    return isNaN(res) ? 0 : res;
};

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

export default function PublicApprovalPage() {
    const params = useParams();
    const itemId = params.id as string;

    const [invoice, setInvoice] = useState<InvoiceData | null>(null);
    const [initialResponsable, setInitialResponsable] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [actionLoading, setActionLoading] = useState<string | null>(null); // 'Aprobado' or 'Rechazado'
    const [successMessage, setSuccessMessage] = useState<string | null>(null);
    const [isExtractingValue, setIsExtractingValue] = useState(false);

    const [observaciones, setObservaciones] = useState<string>("");
    const [initialObservaciones, setInitialObservaciones] = useState<string>("");
    const [observacionesError, setObservacionesError] = useState<string | null>(null);
    const observacionesRef = useRef<HTMLTextAreaElement>(null);
    const [distribuciones, setDistribuciones] = useState<{ centroCostos: string; cuenta: string; valor: string }[]>([{ centroCostos: "", cuenta: "", valor: "" }]);
    const [anticipo, setAnticipo] = useState<string>("");
    const [editableTotal, setEditableTotal] = useState<string>("");

    const [sapBpLoading, setSapBpLoading] = useState(false);
    const [sapBpFound, setSapBpFound] = useState<boolean | null>(null);

    // Entradas de Mercancías (IR) — requerido para Cuenta Puente Proveedores (NAL / EXT)
    const [entradasMercancia, setEntradasMercancia] = useState<EntradaMercanciaSeleccionada[]>([]);
    const [sapEntradasList, setSapEntradasList] = useState<EntradaMercanciaSeleccionada[]>([]);
    const [sapEntradasLoading, setSapEntradasLoading] = useState(false);
    const [sapEntradasLoadedNit, setSapEntradasLoadedNit] = useState<string | null>(null);
    const [sapEntradasError, setSapEntradasError] = useState<string | null>(null);
    const [irSearchQuery, setIrSearchQuery] = useState("");
    const [manualIrInput, setManualIrInput] = useState("");
    const [entradasError, setEntradasError] = useState<string | null>(null);
    const entradasSectionRef = useRef<HTMLDivElement>(null);

    const requiereEntradaMercancia = tieneCuentaPuenteProveedores(distribuciones);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const [isUploadingExcel, setIsUploadingExcel] = useState(false);
    
    const searchParams = useSearchParams();
    const isReadOnlyMode = searchParams.get("readonly") === "true";
    const isProcessed = invoice?.aprobacionDoliente === 'Aprobado' || invoice?.aprobacionDoliente === 'Rechazado';
    const isReadOnly = isReadOnlyMode || isProcessed;

    const [centrosCostosList, setCentrosCostosList] = useState<any[]>([]);
    const [cuentasList, setCuentasList] = useState<any[]>([]);
    const [downloadLoading, setDownloadLoading] = useState(false);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [previewError, setPreviewError] = useState<string | null>(null);

    // Historial de cuentas aprobadas de este proveedor en los últimos 6 meses
    const [cuentasHistoricas, setCuentasHistoricas] = useState<Array<{ codigo: string; nombre: string; count: number }>>([]);
    const [totalFacturasHistoricas, setTotalFacturasHistoricas] = useState(0);
    const [cuentasHistoricasLoadedNit, setCuentasHistoricasLoadedNit] = useState<string | null>(null);

    // Reasignment States
    const [isEditingResponsible, setIsEditingResponsible] = useState(false);
    const [userSearchQuery, setUserSearchQuery] = useState("");
    const [userSearchResults, setUserSearchResults] = useState<any[]>([]);
    const [isSearchingUsers, setIsSearchingUsers] = useState(false);
    const [isUpdatingResponsible, setIsUpdatingResponsible] = useState(false);
    const [pendingResponsibleUser, setPendingResponsibleUser] = useState<any>(null);

    useEffect(() => {
        const fetchData = async () => {
            setLoading(true);
            await Promise.all([fetchInvoice(), fetchCatalogos()]);
            setLoading(false);
        };
        fetchData();
    }, [itemId]);

    useEffect(() => {
        if (invoice && (invoice.documentInfo || invoice.documentos || invoice.fp) && !previewUrl && !previewLoading && !previewError) {
            handlePreview();
        }
    }, [invoice]);

    const fetchSapEntradas = async (nitToFetch: string) => {
        if (!nitToFetch) return;
        setSapEntradasLoading(true);
        setSapEntradasError(null);
        try {
            const res = await fetch(`/api/externo/sap-entradas?nit=${encodeURIComponent(nitToFetch)}`);
            const data = await res.json();
            if (!res.ok || data.success === false) {
                throw new Error(data.error || "No se pudieron consultar las entradas abiertas en SAP");
            }
            setSapEntradasList(normalizarEntradasMercancia(data.entradas || []));
            setSapEntradasLoadedNit(nitToFetch);
        } catch (err: any) {
            console.error("Error fetching SAP entradas:", err);
            setSapEntradasError(err?.message || "No se pudo conectar con SAP para listar entradas abiertas.");
            setSapEntradasLoadedNit(nitToFetch);
        } finally {
            setSapEntradasLoading(false);
        }
    };

    useEffect(() => {
        if (requiereEntradaMercancia && !isReadOnly && invoice?.nit && sapEntradasLoadedNit !== invoice.nit && !sapEntradasLoading) {
            fetchSapEntradas(invoice.nit);
        }
    }, [requiereEntradaMercancia, isReadOnly, invoice?.nit, sapEntradasLoadedNit, sapEntradasLoading]);

    useEffect(() => {
        if (!invoice?.nit || isReadOnly || cuentasHistoricasLoadedNit === invoice.nit) return;
        let cancelled = false;
        const loadHistory = async () => {
            try {
                const res = await fetch(
                    `/api/externo/cuentas-historicas?nit=${encodeURIComponent(invoice.nit)}&excludeId=${encodeURIComponent(String(itemId || ''))}`
                );
                const data = await res.json();
                if (!cancelled && res.ok && data.success) {
                    setCuentasHistoricas(Array.isArray(data.cuentas) ? data.cuentas : []);
                    setTotalFacturasHistoricas(Number(data.totalFacturas) || 0);
                    setCuentasHistoricasLoadedNit(invoice.nit);
                }
            } catch (err) {
                console.warn('Error cargando historial de cuentas:', err);
            }
        };
        loadHistory();
        return () => { cancelled = true; };
    }, [invoice?.nit, isReadOnly, itemId, cuentasHistoricasLoadedNit]);

    const cuentasInusuales = (() => {
        if (isReadOnly || cuentasHistoricas.length === 0) return [] as string[];
        const historicalCodes = new Set(cuentasHistoricas.map((c) => c.codigo));
        const unusual: string[] = [];
        for (const d of distribuciones) {
            const raw = String(d?.cuenta || '').trim();
            if (!raw) continue;
            const m = raw.match(/^(\d+)/);
            const code = m ? m[1] : raw;
            if (code && !historicalCodes.has(code) && !unusual.includes(raw)) {
                unusual.push(raw);
            }
        }
        return unusual;
    })();

    // Search users effect
    useEffect(() => {
        const searchUsers = async () => {
            if (userSearchQuery.length < 3) {
                setUserSearchResults([]);
                return;
            }
            setIsSearchingUsers(true);
            try {
                const res = await fetch(`/api/users/search?q=${encodeURIComponent(userSearchQuery)}`);
                const data = await res.json();
                setUserSearchResults(data.users || []);
            } catch (err) {
                console.error('Error searching users:', err);
            } finally {
                setIsSearchingUsers(false);
            }
        };

        const timer = setTimeout(searchUsers, 500);
        return () => clearTimeout(timer);
    }, [userSearchQuery]);

    const fetchPdfBlob = async () => {
        const directUrl = invoice?.documentos || invoice?.fp;
        if (directUrl && (directUrl.startsWith('http://') || directUrl.startsWith('https://')) && !directUrl.includes('sharepoint.com')) {
            try {
                const res = await fetch(directUrl);
                if (res.ok) {
                    return { blob: await res.blob(), filename: invoice?.documentInfo?.fileName || 'Factura.pdf' };
                }
                throw new Error("No se pudo descargar el archivo directo");
            } catch (err: any) {
                console.warn('Error fetching direct url (likely CORS), falling back to API proxy:', err);
            }
        }

        const fileName = invoice?.documentInfo?.fileName || 'Factura';
        const consecutivo = invoice?.consecutivo || invoice?.id || "";
        const proveedor = invoice?.proveedor || "";
        const nroFactura = invoice?.nroFactura || "";
        const desiredFileName = `RAD ${consecutivo} ${proveedor} ${nroFactura}`.replace(/\s+/g, ' ').trim() + '.pdf';
        
        const res = await fetch(`/api/externo/factura/${itemId}/download/${encodeURIComponent(desiredFileName)}?rawFile=${encodeURIComponent(fileName)}`);
        
        if (!res.ok) {
            const data = await res.json();
            throw new Error(data.error || "No se ha encontrado factura en PDF");
        }

        const contentDisposition = res.headers.get('Content-Disposition');
        let serverFileName = fileName;
        if (contentDisposition) {
            const filenameMatch = contentDisposition.match(/filename\*?=['"]?(?:UTF-\d['"]*)?([^;\r\n"']*)['"]?/i);
            if (filenameMatch && filenameMatch[1]) {
                serverFileName = decodeURIComponent(filenameMatch[1]);
            }
        }
        
        return { blob: await res.blob(), filename: serverFileName };
    };

    const handleDownload = async () => {
        try {
            setDownloadLoading(true);
            const { blob, filename } = await fetchPdfBlob();
            
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            let downloadName = filename;
            if (!downloadName.includes('.')) {
                downloadName = `${downloadName}.pdf`;
            }
            a.download = downloadName;
            document.body.appendChild(a);
            a.click();
            window.URL.revokeObjectURL(url);
            document.body.removeChild(a);
        } catch (err: any) {
            console.error('Download error:', err);
            alert(err.message || "Error al intentar descargar la factura");
        } finally {
            setDownloadLoading(false);
        }
    };

    const handlePreview = async () => {
        try {
            setPreviewError(null);
            setPreviewLoading(true);

            const directUrl = invoice?.documentos || invoice?.fp;
            if (directUrl && (directUrl.startsWith('http://') || directUrl.startsWith('https://')) && !directUrl.includes('sharepoint.com')) {
                setPreviewUrl(directUrl);
                return;
            }

            const fileName = invoice?.documentInfo?.fileName || 'Factura';
            const consecutivo = invoice?.consecutivo || invoice?.id || "";
            const proveedor = invoice?.proveedor || "";
            const nroFactura = invoice?.nroFactura || "";
            const desiredFileName = `RAD ${consecutivo} ${proveedor} ${nroFactura}`.replace(/\s+/g, ' ').trim() + '.pdf';
            
            const apiUrl = `/api/externo/factura/${itemId}/download/${encodeURIComponent(desiredFileName)}?rawFile=${encodeURIComponent(fileName)}`;
            
            const res = await fetch(apiUrl);
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.error || "No se ha encontrado factura en PDF");
            }
            
            setPreviewUrl(apiUrl);
        } catch (err: any) {
            console.error('Preview error:', err);
            setPreviewError(err.message || "No se pudo cargar la vista previa");
        } finally {
            setPreviewLoading(false);
        }
    };

    const fetchCatalogos = async () => {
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

    const extractValueFromPdf = async (id: string) => {
        try {
            setIsExtractingValue(true);
            const res = await fetch(`/api/externo/factura/${id}/extract-value`, { method: 'POST' });
            const extractData = await res.json();
            if (extractData.success && extractData.value > 0) {
                setEditableTotal(String(extractData.value));
                setDistribuciones([{ centroCostos: "", cuenta: "", valor: String(extractData.value) }]);
            }
        } catch (err) {
            console.error("Failed to auto-extract value:", err);
        } finally {
            setIsExtractingValue(false);
        }
    };

    const fetchInvoice = async () => {
        try {
            const res = await fetch(`/api/externo/factura/${itemId}`);
            const data = await res.json();

            if (data.error) throw new Error(data.error);
            setInvoice(data);
            setInitialResponsable(prev => prev === null ? (data.responsableActual || "") : prev);
            
            // Only load saved distributions if invoice was already processed/approved, otherwise always start with a single blank line
            const isProcessedStatus = data.aprobacionDoliente === 'Aprobado' || data.aprobacionDoliente === 'Rechazado';
            if (isProcessedStatus && data.distribuciones) {
                try {
                    const parsed = typeof data.distribuciones === 'string' 
                        ? JSON.parse(data.distribuciones) 
                        : data.distribuciones;
                    
                    // Normalize field names if they come from SharePoint format
                    const normalized = parsed.map((d: any) => ({
                        centroCostos: d.centroCosto || d.centroCostos || "",
                        cuenta: d.cuenta || "",
                        valor: d.valor || "0"
                    }));
                    if (normalized.length === 0) {
                        setDistribuciones([{ centroCostos: "", cuenta: "", valor: data.valorTotal || "" }]);
                    } else {
                        const totalActual = parseSafeFloat(data.valorTotal);
                        if (normalized.length === 1 && totalActual > 0) {
                            normalized[0].valor = data.valorTotal;
                        } else if (normalized.length > 1 && totalActual > 0) {
                            // Calculate sum of previous amounts
                            const sumPrev = normalized.reduce((acc: number, item: any) => acc + parseSafeFloat(item.valor), 0);
                            if (sumPrev > 0) {
                                // Scale each line proportionally
                                normalized.forEach((item: any) => {
                                    const ratio = parseSafeFloat(item.valor) / sumPrev;
                                    item.valor = Math.round(totalActual * ratio).toString();
                                });
                            } else {
                                // Equal split if previous values were 0
                                const equalVal = (totalActual / normalized.length).toFixed(2);
                                normalized.forEach((item: any) => { item.valor = equalVal; });
                            }
                        }
                        setDistribuciones(normalized);
                        const savedEntradas = parsed.flatMap((d: any) => normalizarEntradasMercancia(d?.entradasMercancia));
                        if (savedEntradas.length > 0) {
                            setEntradasMercancia(normalizarEntradasMercancia(savedEntradas));
                        }
                    }
                } catch (e) {
                    console.error("Error parsing distributions:", e);
                    setDistribuciones([{ centroCostos: "", cuenta: "", valor: data.valorTotal || "" }]);
                }
            } else {
                setDistribuciones([{ centroCostos: "", cuenta: "", valor: data.valorTotal || "" }]);
            }

            if (data.valorTotal) {
                const numericTotal = parseSafeFloat(data.valorTotal);
                if (numericTotal === 0) {
                    setEditableTotal("0");
                    extractValueFromPdf(itemId);
                } else {
                    setEditableTotal(data.valorTotal);
                }
            } else {
                setEditableTotal("0");
                extractValueFromPdf(itemId);
            }

            setObservaciones(data.observaciones || "");
            setInitialObservaciones(data.observaciones || "");

            if (data.anticipo) {
                setAnticipo(data.anticipo);
            }
        } catch (err: any) {
            setError(err.message || "No se pudo cargar la información de la factura");
        }
    };

    const checkSapBp = async (nit: string) => {
        try {
            setSapBpLoading(true);
            const res = await fetch('/api/externo/sap-check-bp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nit })
            });
            const data = await res.json();
            setSapBpFound(data.found);
        } catch (err) {
            console.error('Error checking SAP BP:', err);
            setSapBpFound(null);
        } finally {
            setSapBpLoading(false);
        }
    };

    const handleDownloadTemplate = () => {
        const wsData = [
            ["Centro de Costos", "Cuenta", "Valor"]
        ];
        
        // Agregar algunas filas vacías de ejemplo
        for (let i = 0; i < 5; i++) {
            wsData.push(["", "", ""]);
        }

        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet(wsData);

        // Adjust column widths
        ws['!cols'] = [{ wch: 30 }, { wch: 20 }, { wch: 15 }];
        
        XLSX.utils.book_append_sheet(wb, ws, "Plantilla");



        XLSX.writeFile(wb, `Plantilla_Distribucion_${invoice?.nroFactura || 'Factura'}.xlsx`);
    };

    const handleUploadTemplate = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setIsUploadingExcel(true);
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const bstr = evt.target?.result;
                const wb = XLSX.read(bstr, { type: 'binary' });
                
                // Asumimos que la plantilla está en la primera hoja
                const wsname = wb.SheetNames[0];
                const ws = wb.Sheets[wsname];
                
                const data = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
                
                // La primera fila son los encabezados, empezamos desde la segunda
                const nuevasDistribuciones = [];
                const ccNoEncontrados: string[] = [];
                if (!centrosCostosList || centrosCostosList.length === 0) {
                    alert("El catálogo de centros de costos aún no ha cargado. Espera unos segundos e intenta de nuevo.");
                    return;
                }
                for (let i = 1; i < data.length; i++) {
                    const row = data[i];
                    // Si la fila está completamente vacía, la ignoramos
                    if (!row || row.length === 0 || (!row[0] && !row[1] && !row[2])) continue;

                    let ccInput = row[0] ? String(row[0]).trim() : "";
                    
                    if (ccInput) {
                        // Buscar si el texto ingresado coincide exactamente con un código o con el nombre
                        const matched = centrosCostosList.find(c => 
                            (c.codigo && String(c.codigo).trim() === ccInput) || 
                            (c.Título && c.Título.toLowerCase() === ccInput.toLowerCase()) ||
                            // También por si acaso ingresó "1234 - Nombre" y queremos que coincida
                            (`${c.codigo ? c.codigo + ' - ' : ''}${c.Título}` === ccInput)
                        );

                        if (matched) {
                            ccInput = `${matched.codigo ? matched.codigo + ' - ' : ''}${matched.Título}`;
                        } else {
                            // No existe en el catálogo: no se carga, el usuario debe elegirlo del desplegable
                            ccNoEncontrados.push(ccInput);
                            ccInput = "";
                        }
                    }

                    nuevasDistribuciones.push({
                        centroCostos: ccInput,
                        cuenta: row[1] ? String(row[1]).trim() : "",
                        valor: row[2] ? String(row[2]).trim() : ""
                    });
                }

                if (nuevasDistribuciones.length > 0) {
                    setDistribuciones(nuevasDistribuciones);
                    if (ccNoEncontrados.length > 0) {
                        alert(`Se cargaron ${nuevasDistribuciones.length} filas, pero estos centros de costos NO existen en el catálogo y quedaron vacíos (selecciónalos manualmente):\n\n- ${Array.from(new Set(ccNoEncontrados)).join('\n- ')}`);
                    } else {
                        alert(`Se cargaron ${nuevasDistribuciones.length} filas desde el Excel.`);
                    }
                } else {
                    alert("No se encontraron datos válidos en el archivo Excel.");
                }
            } catch (err) {
                console.error("Error leyendo Excel:", err);
                alert("Error al leer el archivo Excel. Asegúrate de que sea el formato correcto.");
            } finally {
                setIsUploadingExcel(false);
                // Reset file input
                if (fileInputRef.current) fileInputRef.current.value = "";
            }
        };
        reader.readAsBinaryString(file);
    };

    const validateRejectionReason = (): string | null => {
        const validation = validarObservacionRechazo(observaciones, initialObservaciones);
        if (!validation.valid) {
            const msg = validation.error || "Debes ingresar el motivo del rechazo.";
            setObservacionesError(msg);
            setTimeout(() => {
                observacionesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                observacionesRef.current?.focus();
                observacionesRef.current?.select();
            }, 50);
            return msg;
        }
        setObservacionesError(null);
        return null;
    };

    const handleAction = async (action: 'Aprobado' | 'Rechazado') => {
        try {
            if (action === 'Rechazado') {
                const errorMsg = validateRejectionReason();
                if (errorMsg) {
                    alert(errorMsg);
                    return;
                }
            }

            // Validate distributions sum equals invoice total if approved
            if (action === 'Aprobado') {
                if (!anticipo) {
                    alert("Por favor, responde si la factura tiene anticipo o no antes de aprobar.");
                    return;
                }

                const invoiceTotal = parseSafeFloat(editableTotal);
                const distributionsTotal = distribuciones.reduce((sum, dist) => sum + parseSafeFloat(dist.valor), 0);
                
                if (distributionsTotal > invoiceTotal + 0.01) {
                    alert(`El total distribuido (${distributionsTotal}) no puede ser mayor al valor total de la factura (${invoiceTotal}).`);
                    return;
                }

                // Check for empty fields
                const hasEmpty = distribuciones.some(d => !d.centroCostos || !d.cuenta || !d.valor);
                if (hasEmpty) {
                    alert("Por favor, completa todos los campos de Centro de Costos, Cuenta y Valor para cada línea antes de aprobar.");
                    return;
                }

                // Validar que cada centro de costos exista en el catálogo
                const ccValidos = new Set(centrosCostosList.map((c: any) => `${c.codigo ? c.codigo + ' - ' : ''}${c.Título}`.trim().toLowerCase()));
                const ccInvalidos = distribuciones.filter(d => !ccValidos.has(String(d.centroCostos).trim().toLowerCase())).map(d => d.centroCostos);
                if (ccInvalidos.length > 0) {
                    alert(`Los siguientes centros de costos no existen en el catálogo. Selecciónalos del desplegable:\n\n- ${Array.from(new Set(ccInvalidos)).join('\n- ')}`);
                    return;
                }

                // Si seleccionó Cuenta Puente Proveedores (NAL o EXT), exigir al menos una Entrada de Mercancías (IR)
                if (tieneCuentaPuenteProveedores(distribuciones) && entradasMercancia.length === 0) {
                    const msg = "Debes seleccionar o ingresar al menos un número de Entrada de Mercancías (IR) cuando usas Cuenta Puente Proveedores.";
                    setEntradasError(msg);
                    setTimeout(() => {
                        entradasSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }, 50);
                    alert(msg);
                    return;
                }
                setEntradasError(null);

                // Alerta de confirmación si la cuenta elegida difiere del historial de los últimos 6 meses de este proveedor
                if (cuentasInusuales.length > 0) {
                    const histList = cuentasHistoricas.slice(0, 5).map((c) => `• ${c.nombre} (${c.count} veces)`).join('\n');
                    const confirmed = confirm(
                        `⚠️ ALERTA: Estás aprobando con una cuenta diferente al historial de este proveedor en los últimos 6 meses.\n\n` +
                        `Cuenta(s) seleccionada(s): ${cuentasInusuales.join(', ')}\n\n` +
                        `Cuenta(s) usadas en los últimos 6 meses:\n${histList}\n\n` +
                        `¿Confirmas que la cuenta seleccionada es correcta y deseas aprobar?`
                    );
                    if (!confirmed) {
                        return;
                    }
                }
            }

            setActionLoading(action);
            const res = await fetch('/api/externo/accion', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    itemId,
                    action,
                    observaciones,
                    distribuciones,
                    entradasMercancia: tieneCuentaPuenteProveedores(distribuciones) ? entradasMercancia : [],
                    anticipo,
                    valor: editableTotal,
                    nit: invoice?.nit,
                    nroFactura: invoice?.nroFactura
                })
            });
            let data: any = null;
            try {
                data = await res.json();
            } catch {
                if (!res.ok) {
                    throw new Error(`El servidor tardó en responder (${res.status}). Por favor, recarga la página para verificar si la acción se procesó.`);
                }
            }

            if (!data) {
                throw new Error("Respuesta inesperada del servidor. Por favor, recarga la página.");
            }

            if (data.error) throw new Error(data.error);

            if (res.ok) {
                const actionText = action === 'Aprobado' ? 'aprobada' : 'rechazada';
                
                if (action === 'Aprobado' && data.sap) {
                    if (data.sap.success && data.sap.autoPosted) {
                        setSuccessMessage(`Factura ${actionText} y contabilizada automáticamente en SAP (DocNum: ${data.sap.docNum || data.sap.invoiceId})`);
                    } else if (data.sap.success) {
                        setSuccessMessage(`Factura ${actionText} exitosamente y borrador creado en SAP (Borrador: ${data.sap.draftId})`);
                    } else {
                        setSuccessMessage(`Factura ${actionText} en SharePoint, pero error en SAP: ${data.sap.error}`);
                    }
                } else {
                    setSuccessMessage(`La factura ha sido ${actionText} exitosamente.`);
                }
            } else {
                alert(data.error || `Hubo un error al procesar la factura`);
            }
            // Refresh data to show new status
            fetchInvoice();

        } catch (err: any) {
            alert(err.message || "Error al procesar la acción");
        } finally {
            setActionLoading(null);
        }
    };

    const handleUpdateResponsible = async () => {
        if (!pendingResponsibleUser) return;
        
        try {
            setIsUpdatingResponsible(true);
            const res = await fetch('/api/sharepoint/update-responsible', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    itemId,
                    userEmail: pendingResponsibleUser.email,
                    userName: pendingResponsibleUser.name,
                    assignedByName: invoice?.responsableActual,
                    invoiceNumber: invoice?.nroFactura,
                    providerName: invoice?.proveedor
                })
            });

            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.error || 'Error al actualizar responsable');
            }

            setSuccessMessage(`Factura reasignada exitosamente a ${pendingResponsibleUser.name}`);
            setIsEditingResponsible(false);
            setPendingResponsibleUser(null);
            fetchInvoice();
        } catch (err: any) {
            alert(err.message || 'Error al reasignar responsable');
        } finally {
            setIsUpdatingResponsible(false);
        }
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6">
                <div className="text-center">
                    <Loader2 className="h-10 w-10 text-[#254153] animate-spin mx-auto mb-4" />
                    <p className="text-gray-500 font-medium">Cargando detalles de la factura...</p>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-6">
                <div className="max-w-md w-full bg-white p-8 rounded-3xl shadow-xl border border-red-100 text-center">
                    <div className="bg-red-50 h-16 w-16 rounded-full flex items-center justify-center mx-auto mb-6">
                        <AlertCircle className="h-8 w-8 text-red-500" />
                    </div>
                    <h1 className="text-2xl font-bold text-gray-900 mb-2">Error de Acceso</h1>
                    <p className="text-gray-500 mb-8">{error}</p>
                    <Button variant="outline" className="w-full" onClick={() => window.location.reload()}>
                        Reintentar
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-[#f8fafc] p-4 md:p-8">
            <AnimatePresence mode="wait">
                {successMessage ? (
                    <div className="flex items-center justify-center min-h-[80vh]">
                        <motion.div
                            initial={{ opacity: 0, scale: 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.9 }}
                            className="max-w-md w-full bg-white p-10 rounded-[32px] shadow-2xl border border-green-100 text-center"
                        >
                            <div className="bg-green-50 h-20 w-20 rounded-full flex items-center justify-center mx-auto mb-8">
                                <CheckCircle2 className="h-10 w-10 text-green-500" />
                            </div>
                            <h2 className="text-3xl font-bold text-gray-900 mb-4">¡Listo!</h2>
                            <p className="text-gray-600 mb-10 text-lg">{successMessage}</p>
                            
                            <div className="flex flex-col gap-4">
                                <Button 
                                    onClick={() => window.location.href = `/externo/pendientes?responsable=${encodeURIComponent(initialResponsable || invoice?.responsableActual || "")}`}
                                    className="w-full h-16 bg-[#254153] hover:bg-[#1a2e3b] text-white font-black text-sm rounded-2xl shadow-xl shadow-[#254153]/20 flex items-center justify-center gap-2 group transition-all"
                                >
                                    <span>Ver pendientes por aprobar</span>
                                    <ChevronRight className="h-4 w-4 transform group-hover:translate-x-1 transition-all" />
                                </Button>
                                
                                <div className="text-sm text-gray-400 mt-4">
                                    Si ya no tienes más facturas por gestionar, puedes cerrar esta pestaña.
                                </div>
                            </div>
                        </motion.div>
                    </div>
                ) : (
                    <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="max-w-[1600px] mx-auto w-full"
                    >
                        {/* Header */}
                        <div className="flex flex-col md:flex-row md:items-center gap-4 mb-8 px-2">
                            <div className="flex items-center gap-3">
                                <div className="bg-[#254153] p-2.5 rounded-2xl">
                                    <FileText className="h-6 w-6 text-white" />
                                </div>
                                <div>
                                    <h1 className="text-2xl font-bold text-[#254153]">Revisión de Factura</h1>
                                    <p className="text-gray-500 text-sm">Portal externo de aprobación</p>
                                </div>
                            </div>
                            <div className="md:ml-auto flex items-center gap-3">
                                <Button
                                    onClick={() => window.location.href = `/externo/pendientes?responsable=${encodeURIComponent(initialResponsable || invoice?.responsableActual || "")}`}
                                    className="flex items-center justify-center gap-2 px-6 py-3 bg-white border-2 border-[#254153]/10 rounded-2xl text-[#254153] text-sm font-bold hover:bg-gray-50 transition-all shadow-sm group"
                                >
                                    <Home className="h-4 w-4" />
                                    Inicio
                                </Button>
                                <Button
                                    onClick={handleDownload}
                                    disabled={downloadLoading}
                                    className="flex items-center justify-center gap-2 px-6 py-3 bg-[#254153]/5 border-2 border-[#254153]/10 rounded-2xl text-[#254153] text-sm font-bold hover:bg-[#254153] hover:text-white transition-all shadow-sm group"
                                >
                                    {downloadLoading ? (
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                    ) : (
                                        <Download className="h-4 w-4" />
                                    )}
                                    {downloadLoading ? "Buscando..." : `Descargar Factura ${invoice?.nroFactura ? `#${invoice.nroFactura}` : ""}`}
                                </Button>
                            </div>
                        </div>

                        {/* Layout Grid */}
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                            
                            {/* Left Column: Data and Forms */}
                            <div className="lg:col-span-5 space-y-8">
                                {/* Main Info Card */}
                                <div className="bg-white rounded-[32px] shadow-xl border border-gray-100 overflow-hidden">
                                    {/* Status Banner */}
                                    <div className={`px-8 py-4 ${invoice?.aprobacionDoliente === 'Aprobado' ? 'bg-green-50 text-green-700' :
                                        invoice?.aprobacionDoliente === 'Rechazado' ? 'bg-red-50 text-red-700' :
                                            'bg-[#254153]/5 text-[#254153]'
                                        } text-sm font-bold flex items-center justify-between`}>
                                        <div className="flex items-center gap-2">
                                            <div className={`h-2 w-2 rounded-full ${invoice?.aprobacionDoliente === 'Aprobado' ? 'bg-green-500' :
                                                invoice?.aprobacionDoliente === 'Rechazado' ? 'bg-red-500' :
                                                    'bg-[#254153] animate-pulse'
                                                }`} />
                                            {invoice?.aprobacionDoliente === 'Aprobado' ? (invoice?.observaciones?.toLowerCase().includes('automática') ? 'APROBADA AUTOMÁTICAMENTE POR REGLA' : 'APROBADA ANTERIORMENTE') :
                                                invoice?.aprobacionDoliente === 'Rechazado' ? 'RECHAZADA ANTERIORMENTE' :
                                                    'PENDIENTE DE TU ACCIÓN'}
                                        </div>
                                        <div className="flex items-center gap-4">
                                            {(!invoice?.aprobacionDoliente || invoice.aprobacionDoliente === 'Pendiente' || invoice.aprobacionDoliente === 'Por Aprobar') && !isEditingResponsible && (
                                                <button 
                                                    onClick={() => setIsEditingResponsible(true)}
                                                    className="bg-white hover:bg-[#254153] hover:text-white px-5 py-2.5 rounded-xl border-2 border-[#254153]/10 text-xs font-black uppercase transition-all shadow-sm active:scale-95 flex items-center gap-2"
                                                >
                                                    <User className="h-4 w-4" />
                                                    Reasignar Factura
                                                </button>
                                            )}
                                            <span className="opacity-60 text-xs">#{invoice?.id}</span>
                                        </div>
                                    </div>

                                    {/* Reassignment Search Overlay */}
                                    <AnimatePresence>
                                        {isEditingResponsible && (
                                            <motion.div
                                                initial={{ height: 0, opacity: 0 }}
                                                animate={{ height: 'auto', opacity: 1 }}
                                                exit={{ height: 0, opacity: 0 }}
                                                className="bg-[#244153] text-white overflow-hidden"
                                            >
                                                <div className="p-8 space-y-4">
                                                    <div className="flex items-center justify-between">
                                                        <h3 className="text-sm font-black uppercase tracking-widest">Reasignar Responsable</h3>
                                                        <button onClick={() => setIsEditingResponsible(false)} className="opacity-60 hover:opacity-100 transition-all">
                                                            <X className="h-5 w-5" />
                                                        </button>
                                                    </div>
                                                    
                                                    <div className="relative">
                                                        <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                                                            {isSearchingUsers ? (
                                                                <Loader2 className="h-4 w-4 animate-spin text-white/40" />
                                                            ) : (
                                                                <User className="h-4 w-4 text-white/40" />
                                                            )}
                                                        </div>
                                                        <input 
                                                            type="text"
                                                            placeholder="Escribe el nombre del nuevo responsable..."
                                                            className="w-full bg-white/10 border border-white/20 rounded-2xl py-3.5 pl-11 pr-4 text-sm font-bold placeholder:text-white/30 outline-none focus:bg-white/20 focus:border-white/40 transition-all"
                                                            value={userSearchQuery}
                                                            onChange={(e) => setUserSearchQuery(e.target.value)}
                                                            autoFocus
                                                        />
                                                    </div>

                                                    {userSearchResults.length > 0 && (
                                                        <div className="bg-white/10 rounded-[20px] border border-white/10 divide-y divide-white/10 max-h-[250px] overflow-y-auto">
                                                            {userSearchResults.map((user) => (
                                                                <button
                                                                    key={user.id}
                                                                    onClick={() => {
                                                                        setPendingResponsibleUser(user);
                                                                        setUserSearchQuery("");
                                                                        setUserSearchResults([]);
                                                                    }}
                                                                    className="w-full px-5 py-3 text-left hover:bg-white/10 transition-all flex items-center justify-between group"
                                                                >
                                                                    <div>
                                                                        <p className="text-sm font-bold">{user.name}</p>
                                                                        <p className="text-[10px] text-white/40 font-medium">{user.email}</p>
                                                                    </div>
                                                                    <div className="h-6 w-6 rounded-full bg-white/10 flex items-center justify-center group-hover:bg-[#4ade80] group-hover:text-white transition-all">
                                                                        <Plus className="h-3 w-3" />
                                                                    </div>
                                                                </button>
                                                            ))}
                                                        </div>
                                                    )}

                                                    {pendingResponsibleUser && (
                                                        <motion.div 
                                                            initial={{ opacity: 0, y: 10 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                            className="bg-white/10 p-4 rounded-2xl border-2 border-[#4ade80]/40 flex items-center justify-between"
                                                        >
                                                            <div className="flex items-center gap-3">
                                                                <div className="h-10 w-10 rounded-full bg-[#4ade80]/20 flex items-center justify-center border border-[#4ade80]/40">
                                                                    <User className="h-5 w-5 text-[#4ade80]" />
                                                                </div>
                                                                <div>
                                                                    <p className="text-xs font-black uppercase text-[#4ade80] tracking-wider mb-0.5">Nuevo Responsable</p>
                                                                    <p className="text-sm font-bold">{pendingResponsibleUser.name}</p>
                                                                </div>
                                                            </div>
                                                            <div className="flex items-center gap-2">
                                                                <button 
                                                                    onClick={() => setPendingResponsibleUser(null)}
                                                                    className="px-4 py-2 rounded-xl text-xs font-bold hover:bg-white/10 transition-all"
                                                                >
                                                                    Cancelar
                                                                </button>
                                                                <Button 
                                                                    onClick={handleUpdateResponsible}
                                                                    disabled={isUpdatingResponsible}
                                                                    className="bg-[#4ade80] hover:bg-[#22c55e] text-[#1a2e3b] font-black text-xs px-6 rounded-xl h-10 shadow-lg shadow-[#4ade80]/20"
                                                                >
                                                                    {isUpdatingResponsible ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirmar Cambio"}
                                                                </Button>
                                                            </div>
                                                        </motion.div>
                                                    )}
                                                </div>
                                            </motion.div>
                                        )}
                                    </AnimatePresence>

                                    <div className="p-8 space-y-10">
                                        {/* Info Grid */}
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                            <div className="space-y-1.5">
                                                <div className="flex items-center gap-2 text-gray-400 mb-1">
                                                    <Building2 className="h-4 w-4" />
                                                    <span className="text-[10px] font-black uppercase tracking-wider">Proveedor</span>
                                                </div>
                                                <p className="text-lg font-bold text-gray-900 leading-tight">{invoice?.proveedor}</p>
                                                <p className="text-xs text-gray-500">NIT: {invoice?.nit}</p>
                                            </div>

                                            <div className="space-y-1.5">
                                                <div className="flex items-center gap-2 text-gray-400 mb-1">
                                                    <DollarSign className="h-4 w-4" />
                                                    <span className="text-[10px] font-black uppercase tracking-wider">Valor Total</span>
                                                    {isExtractingValue && (
                                                        <span className="text-[10px] text-blue-500 font-bold flex items-center gap-1 animate-pulse ml-2">
                                                            <Loader2 className="h-3 w-3 animate-spin" /> Extrayendo del PDF...
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="relative group">
                                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none z-10">
                                                        <span className="text-gray-400 font-bold">$</span>
                                                    </div>
                                                    <input 
                                                        type="text"
                                                        value={editableTotal}
                                                        onChange={(e) => setEditableTotal(e.target.value)}
                                                        className="text-2xl font-black text-[#254153] bg-[#254153]/5 border-2 border-transparent focus:border-[#254153]/20 focus:bg-white rounded-2xl py-2 pl-8 pr-4 w-full outline-none transition-all hover:bg-[#254153]/10"
                                                        placeholder="0.00"
                                                    />
                                                </div>
                                            </div>

                                            <div className="space-y-1.5">
                                                <div className="flex items-center gap-2 text-gray-400 mb-1">
                                                    <Hash className="h-4 w-4" />
                                                    <span className="text-[10px] font-black uppercase tracking-wider">Factura</span>
                                                </div>
                                                <p className="text-base font-bold text-gray-800">{invoice?.nroFactura}</p>
                                            </div>

                                            <div className="space-y-1.5">
                                                <div className="flex items-center gap-2 text-gray-400 mb-1">
                                                    <User className="h-4 w-4" />
                                                    <span className="text-[10px] font-black uppercase tracking-wider">Responsable</span>
                                                </div>
                                                <p className="text-base font-bold text-gray-800">{invoice?.responsableActual || "No asignado"}</p>
                                            </div>

                                            <div className="space-y-1.5">
                                                <div className="flex items-center gap-2 text-gray-400 mb-1">
                                                    <Calendar className="h-4 w-4" />
                                                    <span className="text-[10px] font-black uppercase tracking-wider">Fecha</span>
                                                </div>
                                                <p className="text-base font-bold text-gray-800">
                                                    {invoice?.fechaRegistro ? new Date(invoice.fechaRegistro).toLocaleDateString('es-CO', {
                                                        day: 'numeric',
                                                        month: 'short',
                                                        year: 'numeric'
                                                    }) : 'N/A'}
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                {normalizeManualAttachments(invoice?.adjuntosUrl).length > 0 && (
                                    <div className="bg-white rounded-[32px] shadow-xl border border-gray-100 p-8 space-y-4">
                                        <div className="flex items-center justify-between gap-3">
                                            <div>
                                                <h3 className="text-sm font-black text-[#254153] uppercase tracking-wider">Adjuntos de la factura</h3>
                                                <p className="text-xs font-bold text-gray-400 mt-1">Archivos cargados por contabilidad</p>
                                            </div>
                                            <Download className="h-5 w-5 text-[#254153]" />
                                        </div>
                                        <div className="space-y-2">
                                            {normalizeManualAttachments(invoice?.adjuntosUrl).map((attachment) => (
                                                <a
                                                    key={attachment.path || attachment.url}
                                                    href={attachment.url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="flex items-center gap-3 rounded-2xl border border-gray-100 bg-gray-50 px-4 py-3 text-sm font-bold text-[#254153] hover:bg-[#254153]/5 transition-colors"
                                                >
                                                    <FileText className="h-5 w-5 text-blue-500 shrink-0" />
                                                    <span className="truncate flex-1">{attachment.name}</span>
                                                    <Download className="h-4 w-4 text-gray-400 shrink-0" />
                                                </a>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* Form and Actions */}
                                <div className="bg-white rounded-[32px] shadow-xl border border-gray-100 p-8 md:p-10">
                                        <div className="space-y-8">
                                            <div className="space-y-4">
                                                <label className="text-sm font-bold text-[#254153]">¿Tiene anticipo o no la factura?</label>
                                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-3 gap-3">
                                                    {[
                                                        { id: 'con-anticipo', label: 'Con anticipo', value: 'Con anticipo' },
                                                        { id: 'sin-anticipo', label: 'Sin anticipo', value: 'Sin anticipo' },
                                                        { id: 'con-tarjeta', label: 'Compra con tarjeta', value: 'Compra con tarjeta' }
                                                    ].map((opt) => (
                                                            <label
                                                                key={opt.id}
                                                                className={`flex items-center justify-center p-3.5 rounded-2xl border-2 transition-all ${
                                                                    anticipo === opt.value
                                                                        ? 'border-[#254153] bg-[#254153]/5 text-[#254153]'
                                                                        : 'border-gray-50 bg-gray-50/30 text-gray-500'
                                                                } ${isReadOnly ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:border-gray-200'}`}
                                                            >
                                                                <input
                                                                    type="radio"
                                                                    name="anticipo"
                                                                    value={opt.value}
                                                                    checked={anticipo === opt.value}
                                                                    onChange={(e) => setAnticipo(e.target.value)}
                                                                    className="sr-only"
                                                                    disabled={!!actionLoading || isReadOnly}
                                                                />
                                                                <span className="text-xs font-bold text-center leading-tight">{opt.label}</span>
                                                            </label>
                                                    ))}
                                                </div>
                                            </div>

                                            <div className="space-y-3">
                                                <div className="flex items-center justify-between gap-2">
                                                    <label className="text-sm font-bold text-[#254153]">Observaciones</label>
                                                    {!isReadOnly && observaciones.trim() !== "" && esObservacionPorDefecto(observaciones, initialObservaciones) && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setObservaciones("");
                                                                setObservacionesError(null);
                                                                observacionesRef.current?.focus();
                                                            }}
                                                            className="text-xs font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-lg transition-colors"
                                                        >
                                                            Limpiar texto por defecto
                                                        </button>
                                                    )}
                                                </div>
                                                <textarea
                                                    ref={observacionesRef}
                                                    value={observaciones}
                                                    onChange={(e) => {
                                                        setObservaciones(e.target.value);
                                                        if (observacionesError) setObservacionesError(null);
                                                    }}
                                                    className={`w-full rounded-2xl border p-5 focus:ring-4 outline-none transition-all resize-none h-28 text-sm text-gray-700 placeholder-gray-400 ${
                                                        observacionesError
                                                            ? 'border-red-400 bg-red-50/30 focus:ring-red-500/15 focus:border-red-500'
                                                            : 'border-gray-200 focus:ring-[#254153]/10 focus:border-[#254153]'
                                                    }`}
                                                    placeholder="Añade observaciones (obligatorio cambiar el texto por defecto y explicar el motivo si vas a rechazar)..."
                                                    disabled={!!actionLoading || isReadOnly}
                                                />
                                                {observacionesError ? (
                                                    <p className="text-xs font-bold text-red-600 flex items-center gap-1.5">
                                                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                                        {observacionesError}
                                                    </p>
                                                ) : (!isReadOnly && observaciones.trim() !== "" && esObservacionPorDefecto(observaciones, initialObservaciones) && (
                                                    <p className="text-[11px] font-medium text-amber-700">
                                                        Nota: Para rechazar debes borrar este mensaje automático y escribir el motivo del rechazo.
                                                    </p>
                                                ))}
                                            </div>

                                            <div className="space-y-5">
                                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                                    <label className="text-sm font-bold text-[#254153]">Distribución Contable</label>
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        {!isReadOnly && (
                                                            <>
                                                                <Button 
                                                                    variant="outline" 
                                                                    onClick={handleDownloadTemplate}
                                                                    className="h-9 py-0 px-3 text-xs font-bold border-[#254153]/10 text-[#254153] hover:bg-gray-50 transition-all"
                                                                    disabled={!!actionLoading}
                                                                >
                                                                    <Download className="h-3.5 w-3.5 mr-1.5" /> Descargar Plantilla
                                                                </Button>
                                                                
                                                                <input 
                                                                    type="file" 
                                                                    ref={fileInputRef} 
                                                                    onChange={handleUploadTemplate} 
                                                                    accept=".xlsx, .xls" 
                                                                    className="hidden" 
                                                                />
                                                                <Button 
                                                                    variant="outline" 
                                                                    onClick={() => fileInputRef.current?.click()}
                                                                    className="h-9 py-0 px-3 text-xs font-bold border-[#254153]/10 text-[#254153] hover:bg-gray-50 transition-all"
                                                                    disabled={!!actionLoading || isUploadingExcel}
                                                                >
                                                                    {isUploadingExcel ? (
                                                                        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                                                    ) : (
                                                                        <Upload className="h-3.5 w-3.5 mr-1.5" />
                                                                    )} 
                                                                    Cargar Plantilla
                                                                </Button>

                                                                <Button 
                                                                    variant="outline" 
                                                                    onClick={() => {
                                                                        const totalInvoice = parseFloat(invoice?.valorTotal || "0");
                                                                        const currentDistTotal = distribuciones.reduce((s, d) => s + (parseFloat(d.valor) || 0), 0);
                                                                        const remaining = Math.max(0, totalInvoice - currentDistTotal);
                                                                        setDistribuciones([...distribuciones, { centroCostos: '', cuenta: '', valor: remaining > 0 ? remaining.toString() : '' }]);
                                                                    }}
                                                                    className="h-9 py-0 px-4 text-xs font-bold border-[#254153]/10 text-[#254153] bg-[#254153]/5 hover:bg-[#254153] hover:text-white rounded-xl transition-all"
                                                                    disabled={!!actionLoading}
                                                                >
                                                                    <Plus className="h-4 w-4 mr-1" /> Agregar Fila
                                                                </Button>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="space-y-4">
                                                    {distribuciones.map((distribucion, index) => (
                                                        <div key={index} className="space-y-3 p-5 bg-gray-50 rounded-2xl border border-gray-100 relative group transition-all hover:bg-white hover:shadow-md">
                                                            {distribuciones.length > 1 && !isReadOnly && (
                                                                <button 
                                                                    onClick={() => setDistribuciones(distribuciones.filter((_, i) => i !== index))}
                                                                    className="absolute -top-3 -right-3 h-8 w-8 bg-white border border-red-100 text-red-500 rounded-full flex items-center justify-center hover:bg-red-500 hover:text-white transition-all shadow-md z-10"
                                                                    disabled={!!actionLoading}
                                                                >
                                                                    <Trash2 className="h-4 w-4" />
                                                                </button>
                                                            )}
                                                            
                                                            <div className="grid grid-cols-1 gap-4">
                                                                <div className="space-y-1.5">
                                                                    <label className="text-[10px] font-black uppercase text-gray-500 tracking-wider">Centro Costos</label>
                                                                     <SearchableSelect
                                                                        options={(() => {
                                                                            const uniqueMap = new Map();
                                                                            centrosCostosList.forEach((c: any) => {
                                                                                const label = `${c.codigo ? c.codigo + ' - ' : ''}${c.Título}`;
                                                                                if (!uniqueMap.has(label)) {
                                                                                    uniqueMap.set(label, { value: label, label });
                                                                                }
                                                                            });
                                                                            return Array.from(uniqueMap.values());
                                                                        })()}
                                                                        value={distribucion.centroCostos}
                                                                        onChange={(val) => {
                                                                            const newDist = [...distribuciones];
                                                                            newDist[index].centroCostos = val;
                                                                            newDist[index].cuenta = "";
                                                                            setDistribuciones(newDist);
                                                                        }}
                                                                        placeholder="Selecciona CC..."
                                                                        disabled={!!actionLoading || isReadOnly}
                                                                    />
                                                                </div>

                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                                                    <div className="space-y-1.5">
                                                                        <label className="text-[10px] font-black uppercase text-gray-500 tracking-wider">Cuenta</label>
                                                                        <SearchableSelect
                                                                            options={(() => {
                                                                                const isNoAplica = distribucion.centroCostos?.toLowerCase().includes("no aplica");
                                                                                
                                                                                if (isNoAplica) {
                                                                                    // Mostrar cuentas permitidas para No aplica
                                                                                    return cuentasList
                                                                                        .filter((c: any) => 
                                                                                            c.Título?.startsWith("0") || 
                                                                                            c.Título?.startsWith("22") ||
                                                                                            c.Título?.startsWith("1465") ||
                                                                                            c.Título?.startsWith("740105") ||
                                                                                            c.Título?.startsWith("530515") ||
                                                                                            c.Título?.startsWith("1105") ||
                                                                                            c.Título?.startsWith("14350520")
                                                                                        )
                                                                                        .map((c: any) => ({
                                                                                            value: c.Título,
                                                                                            label: c.Título
                                                                                        }));
                                                                                }

                                                                                const selectedCC = centrosCostosList.find(c => `${c.codigo ? c.codigo + ' - ' : ''}${c.Título}` === distribucion.centroCostos);
                                                                                const prefix = selectedCC?.cuentas_asociadas?.toString();
                                                                                const isGV = distribucion.centroCostos?.toUpperCase().startsWith("GV");
                                                                                const filtered = prefix 
                                                                                    ? cuentasList.filter(c => c.Título?.startsWith(prefix) || (isGV && c.Título?.startsWith("26059510")))
                                                                                    : cuentasList;
                                                                                
                                                                                return filtered.map((c: any) => ({
                                                                                    value: c.Título,
                                                                                    label: c.Título
                                                                                }));
                                                                            })()}
                                                                            value={distribucion.cuenta}
                                                                            onChange={(val) => {
                                                                                const newDist = [...distribuciones];
                                                                                newDist[index].cuenta = val;
                                                                                setDistribuciones(newDist);
                                                                            }}
                                                                            placeholder="Selecciona Cuenta..."
                                                                            disabled={!!actionLoading || !distribucion.centroCostos || isReadOnly}
                                                                        />
                                                                    </div>

                                                                    <div className="space-y-1.5">
                                                                        <label className="text-[10px] font-black uppercase text-gray-500 tracking-wider">Valor a Pagar</label>
                                                                        <div className="relative">
                                                                            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                                                                                <DollarSign className="h-4 w-4 text-[#254153]" />
                                                                            </div>
                                                                            <input
                                                                                type="number"
                                                                                value={distribucion.valor}
                                                                                onChange={(e) => {
                                                                                    const newValue = e.target.value;
                                                                                    const newDist = [...distribuciones];
                                                                                    newDist[index].valor = newValue;


                                                                                    setDistribuciones(newDist);
                                                                                }}
                                                                                className="w-full rounded-xl border border-gray-200 pl-9 pr-12 py-2.5 text-sm text-gray-900 font-bold outline-none focus:border-[#254153] focus:ring-2 focus:ring-[#254153]/10 bg-white"
                                                                                disabled={!!actionLoading || isReadOnly}
                                                                            />
                                                                            {(!isReadOnly) && (
                                                                                <button
                                                                                    onClick={() => {
                                                                                        const totalInvoice = parseSafeFloat(editableTotal);
                                                                                        const otherDistTotal = distribuciones.reduce((s, d, i) => i === index ? s : s + parseSafeFloat(d.valor), 0);
                                                                                        const remaining = Math.max(0, totalInvoice - otherDistTotal);
                                                                                        const newDist = [...distribuciones];
                                                                                        newDist[index].valor = remaining.toString();
                                                                                        setDistribuciones(newDist);
                                                                                    }}
                                                                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-black uppercase text-[#254153] bg-[#254153]/5 px-2 py-1 rounded-lg hover:bg-[#254153] hover:text-white transition-all"
                                                                                    disabled={!!actionLoading}
                                                                                    title="Completar el valor restante de la factura"
                                                                                >
                                                                                    Fin
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>

                                                <AnimatePresence>
                                                    {cuentasInusuales.length > 0 && (
                                                        <motion.div
                                                            initial={{ opacity: 0, y: -6 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                            exit={{ opacity: 0, y: -6 }}
                                                            className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 flex items-start gap-3 shadow-sm"
                                                        >
                                                            <div className="h-9 w-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
                                                                <AlertTriangle className="h-5 w-5" />
                                                            </div>
                                                            <div className="text-xs text-amber-900 space-y-1.5">
                                                                <p className="font-black text-sm text-amber-950">
                                                                    Cuenta diferente al historial de este proveedor (últimos 6 meses)
                                                                </p>
                                                                <p className="font-medium leading-relaxed">
                                                                    Estás asignando <span className="font-black">{cuentasInusuales.join(", ")}</span>, pero en las últimas <span className="font-bold">{totalFacturasHistoricas}</span> aprobaciones de este proveedor solo se ha usado:
                                                                </p>
                                                                <div className="flex flex-wrap gap-1.5 pt-0.5">
                                                                    {cuentasHistoricas.slice(0, 6).map((c) => (
                                                                        <span
                                                                            key={c.codigo}
                                                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-amber-200 text-[11px] font-bold text-[#254153]"
                                                                        >
                                                                            {c.nombre}
                                                                            <span className="text-[10px] font-black text-amber-700">({c.count})</span>
                                                                        </span>
                                                                    ))}
                                                                </div>
                                                                <p className="text-[11px] text-amber-800 font-semibold">
                                                                    Verifica si esta cuenta nueva es correcta antes de aprobar.
                                                                </p>
                                                            </div>
                                                        </motion.div>
                                                    )}
                                                </AnimatePresence>

                                                <AnimatePresence>
                                                    {requiereEntradaMercancia && (
                                                        <motion.div
                                                            ref={entradasSectionRef}
                                                            initial={{ opacity: 0, y: -8 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                            exit={{ opacity: 0, y: -8 }}
                                                            className={`p-5 rounded-2xl border-2 space-y-4 transition-all ${
                                                                entradasError
                                                                    ? 'bg-red-50/40 border-red-300'
                                                                    : 'bg-blue-50/40 border-blue-200/80'
                                                            }`}
                                                        >
                                                            <div className="flex flex-wrap items-start justify-between gap-3">
                                                                <div className="flex items-start gap-2.5">
                                                                    <div className="h-9 w-9 rounded-xl bg-[#254153] text-white flex items-center justify-center shrink-0 mt-0.5">
                                                                        <Package className="h-4 w-4" />
                                                                    </div>
                                                                    <div>
                                                                        <div className="flex items-center gap-2 flex-wrap">
                                                                            <h4 className="text-sm font-black text-[#254153]">
                                                                                Entrada de Mercancías (IR)
                                                                            </h4>
                                                                            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                                                                                Obligatorio
                                                                            </span>
                                                                        </div>
                                                                        <p className="text-xs text-gray-600 font-medium mt-0.5">
                                                                            Selecciona la(s) entrada(s) de mercancías abierta(s) en SAP o ingresa el número de IR.
                                                                        </p>
                                                                    </div>
                                                                </div>
                                                                {!isReadOnly && invoice?.nit && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => fetchSapEntradas(invoice.nit)}
                                                                        disabled={sapEntradasLoading}
                                                                        className="h-8 px-3 rounded-xl bg-white border border-blue-200 text-[#254153] hover:bg-blue-50 text-xs font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                                                                    >
                                                                        <RefreshCw className={`h-3.5 w-3.5 ${sapEntradasLoading ? 'animate-spin' : ''}`} />
                                                                        Actualizar SAP
                                                                    </button>
                                                                )}
                                                            </div>

                                                            {/* Entradas seleccionadas */}
                                                            {entradasMercancia.length > 0 && (
                                                                <div className="flex flex-wrap gap-2">
                                                                    {entradasMercancia.map((ent) => (
                                                                        <div
                                                                            key={ent.docNum}
                                                                            className="inline-flex items-center gap-2 bg-[#254153] text-white px-3 py-1.5 rounded-xl text-xs font-bold shadow-xs"
                                                                        >
                                                                            <span>IR {ent.docNum}</span>
                                                                            {ent.docTotal !== undefined && ent.docTotal > 0 && (
                                                                                <span className="text-blue-200 font-semibold">
                                                                                    ({new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(ent.docTotal)})
                                                                                </span>
                                                                            )}
                                                                            {ent.manual && (
                                                                                <span className="text-[10px] bg-white/15 px-1.5 py-0.5 rounded-md">Manual</span>
                                                                            )}
                                                                            {!isReadOnly && (
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() => setEntradasMercancia(prev => prev.filter(e => e.docNum !== ent.docNum))}
                                                                                    className="hover:text-rose-300 transition-colors ml-0.5"
                                                                                    title="Quitar IR"
                                                                                >
                                                                                    <X className="h-3.5 w-3.5" />
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            )}

                                                            {/* Selector en vivo de entradas abiertas en SAP */}
                                                            {!isReadOnly && (
                                                                <div className="space-y-3">
                                                                    {sapEntradasLoading ? (
                                                                        <div className="flex items-center gap-2 text-xs font-bold text-[#254153] bg-white p-3.5 rounded-xl border border-blue-100">
                                                                            <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                                                                            Consultando entradas de mercancías abiertas en SAP para este proveedor...
                                                                        </div>
                                                                    ) : sapEntradasError ? (
                                                                        <div className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 p-3 rounded-xl">
                                                                            {sapEntradasError} Puedes ingresar el número de IR manualmente abajo.
                                                                        </div>
                                                                    ) : sapEntradasList.length > 0 ? (
                                                                        <div className="space-y-2">
                                                                            <div className="relative">
                                                                                <Search className="h-3.5 w-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                                                                <input
                                                                                    type="text"
                                                                                    value={irSearchQuery}
                                                                                    onChange={(e) => setIrSearchQuery(e.target.value)}
                                                                                    placeholder="Buscar por número IR, referencia de factura o comentario..."
                                                                                    className="w-full pl-9 pr-3 py-2 bg-white border border-gray-200 rounded-xl text-xs font-medium text-gray-800 focus:outline-none focus:border-[#254153] focus:ring-2 focus:ring-[#254153]/10"
                                                                                />
                                                                            </div>
                                                                            <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
                                                                                {sapEntradasList
                                                                                    .filter((ent) => {
                                                                                        if (!irSearchQuery.trim()) return true;
                                                                                        const q = irSearchQuery.toLowerCase();
                                                                                        return (
                                                                                            ent.docNum.toLowerCase().includes(q) ||
                                                                                            (ent.numAtCard || '').toLowerCase().includes(q) ||
                                                                                            (ent.comments || '').toLowerCase().includes(q)
                                                                                        );
                                                                                    })
                                                                                    .map((ent) => {
                                                                                        const isSelected = entradasMercancia.some(e => e.docNum === ent.docNum);
                                                                                        const cleanInvNum = String(invoice?.nroFactura || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
                                                                                        const cleanRef = String(ent.numAtCard || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
                                                                                        const matchesInvoice = Boolean(cleanInvNum && cleanRef && (cleanRef === cleanInvNum || cleanRef.includes(cleanInvNum) || cleanInvNum.includes(cleanRef)));
                                                                                        return (
                                                                                            <button
                                                                                                key={ent.docNum}
                                                                                                type="button"
                                                                                                onClick={() => {
                                                                                                    setEntradasError(null);
                                                                                                    setEntradasMercancia(prev =>
                                                                                                        isSelected
                                                                                                            ? prev.filter(e => e.docNum !== ent.docNum)
                                                                                                            : [...prev, ent]
                                                                                                    );
                                                                                                }}
                                                                                                className={`w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between gap-3 ${
                                                                                                    isSelected
                                                                                                        ? 'bg-[#254153]/10 border-[#254153] shadow-xs'
                                                                                                        : 'bg-white border-gray-200 hover:border-blue-300 hover:bg-blue-50/30'
                                                                                                }`}
                                                                                            >
                                                                                                <div className="min-w-0 flex-1">
                                                                                                    <div className="flex items-center gap-2 flex-wrap">
                                                                                                        <span className="text-xs font-black text-[#254153]">IR {ent.docNum}</span>
                                                                                                        {ent.numAtCard && (
                                                                                                            <span className="text-[11px] font-bold text-gray-600">
                                                                                                                Ref: {ent.numAtCard}
                                                                                                            </span>
                                                                                                        )}
                                                                                                        {matchesInvoice && (
                                                                                                            <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200">
                                                                                                                Coincide factura
                                                                                                            </span>
                                                                                                        )}
                                                                                                    </div>
                                                                                                    <div className="text-[11px] text-gray-500 mt-0.5 truncate">
                                                                                                        {ent.docDate || 'Sin fecha'}{ent.comments ? ` · ${ent.comments}` : ''}
                                                                                                    </div>
                                                                                                </div>
                                                                                                <div className="text-right shrink-0">
                                                                                                    <div className="text-xs font-black text-[#254153]">
                                                                                                        {new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(ent.docTotal || 0)}
                                                                                                    </div>
                                                                                                    {ent.subtotal !== undefined && (
                                                                                                        <div className="text-[10px] font-semibold text-gray-400">
                                                                                                            Sub: {new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(ent.subtotal)}
                                                                                                        </div>
                                                                                                    )}
                                                                                                </div>
                                                                                            </button>
                                                                                        );
                                                                                    })}
                                                                            </div>
                                                                        </div>
                                                                    ) : (
                                                                        <div className="text-xs font-medium text-gray-600 bg-white border border-gray-200 p-3 rounded-xl">
                                                                            No se encontraron entradas de mercancías abiertas en SAP para este proveedor. Ingresa el número de IR manualmente abajo.
                                                                        </div>
                                                                    )}

                                                                    {/* Entrada manual de respaldo */}
                                                                    <div className="flex items-center gap-2 pt-1">
                                                                        <input
                                                                            type="text"
                                                                            value={manualIrInput}
                                                                            onChange={(e) => setManualIrInput(e.target.value)}
                                                                            onKeyDown={(e) => {
                                                                                if (e.key === 'Enter') {
                                                                                    e.preventDefault();
                                                                                    const cleaned = manualIrInput.replace(/^IR\s*/i, '').trim();
                                                                                    if (!cleaned) return;
                                                                                    setEntradasError(null);
                                                                                    setEntradasMercancia(prev =>
                                                                                        prev.some(item => item.docNum === cleaned)
                                                                                            ? prev
                                                                                            : [...prev, { docNum: cleaned, manual: true }]
                                                                                    );
                                                                                    setManualIrInput("");
                                                                                }
                                                                            }}
                                                                            placeholder="¿No aparece? Escribe el número de IR (ej. 46923)..."
                                                                            className="flex-1 px-3 py-2 bg-white border border-gray-200 rounded-xl text-xs font-bold text-[#254153] focus:outline-none focus:border-[#254153] focus:ring-2 focus:ring-[#254153]/10"
                                                                            disabled={!!actionLoading}
                                                                        />
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => {
                                                                                const cleaned = manualIrInput.replace(/^IR\s*/i, '').trim();
                                                                                if (!cleaned) return;
                                                                                setEntradasError(null);
                                                                                setEntradasMercancia(prev =>
                                                                                    prev.some(item => item.docNum === cleaned)
                                                                                        ? prev
                                                                                        : [...prev, { docNum: cleaned, manual: true }]
                                                                                );
                                                                                setManualIrInput("");
                                                                            }}
                                                                            disabled={!manualIrInput.trim() || !!actionLoading}
                                                                            className="h-9 px-3.5 rounded-xl bg-[#254153] hover:bg-[#1a2e3b] text-white text-xs font-bold transition-colors disabled:opacity-40"
                                                                        >
                                                                            Agregar IR
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            )}

                                                            {entradasError && (
                                                                <p className="text-xs font-bold text-red-600 flex items-center gap-1.5">
                                                                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                                                    {entradasError}
                                                                </p>
                                                            )}
                                                        </motion.div>
                                                    )}
                                                </AnimatePresence>

                                                <div className="bg-[#254153]/5 p-5 rounded-2xl border border-gray-100">
                                                    <div className="flex justify-between items-center text-sm">
                                                        <span className="font-bold text-gray-500 uppercase text-[10px] tracking-widest">Total distribuido</span>
                                                        <span className={`font-black text-base ${
                                                            editableTotal && (distribuciones.reduce((s,d) => s + parseSafeFloat(d.valor), 0) <= parseSafeFloat(editableTotal) + 0.01)
                                                            ? 'text-green-600' : 'text-red-500'
                                                        }`}>
                                                            {new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 })
                                                                .format(distribuciones.reduce((s,d) => s + parseSafeFloat(d.valor), 0))}
                                                            <span className="text-gray-300 font-normal mx-2.5">/</span>
                                                            {editableTotal && new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(parseSafeFloat(editableTotal))}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4">
                                                {!isReadOnly && (
                                                    <>
                                                        <Button
                                                            className="h-16 rounded-3xl bg-[#254153] hover:bg-[#1a2e3b] text-base font-black shadow-xl shadow-[#254153]/20 transition-all hover:scale-[1.02] active:scale-[0.98] order-2 sm:order-1"
                                                            disabled={!!actionLoading || isReadOnly}
                                                            onClick={() => handleAction('Aprobado')}
                                                        >
                                                            {actionLoading === 'Aprobado' ? (
                                                                <Loader2 className="h-6 w-6 animate-spin mr-3" />
                                                            ) : (
                                                                <CheckCircle2 className="h-6 w-6 mr-3" />
                                                            )}
                                                            Aprobar Factura
                                                        </Button>
                                                        <Button
                                                            variant="outline"
                                                            className="h-16 rounded-3xl border-2 border-red-50 text-red-500 hover:bg-red-50 hover:border-red-100 hover:text-red-700 text-base font-black transition-all hover:scale-[1.02] active:scale-[0.98] order-1 sm:order-2"
                                                            disabled={!!actionLoading || isReadOnly}
                                                            onClick={() => {
                                                                const errorMsg = validateRejectionReason();
                                                                if (errorMsg) {
                                                                    alert(errorMsg);
                                                                    return;
                                                                }
                                                                if (confirm("¿Estás seguro que deseas rechazar esta factura?")) {
                                                                    handleAction('Rechazado');
                                                                }
                                                            }}
                                                        >
                                                            {actionLoading === 'Rechazado' ? (
                                                                <Loader2 className="h-6 w-6 animate-spin mr-3" />
                                                            ) : (
                                                                <XCircle className="h-6 w-6 mr-3" />
                                                            )}
                                                            Rechazar
                                                        </Button>
                                                    </>
                                                )}
                                                {isReadOnly && (
                                                    <div className="col-span-1 sm:col-span-2 text-center text-sm font-bold text-gray-400 mt-4 bg-gray-50 p-4 rounded-2xl border border-gray-100">
                                                        Esta factura ya fue procesada y no puede ser modificada.
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                </div>
                            </div>

                            {/* Right Column: PDF Preview (Sticky) */}
                            <div className="lg:col-span-7 h-full">
                                <div className="lg:sticky lg:top-8 space-y-4">
                                    <div className="bg-white p-4 sm:p-6 rounded-[32px] shadow-2xl border border-gray-100 overflow-hidden h-fit">
                                        <PdfViewerWithZoom
                                            url={previewUrl}
                                            title="Vista del Documento"
                                            fileName={invoice?.documentInfo?.fileName || "Visualización Directa"}
                                            isLoading={previewLoading}
                                            error={previewError}
                                            onRetry={handlePreview}
                                            isNativeSharePoint={!!invoice?.documentInfo?.isNative}
                                            onDownload={handleDownload}
                                        />
                                    </div>

                                    {/* Quick Tips or Footer for Right Column */}
                                    <div className="hidden lg:flex items-center gap-4 px-8 py-4 bg-[#254153]/5 rounded-[24px] border border-[#254153]/5">
                                        <div className="h-2 w-2 rounded-full bg-green-500" />
                                        <p className="text-[10px] font-bold text-[#254153] opacity-60">Visualización en tiempo real optimizada para Fibra Óptica y conexiones 4G+.</p>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Footer Info */}
                        <div className="mt-12 text-center pb-8 border-t border-gray-100 pt-8">
                            <p className="text-gray-400 text-[10px] font-medium leading-loose">
                                Este enlace es de uso exclusivo para el responsable de autorizar la factura.<br />
                                Soporte técnico: firplaksa.sharepoint.com | © 2026 Firplak SA - Sistema Automático de Gestión
                            </p>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
