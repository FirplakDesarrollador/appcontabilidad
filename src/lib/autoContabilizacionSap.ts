import {
    construirVariantesNit,
    createSapDraft,
    obtenerFechaVencimientoEspecial,
    sapRequest,
    sapRequestWithRetry,
    type SapDraftPayload,
} from '@/lib/sap';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import {
    tieneCuentaPuenteProveedores,
    normalizarEntradasMercancia,
    type EntradaMercanciaSeleccionada,
} from '@/lib/cuentaPuente';
import { fetchSharePointFileByDirectUrl } from '@/lib/sharepoint';
import { PdfReader } from 'pdfreader';
import * as XLSX from 'xlsx';

export interface DatosXmlFactura {
    fecha_emision?: string | null;
    subtotal?: number | null;
    iva?: number | null;
    tarifas_iva?: number[];
    total_xml?: number | null;
    moneda?: string | null;
    orden_compra?: string | null;
    es_nota_credito?: boolean;
    fuente_ocr?: string;
}

export interface AutoSapPayload extends SapDraftPayload {
    anticipoTexto?: string;
    entradasMercancia?: EntradaMercanciaSeleccionada[];
    datosXml?: DatosXmlFactura | null;
    fechaCreacion?: string | null;
    skipDuplicateCheck?: boolean;
}

export interface AutoSapResult {
    success: boolean;
    autoPosted?: boolean;
    alreadyExists?: boolean;
    draftId?: number;
    invoiceId?: number;
    docNum?: number;
    transNum?: number;
    cardCode?: string;
    wtCode?: string | null;
    fallbackReason?: string;
    error?: string;
}

// Clasificación de retenciones permitidas en contabilización automática:
// - 0 retenciones (autorretenedor)
// - 1 ReteFuente / RST o 1 ReteICA
// - 2 retenciones: exactamente 1 ReteFuente/RST + 1 ReteICA (se aplican las 2 cuando cumplen base en SAP)
// Excluye ReteIVA (IR*/RI*) y pagos al exterior (RFEX/RFXH).
function esReteFuentePermitida(code: string): boolean {
    const c = String(code || '').trim().toUpperCase();
    if (!c || c === 'RFEX' || c === 'RFXH') return false;
    return c.startsWith('RF') || c === 'RCPN' || c === 'RLSF' || c === 'ROCN' || c === 'RST';
}

function esReteIcaPermitida(code: string): boolean {
    const c = String(code || '').trim().toUpperCase();
    // ICA1 es autorretención de ICA (cuenta 13551805), no retención practicada a proveedores
    if (!c || c === 'ICA1') return false;
    return c.startsWith('IC');
}

function esRetencionCompras(code: string): boolean {
    const c = String(code || '').trim().toUpperCase();
    return c === 'RFCO' || c === 'RFCD' || c === 'RFCM';
}

function esCuentaServiciosPura(accountCode: string): boolean {
    const acc = String(accountCode || '').trim();
    return (
        acc.startsWith('5135') ||
        acc.startsWith('5235') ||
        acc.startsWith('7335') ||
        acc.startsWith('5110') ||
        acc.startsWith('5210') ||
        acc.startsWith('7310')
    );
}

/**
 * Territorialidad de ICA:
 * - Sede principal Firplak: Itagüí (ICA0..ICA9, IC10) → aplican normal.
 * - R.ICA BOGOTA (ICB1..ICB4): SOLO aplica en el centro de costos GV-FHBOG.
 * - R.ICA CALI (ICC1..ICC2): SOLO aplica en el centro de costos GV-FHCAL.
 */
function esIcaTerritorialAplicable(wtCode: string, costCenters: string[]): boolean {
    const c = String(wtCode || '').trim().toUpperCase();
    const normalizedCcs = costCenters
        .map((cc) => String(cc || '').trim().toUpperCase())
        .filter(Boolean);

    if (c.startsWith('ICB')) {
        return normalizedCcs.some((cc) => cc === 'GV-FHBOG' || cc.startsWith('GV-FHBOG'));
    }
    if (c.startsWith('ICC')) {
        return normalizedCcs.some((cc) => cc === 'GV-FHCAL' || cc.startsWith('GV-FHCAL'));
    }
    return true;
}

/**
 * Para retenciones de ICA territoriales (ICB* Bogotá → GV-FHBOG, ICC* Cali → GV-FHCAL),
 * calcula la sub-base sumando ÚNICAMENTE las líneas cuyo centro de costos corresponde al municipio.
 * Retorna null si la retención NO es territorial (aplica sobre la base total del documento).
 */
function calcularSubBaseIcaTerritorial(wtCode: string, lines: any[]): number | null {
    const c = String(wtCode || '').trim().toUpperCase();
    let prefix = '';
    if (c.startsWith('ICB')) {
        prefix = 'GV-FHBOG';
    } else if (c.startsWith('ICC')) {
        prefix = 'GV-FHCAL';
    } else {
        return null;
    }

    let subBase = 0;
    for (const line of lines || []) {
        const cc = String(line?.CostingCode || line?.U_CentroCostos || '').trim().toUpperCase();
        if (cc === prefix || cc.startsWith(prefix)) {
            subBase += Number(line?.LineTotal) || 0;
        }
    }
    return Math.round(subBase * 100) / 100;
}

async function proveedorHabilitadoAutoContabilizacion(nit: string): Promise<boolean> {
    const cleanBase = String(nit || '').split('-')[0].replace(/\D/g, '');
    if (!cleanBase) return false;
    try {
        const { data, error } = await supabaseAdmin
            .from('proveedores')
            .select('id, numero_identificacion, contabilizacion_automatica')
            .or(`numero_identificacion.eq.${cleanBase},numero_identificacion.ilike.${cleanBase}-%`)
            .eq('contabilizacion_automatica', true)
            .limit(1);

        if (error) {
            // Si la columna aún no existe (42703), simplemente retorna false (va a preliminar)
            return false;
        }
        return Array.isArray(data) && data.length > 0;
    } catch {
        return false;
    }
}

const FACTURE_AUTH_URL = 'https://api.facture.co/PLColab.Identity/Auth/Login';
const FACTURE_INBOX_BASE = 'https://fone-reception-inbox-pro.azurewebsites.net';
const FACTURE_CONSTANT_ID = '0b409936-666f-4a61-8efd-a9c400d9fa7f';

function leerMontoUblLocal(xml: string, tag: string): number | null {
    const block = xml.match(/<(?:\w+:)?LegalMonetaryTotal[\s\S]*?<\/(?:\w+:)?LegalMonetaryTotal>/i)?.[0] ?? xml;
    const m = block.match(new RegExp(`<(?:\\w+:)?${tag}[^>]*>\\s*([-0-9.,]+)\\s*</(?:\\w+:)?${tag}>`, 'i'));
    if (!m) return null;
    const n = parseFloat(m[1].replace(/,/g, ''));
    return isNaN(n) ? null : n;
}

async function consultarDatosXmlEnFacture(nroFactura: string, nit?: string, itemId?: string | number): Promise<DatosXmlFactura | null> {
    if (!nroFactura) return null;
    try {
        const user = (process.env.FACTURE_API_USER || '890927404').trim();
        const pass = (process.env.FACTURE_API_PASSWORD || '71t!7c56g$Dyi2?').trim();
        const loginRes = await fetch(FACTURE_AUTH_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ u: user, p: pass, ft: 'issuer|Receiver' }),
        });
        if (!loginRes.ok) return null;
        const loginData = await loginRes.json();
        const token = loginData.accessToken || loginData.token || loginData.data?.token;
        if (!token) return null;

        // Obtener fecha Creado de Supabase para centrar la búsqueda directa por LDF (funciona aunque ya esté ACCEPTED)
        let baseDate = new Date();
        if (itemId && !isNaN(Number(itemId))) {
            try {
                const { data: row } = await supabaseAdmin
                    .from('Registro_Facturas')
                    .select('Creado')
                    .eq('ID', Number(itemId))
                    .maybeSingle();
                if (row?.Creado) baseDate = new Date(row.Creado);
            } catch {}
        }

        const nitBase = String(nit || '').split('-')[0].replace(/\D/g, '');
        const numVariants = Array.from(
            new Set([nroFactura.trim(), nroFactura.replace(/^(FAC|FE)[-_]?/i, '').trim()].filter(Boolean))
        );

        let docData: any = null;
        let matchedDate: string | null = null;

        if (nitBase) {
            for (let offset = 0; offset <= 12 && !docData; offset++) {
                const d = new Date(baseDate);
                d.setDate(baseDate.getDate() - offset);
                const dStr = d.toISOString().split('T')[0];
                for (const num of numVariants) {
                    const candLdf = `FACTURA-UBL(${nitBase};${num};${dStr};PRINCIPAL;PRINCIPAL)`;
                    const docRes = await fetch(
                        `${FACTURE_INBOX_BASE}/PLColab.Documents/Document/Get/${encodeURIComponent(candLdf)}`,
                        { headers: { Authorization: `Bearer ${token}` } }
                    );
                    if (docRes.ok) {
                        const parsed = await docRes.json().catch(() => null);
                        if (parsed && (parsed.UBL || parsed.URI || parsed.UUID)) {
                            docData = parsed;
                            matchedDate = dStr;
                            break;
                        }
                    }
                }
            }
        }
        if (!docData) return null;

        const result: DatosXmlFactura = {
            fecha_emision: matchedDate,
            subtotal: null,
            iva: null,
            tarifas_iva: [],
            total_xml: null,
            moneda: 'COP',
            orden_compra: null,
        };

        if (docData?.UBL) {
            const xmlRes = await fetch(docData.UBL);
            if (xmlRes.ok) {
                const xml = await xmlRes.text();
                const issueM = xml.match(/<(?:\w+:)?IssueDate[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/(?:\w+:)?IssueDate>/i);
                if (issueM) result.fecha_emision = issueM[1];
                const currM = xml.match(/<(?:\w+:)?DocumentCurrencyCode[^>]*>\s*([A-Z]{3})\s*<\/(?:\w+:)?DocumentCurrencyCode>/i);
                if (currM) result.moneda = currM[1].toUpperCase();
                result.subtotal = leerMontoUblLocal(xml, 'TaxExclusiveAmount') ?? leerMontoUblLocal(xml, 'LineExtensionAmount');
                result.total_xml = leerMontoUblLocal(xml, 'PayableAmount') ?? leerMontoUblLocal(xml, 'TaxInclusiveAmount');

                const docLevelXml = xml
                    .replace(/<(?:\w+:)?InvoiceLine[\s\S]*?<\/(?:\w+:)?InvoiceLine>/gi, '')
                    .replace(/<(?:\w+:)?CreditNoteLine[\s\S]*?<\/(?:\w+:)?CreditNoteLine>/gi, '');
                const taxBlocks = docLevelXml.match(/<(?:\w+:)?TaxTotal[\s\S]*?<\/(?:\w+:)?TaxTotal>/gi) || [];
                let ivaSum = 0;
                let foundIva = false;
                const tarifas = new Set<number>();
                for (const blk of taxBlocks) {
                    const subs = blk.match(/<(?:\w+:)?TaxSubtotal[\s\S]*?<\/(?:\w+:)?TaxSubtotal>/gi) || [];
                    for (const st of subs) {
                        const schemeId = st.match(/<(?:\w+:)?TaxScheme[\s\S]*?<(?:\w+:)?ID[^>]*>\s*([^<\s]+)\s*<\/(?:\w+:)?ID>/i)?.[1];
                        if (schemeId === '01') {
                            foundIva = true;
                            const amt = st.match(/<(?:\w+:)?TaxAmount[^>]*>\s*([-0-9.,]+)\s*<\/(?:\w+:)?TaxAmount>/i)?.[1];
                            const pct = st.match(/<(?:\w+:)?Percent[^>]*>\s*([-0-9.,]+)\s*<\/(?:\w+:)?Percent>/i)?.[1];
                            if (amt && !isNaN(parseFloat(amt.replace(/,/g, '')))) ivaSum += parseFloat(amt.replace(/,/g, ''));
                            if (pct && !isNaN(parseFloat(pct.replace(/,/g, '')))) tarifas.add(parseFloat(pct.replace(/,/g, '')));
                        }
                    }
                }
                if (foundIva) {
                    result.iva = Math.round(ivaSum * 100) / 100;
                    result.tarifas_iva = Array.from(tarifas).sort((a, b) => a - b);
                } else if (result.subtotal != null && result.total_xml != null && Math.abs(result.total_xml - result.subtotal) < 1) {
                    result.iva = 0;
                    result.tarifas_iva = [0];
                }
            }
        }

        // Persistir en Registro_Facturas.datos_xml si existe la columna
        if (itemId && !isNaN(Number(itemId))) {
            try {
                await supabaseAdmin.from('Registro_Facturas').update({ datos_xml: result }).eq('ID', Number(itemId));
            } catch {}
        }
        return result;
    } catch (e) {
        console.warn('[AutoSAP] Error consultando XML en Facture:', e);
        return null;
    }
}

function parseMontoColombiano(raw: string): number | null {
    const cleaned = String(raw || '').replace(/[^\d.,]/g, '').trim();
    if (!cleaned) return null;
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    let normalized = cleaned;
    if (lastComma > lastDot) {
        // Formato 1.234.567,89
        normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else if (lastDot > lastComma) {
        // Si hay 3 dígitos tras el punto y sin coma, puede ser separador de miles (ej. 1.234.567)
        const afterDot = cleaned.slice(lastDot + 1);
        if (afterDot.length === 3 && !cleaned.includes(',')) {
            normalized = cleaned.replace(/\./g, '');
        } else {
            normalized = cleaned.replace(/,/g, '');
        }
    } else if (lastComma !== -1) {
        const afterComma = cleaned.slice(lastComma + 1);
        normalized = afterComma.length === 3 ? cleaned.replace(/,/g, '') : cleaned.replace(',', '.');
    }
    const n = Number(normalized);
    return isNaN(n) ? null : Math.round(n * 100) / 100;
}

function normalizarFechaExtraida(raw: string): string | null {
    const s = String(raw || '').trim();
    const currentYear = new Date().getFullYear();

    // YYYY-MM-DD o YYYY/MM/DD
    let m = s.match(/(?<!\d)(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/);
    if (m) {
        const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
        if (y >= 2024 && y <= currentYear + 1 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
    }

    // DD/MM/YYYY o DD-MM-YYYY
    m = s.match(/(?<!\d)(\d{1,2})[-/](\d{1,2})[-/](20\d{2})(?!\d)/);
    if (m) {
        const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
        if (y >= 2024 && y <= currentYear + 1 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
    }

    // DD MMM YYYY (español)
    const meses: Record<string, number> = {
        ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6,
        jul: 7, ago: 8, sep: 9, sept: 9, oct: 10, nov: 11, dic: 12,
    };
    m = s.match(/\b(\d{1,2})\s*(?:de\s*)?([a-záéíóú]{3,10})\.?\s*(?:de\s*)?(20\d{2})\b/i);
    if (m) {
        const d = Number(m[1]);
        const moKey = m[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 4);
        const mo = meses[moKey] || meses[moKey.slice(0, 3)];
        const y = Number(m[3]);
        if (mo && y >= 2024 && y <= currentYear + 1 && d >= 1 && d <= 31) {
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
    }

    return null;
}

function detectarMimeTypeArchivo(buf: Buffer, rawUrl: string): string {
    if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') {
        return 'application/pdf';
    }
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return 'image/png';
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }
    if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
        return 'image/webp';
    }
    const lowerUrl = rawUrl.toLowerCase();
    // Excel (.xlsx ZIP signature PK\x03\x04 o .xls OLE2 signature D0 CF 11 E0)
    const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    const isOle2 = buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
    if (lowerUrl.includes('.xlsx') || lowerUrl.includes('.xlsm') || (isZip && !lowerUrl.includes('.pdf'))) {
        return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }
    if (lowerUrl.includes('.xls') || isOle2) {
        return 'application/vnd.ms-excel';
    }
    if (lowerUrl.includes('.png')) return 'image/png';
    if (lowerUrl.includes('.jpg') || lowerUrl.includes('.jpeg')) return 'image/jpeg';
    if (lowerUrl.includes('.webp')) return 'image/webp';
    return 'application/pdf';
}

function extraerTextoDeExcel(fileBuffer: Buffer): string {
    try {
        const wb = XLSX.read(fileBuffer, { type: 'buffer', cellDates: true });
        const sections: string[] = [];
        const maxSheets = Math.min(wb.SheetNames.length, 6);
        for (let i = 0; i < maxSheets; i++) {
            const name = wb.SheetNames[i];
            const ws = wb.Sheets[name];
            if (!ws) continue;
            const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: true, defval: '' });
            const lines: string[] = [];
            for (const row of rows) {
                if (!Array.isArray(row)) continue;
                const formatted = row
                    .map((cell) => {
                        if (cell === null || cell === undefined || cell === '') return '';
                        if (cell instanceof Date && !isNaN(cell.getTime())) {
                            return cell.toISOString().slice(0, 10);
                        }
                        return String(cell).replace(/\s+/g, ' ').trim();
                    });
                if (formatted.some((v) => v !== '')) {
                    lines.push(formatted.join(' | '));
                }
                if (lines.length >= 160) break;
            }
            if (lines.length > 0) {
                sections.push(`=== HOJA: ${name} ===\n${lines.join('\n')}`);
            }
        }
        return sections.join('\n\n').slice(0, 28000);
    } catch (err: any) {
        console.warn('[AutoSAP] Error extrayendo texto de Excel:', err?.message || err);
        return '';
    }
}

/**
 * Plan C (OCR / Visión con IA): cuando una factura no tiene XML y el PDF es escaneado/imagen
 * (o no se pudo leer fecha/IVA con PdfReader), envía el archivo directamente a Gemini Flash
 * para extraer JSON estructurado. Solo se ejecuta si GEMINI_API_KEY está configurada.
 */
async function extraerDatosConGeminiVision(
    fileBuffer: Buffer,
    mimeType: string,
    itemId?: string | number
): Promise<DatosXmlFactura | null> {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
        console.log(`[AutoSAP] Gemini Vision omitido para ID ${itemId}: falta GEMINI_API_KEY`);
        return null;
    }

    // Evitar enviar archivos excesivamente grandes inline (>15MB)
    if (fileBuffer.byteLength > 15 * 1024 * 1024) {
        console.warn(`[AutoSAP] Archivo demasiado grande para Gemini Vision (${fileBuffer.byteLength} bytes, ID ${itemId})`);
        return null;
    }

    const configuredModel = (process.env.GEMINI_MODEL || '').trim();
    const candidateModels = Array.from(
        new Set(
            [
                configuredModel,
                'gemini-flash-lite-latest',
                'gemini-3.5-flash-lite',
                'gemini-3.1-flash-lite',
                'gemini-flash-latest',
            ].filter(Boolean)
        )
    );

    const prompt = [
        'Eres un extractor contable de facturas electrónicas colombianas.',
        'Analiza el documento adjunto (PDF o imagen) y responde ÚNICAMENTE con un objeto JSON válido con estas claves exactas:',
        '{',
        '  "fecha_emision": "YYYY-MM-DD" o null,',
        '  "iva": numero o null,',
        '  "subtotal": numero o null,',
        '  "total": numero o null,',
        '  "moneda": "COP" | "USD" | codigo ISO 3 letras,',
        '  "es_nota_credito": true o false',
        '}',
        'Reglas estrictas:',
        '- fecha_emision: fecha de emisión/expedición/generación de la factura (NUNCA fecha de vencimiento ni fecha de resolución DIAN). Formato exacto YYYY-MM-DD.',
        '- iva: valor total del impuesto IVA cobrado en el documento como número sin símbolos ni separadores de miles (ej. 190000 o 190000.5). NO incluyas ReteIVA ni retenciones. Si el documento dice "No responsable de IVA", "Excluido de IVA", "IVA 0%", o claramente no cobra IVA (subtotal = total), devuelve 0.',
        '- subtotal: valor antes de impuestos/IVA (sin separadores de miles), o null si no es claro.',
        '- total: valor total a pagar del documento (sin separadores de miles), o null si no es claro.',
        '- moneda: "COP" si es en pesos colombianos, "USD" si es en dólares, u otro código ISO.',
        '- es_nota_credito: true únicamente si el documento es una Nota Crédito (título "Nota Crédito", "Nota de Crédito", prefijo NC/NCCP); false si es factura o documento equivalente.',
    ].join('\n');

    const isExcel =
        mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
        mimeType === 'application/vnd.ms-excel';

    let contentParts: any[];
    if (isExcel) {
        const excelText = extraerTextoDeExcel(fileBuffer);
        if (!excelText.trim()) {
            console.warn(`[AutoSAP] Excel vacío o ilegible para ID ${itemId}`);
            return null;
        }
        contentParts = [{ text: `${prompt}\n\n--- CONTENIDO DEL ARCHIVO EXCEL ---\n${excelText}` }];
    } else {
        contentParts = [
            {
                inline_data: {
                    mime_type: mimeType,
                    data: fileBuffer.toString('base64'),
                },
            },
            { text: prompt },
        ];
    }

    const requestBody = JSON.stringify({
        contents: [
            {
                parts: contentParts,
            },
        ],
        generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0,
        },
    });

    for (const model of candidateModels) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 25000);

        try {
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey,
                },
                body: requestBody,
                signal: controller.signal,
            });

            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                console.warn(`[AutoSAP] Gemini Vision (${model}) HTTP ${res.status} para ID ${itemId}: ${errText.slice(0, 220)}`);
                if (res.status === 404 || res.status === 429 || res.status === 503 || res.status === 500) {
                    continue;
                }
                return null;
            }

            const data = await res.json().catch(() => null);
            const rawText: string =
                data?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text || '').join('') || '';
            if (!rawText.trim()) continue;

            const cleanedJson = rawText
                .trim()
                .replace(/^```(?:json)?\s*/i, '')
                .replace(/\s*```$/i, '')
                .trim();
            const parsed = JSON.parse(cleanedJson);
            if (!parsed || typeof parsed !== 'object') continue;

            const fecha = parsed.fecha_emision ? normalizarFechaExtraida(String(parsed.fecha_emision)) : null;
            const parseNum = (v: any): number | null => {
                if (v === null || v === undefined || v === '') return null;
                if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v * 100) / 100;
                const p = parseMontoColombiano(String(v));
                return p !== null && p >= 0 ? p : null;
            };
            const iva = parseNum(parsed.iva);
            const subtotal = parseNum(parsed.subtotal);
            const total = parseNum(parsed.total);
            const monedaRaw = typeof parsed.moneda === 'string' ? parsed.moneda.trim().toUpperCase() : '';
            const moneda = /^[A-Z]{3}$/.test(monedaRaw) ? monedaRaw : 'COP';
            const esNotaCredito = parsed.es_nota_credito === true;

            if (!fecha && iva === null && !esNotaCredito) return null;

            console.log(
                `[AutoSAP] 🤖 Fallback Gemini Vision (${model}, ID ${itemId}): fecha=${fecha}, iva=${iva}, subtotal=${subtotal}, total=${total}, moneda=${moneda}, nc=${esNotaCredito}`
            );
            return {
                fecha_emision: fecha,
                iva,
                subtotal,
                total_xml: total,
                moneda,
                es_nota_credito: esNotaCredito,
                fuente_ocr: 'gemini_vision',
            };
        } catch (e: any) {
            console.warn(`[AutoSAP] Error en Gemini Vision (${model}) para ID ${itemId}:`, e?.message || e);
        } finally {
            clearTimeout(timeout);
        }
    }

    return null;
}

/**
 * Plan B + C: si una factura no tiene XML en Facture, lee el PDF/imagen adjunto de Registro_Facturas
 * primero con PdfReader (texto nativo) y, si falta fecha o IVA (ej. PDF escaneado/imagen),
 * recurre a Gemini Vision (si GEMINI_API_KEY está configurada).
 */
async function extraerDatosDePdfFallback(itemId?: string | number): Promise<DatosXmlFactura | null> {
    if (!itemId || isNaN(Number(itemId))) return null;

    try {
        const { data: row } = await supabaseAdmin
            .from('Registro_Facturas')
            .select('fp, documentos, datos_xml')
            .eq('ID', Number(itemId))
            .maybeSingle();

        const rawUrl = String(row?.fp || row?.documentos || '').trim();
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;

        let pdfBuffer: Buffer | null = null;
        if (rawUrl.includes('sharepoint.com')) {
            const spFile = await fetchSharePointFileByDirectUrl(rawUrl);
            if (spFile?.buffer) pdfBuffer = Buffer.from(spFile.buffer);
        } else {
            const res = await fetch(rawUrl);
            if (res.ok) {
                const ab = await res.arrayBuffer();
                if (ab.byteLength > 100) pdfBuffer = Buffer.from(ab);
            }
        }
        if (!pdfBuffer) return null;

        const mimeType = detectarMimeTypeArchivo(pdfBuffer, rawUrl);
        let fechaEmision: string | null = null;
        let ivaExtraido: number | null = null;

        if (mimeType === 'application/pdf') {
            // Extraer líneas ordenadas por página, Y y X usando PdfReader (respetando PDFs con 1 glifo por token)
            const lines: string[] = await new Promise((resolve) => {
                const pages: Array<Map<number, Array<{ x: number; w: number; text: string }>>> = [];
                let currentPage = new Map<number, Array<{ x: number; w: number; text: string }>>();

                new PdfReader().parseBuffer(pdfBuffer!, (err: any, item: any) => {
                    if (err) {
                        resolve([]);
                        return;
                    }
                    if (!item) {
                        if (currentPage.size > 0) pages.push(currentPage);
                        const allLines: string[] = [];
                        for (const pageMap of pages) {
                            const ys = Array.from(pageMap.keys()).sort((a, b) => a - b);
                            for (const y of ys) {
                                const rowItems = pageMap.get(y)!.sort((a, b) => a.x - b.x);
                                let lineText = '';
                                for (let idx = 0; idx < rowItems.length; idx++) {
                                    const cur = rowItems[idx];
                                    if (idx === 0) {
                                        lineText = cur.text;
                                    } else {
                                        const prev = rowItems[idx - 1];
                                        const gap = cur.x - (prev.x + (prev.w || 0));
                                        const isSingleCharRun = prev.text.length <= 2 && cur.text.length <= 2;
                                        const needSpace = isSingleCharRun ? gap > 0.45 : gap > 0.12;
                                        lineText += (needSpace ? ' ' : '') + cur.text;
                                    }
                                }
                                const cleanedLine = lineText.replace(/\s+/g, ' ').trim();
                                if (cleanedLine) allLines.push(cleanedLine);
                            }
                        }
                        resolve(allLines);
                        return;
                    }
                    if (item.page) {
                        if (currentPage.size > 0) pages.push(currentPage);
                        currentPage = new Map();
                    } else if (item.text) {
                        const yKey = Math.round(item.y * 2) / 2;
                        const arr = currentPage.get(yKey) || [];
                        arr.push({ x: item.x, w: Number(item.w) || 0, text: item.text });
                        currentPage.set(yKey, arr);
                    }
                });
            });

            if (lines.length > 0) {
                // 1. Buscar fecha de emisión (etiqueta explícita en la misma línea o la siguiente)
                const fechaLabelRe = /(?:fecha\s*(?:de\s*)?(?:emisi[oó]n|generaci[oó]n|expedici[oó]n|factura|documento|elaboraci[oó]n)|(?:generaci[oó]n|expedici[oó]n|emisi[oó]n))/i;
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i];
                    if (fechaLabelRe.test(line) && !/vencimiento|resoluci[oó]n|autorizaci[oó]n|vigencia/i.test(line)) {
                        const matchIdx = line.search(fechaLabelRe);
                        const tail = line.slice(matchIdx);
                        fechaEmision = normalizarFechaExtraida(tail);
                        if (!fechaEmision && i + 1 < lines.length && !/vencimiento/i.test(lines[i + 1])) {
                            fechaEmision = normalizarFechaExtraida(lines[i + 1]);
                        }
                        if (fechaEmision) break;
                    }
                }

                // 2. Buscar valor de IVA (evitando ReteIVA / IVA retenido)
                let isNoResponsableIva = false;
                const ivaLabelRe = /(?:^|\s)(?:total\s*)?i\.?v\.?a\.?(?:\s*\(?\s*\d{1,2}(?:[.,]\d+)?\s*%?\s*\)?)?\s*[:$]?\s*([\d.,]+)/i;
                for (let i = lines.length - 1; i >= 0; i--) {
                    const line = lines[i];
                    if (/no\s*responsable\s*de\s*iva/i.test(line)) {
                        isNoResponsableIva = true;
                        continue;
                    }
                    if (/rete\s*iva|iva\s*retenido|retenci[oó]n\s*(?:de\s*)?iva|responsable\s*de\s*iva/i.test(line)) {
                        continue;
                    }
                    const m = line.match(ivaLabelRe);
                    if (m?.[1]) {
                        const parsed = parseMontoColombiano(m[1]);
                        if (parsed !== null && parsed >= 0) {
                            ivaExtraido = parsed;
                            break;
                        }
                    }
                }
                if (ivaExtraido === null && isNoResponsableIva) {
                    ivaExtraido = 0;
                }
            }
        }

        // Plan C: si PdfReader no obtuvo fecha o IVA (o el archivo es imagen/PDF escaneado), usar Gemini Vision
        let geminiMeta: DatosXmlFactura | null = null;
        if (!fechaEmision || ivaExtraido === null) {
            geminiMeta = await extraerDatosConGeminiVision(pdfBuffer, mimeType, itemId);
        }

        const finalFecha = fechaEmision || geminiMeta?.fecha_emision || null;
        const finalIva = ivaExtraido !== null ? ivaExtraido : (geminiMeta?.iva ?? null);
        const finalEsNc = geminiMeta?.es_nota_credito === true;

        if (!finalFecha && finalIva === null && !finalEsNc) return null;

        const pdfMeta: DatosXmlFactura = {
            fecha_emision: finalFecha,
            iva: finalIva,
            subtotal: geminiMeta?.subtotal ?? null,
            total_xml: geminiMeta?.total_xml ?? null,
            moneda: geminiMeta?.moneda || 'COP',
            es_nota_credito: finalEsNc || undefined,
            fuente_ocr: geminiMeta ? 'gemini_vision' : 'pdf_texto',
        };
        console.log(`[AutoSAP] 📄 Fallback PDF (${pdfMeta.fuente_ocr}, ID ${itemId}): fecha_emision=${finalFecha}, iva=${finalIva}, nc=${finalEsNc}`);
        return pdfMeta;
    } catch (e: any) {
        console.warn(`[AutoSAP] Error en fallback PDF para ID ${itemId}:`, e?.message || e);
        return null;
    }
}

interface ReglaRetencionProveedor {
    cuenta_contable: string;
    wt_codes: string[];
}

/**
 * Busca la regla de retención para una cuenta contable:
 * 1) Coincidencia exacta (ej. 52351510)
 * 2) Prefijo más largo (ej. 5235 aplica a 52351510, 52351515, 52351520, 52351530...)
 */
function resolverReglaPorCuenta(
    accountCode: string,
    reglaPorCuenta: Map<string, string[]>
): string[] | null {
    const cleanAcc = String(accountCode || '').trim();
    if (!cleanAcc) return null;
    if (reglaPorCuenta.has(cleanAcc)) return reglaPorCuenta.get(cleanAcc)!;
    let bestPrefix = '';
    for (const key of reglaPorCuenta.keys()) {
        const cleanKey = String(key || '').trim();
        if (cleanKey && cleanAcc.startsWith(cleanKey) && cleanKey.length > bestPrefix.length) {
            bestPrefix = cleanKey;
        }
    }
    return bestPrefix ? reglaPorCuenta.get(bestPrefix)! : null;
}

/**
 * Consulta las reglas activas (NIT + Cuenta Contable -> WTCode[]) configuradas en Supabase.
 * Si la tabla aún no existe o el proveedor no tiene reglas específicas, devuelve [].
 */
async function obtenerReglasRetencionProveedor(nit: string): Promise<ReglaRetencionProveedor[]> {
    const cleanNit = String(nit || '').split('-')[0].replace(/\D/g, '');
    if (!cleanNit) return [];
    try {
        const { data, error } = await supabaseAdmin
            .from('reglas_retencion_proveedor')
            .select('cuenta_contable, wt_codes')
            .eq('nit', cleanNit)
            .eq('activo', true);
        if (error) {
            if (error.code === '42P01' || String(error.message || '').includes('reglas_retencion_proveedor')) {
                return [];
            }
            console.warn('[AutoSAP] Error consultando reglas_retencion_proveedor:', error.message);
            return [];
        }
        return (data || []).map((r: any) => ({
            cuenta_contable: String(r.cuenta_contable || '').trim(),
            wt_codes: Array.isArray(r.wt_codes) ? r.wt_codes.map((c: any) => String(c).trim()).filter(Boolean) : [],
        }));
    } catch {
        return [];
    }
}

/**
 * Completa los campos de localización colombiana HBT en todas las líneas del asiento contable
 * recién generado por POST /PurchaseInvoices:
 * - U_HBT_Tercero = CardCode en todas las líneas
 * - U_HBT_Impuesto, U_HBT_Base, U_HBT_TarRet en líneas de IVA (2408*) y retenciones (2365*, 2368*)
 */
async function actualizarCamposHbtEnAsiento(
    baseUrl: string,
    authHeaders: Record<string, string>,
    createdInvoice: any,
    cardCode: string,
    wtRateMap: Map<string, number>,
    wtAccountMap: Map<string, string>,
    wtCustomBaseMap?: Map<string, number>
): Promise<void> {
    const transNum = Number(createdInvoice?.TransNum);
    if (!transNum || isNaN(transNum)) return;

    try {
        const jeRes = await sapRequestWithRetry(
            encodeURI(`${baseUrl}/JournalEntries?$filter=JdtNum eq ${transNum}`),
            { method: 'GET', headers: authHeaders }
        );
        const je = jeRes.data?.value?.[0];
        const jeLines: any[] = je?.JournalEntryLines || [];
        if (jeLines.length === 0) return;

        // 1. Calcular base gravable sujeta a retención desde DocumentLines + DocumentAdditionalExpenses
        let wtLiableBase = 0;
        const taxGroups = new Map<string, { taxCode: string; rate: number; base: number; vat: number }>();

        for (const dl of createdInvoice.DocumentLines || []) {
            const lineTotal = Number(dl.LineTotal) || 0;
            const vatSum = Number(dl.TaxTotal) || Number(dl.NetTaxAmount) || 0;
            if (dl.WTLiable === 'tYES' || dl.WTLiable === undefined) {
                wtLiableBase += lineTotal;
            }
            const tc = String(dl.TaxCode || '').trim();
            if (tc) {
                const rate = Number(dl.TaxPercentagePerRow) || 0;
                const prev = taxGroups.get(tc) || { taxCode: tc, rate, base: 0, vat: 0 };
                prev.base += lineTotal;
                prev.vat += vatSum;
                taxGroups.set(tc, prev);
            }
        }
        for (const exp of createdInvoice.DocumentAdditionalExpenses || []) {
            const lineTotal = Number(exp.LineTotal) || 0;
            const vatSum = Number(exp.TaxSum) || 0;
            if (exp.WTLiable === 'tYES') {
                wtLiableBase += lineTotal;
            }
            const tc = String(exp.TaxCode || '').trim();
            if (tc && lineTotal !== 0) {
                const rate = Number(exp.TaxPercent) || 0;
                const prev = taxGroups.get(tc) || { taxCode: tc, rate, base: 0, vat: 0 };
                prev.base += lineTotal;
                prev.vat += vatSum;
                taxGroups.set(tc, prev);
            }
        }

        const taxGroupList = Array.from(taxGroups.values());

        // 2. Mapear retenciones aplicadas desde WithholdingTaxDataCollection
        const wtEntries = (createdInvoice.WithholdingTaxDataCollection || []).map((w: any) => {
            const wtCode = String(w.WTCode || '').trim();
            const glAccount = String(w.GLAccount || wtAccountMap.get(wtCode) || '').trim();
            const amount = Number(w.WTAmount) || 0;
            const rate = wtRateMap.get(wtCode) || 0;
            const customBase = wtCustomBaseMap?.get(wtCode);
            const base = customBase && customBase > 0
                ? Math.round(customBase * 100) / 100
                : (wtLiableBase > 0
                    ? Math.round(wtLiableBase * 100) / 100
                    : (rate > 0 ? Math.round((amount / (rate / 100)) * 100) / 100 : 0));
            return { wtCode, glAccount, amount, rate, base, used: false };
        });

        const usedTaxCodes = new Set<string>();

        const updatedLines = jeLines.map((l: any) => {
            const acct = String(l.AccountCode || '');
            const lineAmt = Math.abs((Number(l.Debit) || 0) - (Number(l.Credit) || 0));

            // ¿Es línea de retención?
            const matchedWt = wtEntries.find(
                (w: any) => !w.used && w.glAccount && w.glAccount === acct && Math.abs(w.amount - lineAmt) <= 1
            ) || wtEntries.find((w: any) => !w.used && w.glAccount && w.glAccount === acct);

            if (matchedWt) {
                matchedWt.used = true;
                return {
                    Line_ID: l.Line_ID,
                    U_HBT_Tercero: cardCode,
                    U_HBT_Impuesto: matchedWt.wtCode,
                    U_HBT_Base: matchedWt.base,
                    U_HBT_TarRet: matchedWt.rate,
                };
            }

            // ¿Es línea de IVA (2408*)?
            if (acct.startsWith('2408') && taxGroupList.length > 0) {
                const matchedTax =
                    taxGroupList.find((t) => !usedTaxCodes.has(t.taxCode) && Math.abs(t.vat - lineAmt) <= 2) ||
                    taxGroupList.find((t) => !usedTaxCodes.has(t.taxCode)) ||
                    taxGroupList[0];
                if (matchedTax) {
                    usedTaxCodes.add(matchedTax.taxCode);
                    return {
                        Line_ID: l.Line_ID,
                        U_HBT_Tercero: cardCode,
                        U_HBT_Impuesto: matchedTax.taxCode,
                        U_HBT_Base: Math.round(matchedTax.base * 100) / 100,
                        U_HBT_TarRet: matchedTax.rate,
                    };
                }
            }

            // Demás líneas (proveedor, gasto, inventario, puente)
            return {
                Line_ID: l.Line_ID,
                U_HBT_Tercero: cardCode,
                U_HBT_Impuesto: '0',
                U_HBT_Base: 0,
                U_HBT_TarRet: 0,
            };
        });

        const patchRes = await sapRequestWithRetry(
            `${baseUrl}/JournalEntries(${transNum})`,
            {
                method: 'PATCH',
                headers: authHeaders,
                body: JSON.stringify({ JournalEntryLines: updatedLines }),
            }
        );

        if (patchRes.status === 204 || patchRes.status === 200) {
            console.log(`[AutoSAP] ✅ Asiento ${transNum} actualizado con U_HBT_Tercero=${cardCode} y campos HBT en ${updatedLines.length} líneas.`);
        } else {
            console.warn(`[AutoSAP] ⚠️ No se pudo actualizar U_HBT_Tercero en asiento ${transNum} (${patchRes.status}): ${JSON.stringify(patchRes.data)}`);
        }
    } catch (err: any) {
        console.warn(`[AutoSAP] ⚠️ Error actualizando campos HBT en asiento ${transNum}:`, err?.message || err);
    }
}

async function fallbackADraft(payload: AutoSapPayload, reason: string): Promise<AutoSapResult> {
    console.log(`[AutoSAP] [${payload.nroFactura}] → Preliminar manual (${reason})`);
    const draftRes = await createSapDraft(payload);
    return {
        ...draftRes,
        autoPosted: false,
        fallbackReason: reason,
    };
}

/**
 * Evalúa si una factura aprobada cumple TODAS las reglas de contabilización automática en SAP.
 * - Si cumple: crea Factura de Proveedores definitiva (POST /PurchaseInvoices), usando:
 *     * Fecha de emisión del XML (DocDate / TaxDate)
 *     * Consecutivo manual (Series: -1, HandWritten: tYES, DocNum)
 *     * Copiar de Entrada de Mercancías (BaseType: 20) si usa Cuenta Puente Proveedores
 *     * 0 retenciones (autorretenedor) o 1 sola retención en la fuente (SAP valida base mínima)
 * - Si NO cumple alguna regla o SAP rechaza la contabilización: cae automáticamente a createSapDraft (preliminar).
 */
export async function procesarContabilizacionOSapDraft(payload: AutoSapPayload): Promise<AutoSapResult> {
    const {
        nit,
        total,
        distribuciones,
        anticipo,
        anticipoTexto,
        observations,
        nroFactura,
        itemId,
        consecutivo,
        proveedorName,
        docCurrency,
        entradasMercancia,
        datosXml,
    } = payload;

    // 1. Excluir Notas Crédito
    if (/^NC(?:CP|[-\d\s])/i.test(String(nroFactura || '').trim())) {
        return fallbackADraft(payload, 'Nota Crédito siempre va a preliminar');
    }

    // 2. Excluir Anticipos y Compras con Tarjeta
    const anticipoLower = String(anticipoTexto || anticipo || '').toLowerCase();
    if (
        anticipo === 't' ||
        anticipoLower === 'true' ||
        anticipoLower.includes('con anticipo') ||
        anticipoLower.includes('tarjeta')
    ) {
        return fallbackADraft(payload, 'Factura con anticipo o compra con tarjeta');
    }

    // 3. Excluir Moneda Extranjera (USD u otra distinta de COP)
    const moneda = String(docCurrency || datosXml?.moneda || 'COP').trim().toUpperCase();
    if (moneda && moneda !== 'COP' && moneda !== '$') {
        return fallbackADraft(payload, `Moneda extranjera (${moneda})`);
    }

    // 4. Verificar lista blanca del tercero en Supabase (proveedores.contabilizacion_automatica)
    const habilitado = await proveedorHabilitadoAutoContabilizacion(nit);
    if (!habilitado) {
        return fallbackADraft(payload, 'Proveedor no activado en lista de Contabilización Automática');
    }

    // 5. Obtener metadatos XML (si no estaban guardados en datos_xml, consultar en vivo a Facture y luego fallback PDF)
    let xmlMeta: DatosXmlFactura | null = datosXml || null;
    if (!xmlMeta?.fecha_emision || xmlMeta.iva === null || xmlMeta.iva === undefined) {
        const fetchedXml = await consultarDatosXmlEnFacture(nroFactura, nit, itemId);
        if (fetchedXml) {
            xmlMeta = {
                ...fetchedXml,
                ...(xmlMeta?.fecha_emision ? { fecha_emision: xmlMeta.fecha_emision } : {}),
            };
        }
    }

    if (!xmlMeta?.fecha_emision || xmlMeta.iva === null || xmlMeta.iva === undefined) {
        const pdfMeta = await extraerDatosDePdfFallback(itemId);
        if (pdfMeta) {
            xmlMeta = {
                ...(xmlMeta || {}),
                fecha_emision: xmlMeta?.fecha_emision || pdfMeta.fecha_emision || null,
                iva: (xmlMeta?.iva !== null && xmlMeta?.iva !== undefined) ? xmlMeta.iva : (pdfMeta.iva ?? null),
                subtotal: xmlMeta?.subtotal ?? pdfMeta.subtotal ?? null,
                total_xml: xmlMeta?.total_xml ?? pdfMeta.total_xml ?? null,
                moneda: xmlMeta?.moneda || pdfMeta.moneda || 'COP',
                ...(pdfMeta.es_nota_credito ? { es_nota_credito: true } : {}),
                ...(pdfMeta.fuente_ocr ? { fuente_ocr: pdfMeta.fuente_ocr } : {}),
            };
            if (itemId && !isNaN(Number(itemId))) {
                try {
                    await supabaseAdmin.from('Registro_Facturas').update({ datos_xml: xmlMeta }).eq('ID', Number(itemId));
                } catch {}
            }
        }
    }

    if (xmlMeta?.es_nota_credito) {
        return fallbackADraft(payload, 'Nota Crédito detectada en documento (siempre va a preliminar)');
    }

    // Re-validar moneda con el XML real
    const monedaXml = String(docCurrency || xmlMeta?.moneda || 'COP').trim().toUpperCase();
    if (monedaXml && monedaXml !== 'COP' && monedaXml !== '$') {
        return fallbackADraft(payload, `Moneda extranjera (${monedaXml})`);
    }

    const fechaEmision = xmlMeta?.fecha_emision && /^\d{4}-\d{2}-\d{2}$/.test(xmlMeta.fecha_emision)
        ? xmlMeta.fecha_emision
        : null;
    if (!fechaEmision) {
        return fallbackADraft(payload, 'Sin fecha de emisión en XML ni PDF');
    }

    // 6. Autenticar en SAP y validar tercero, retenciones, duplicados y líneas
    const loginUrl = process.env.SAP_API_URL || 'https://200.7.96.194:50000/b1s/v1/Login';
    const baseUrl = loginUrl.replace('/Login', '');

    let password = (process.env.SAP_PASSWORD || '2023Fir#.*').trim();
    if (password === '2023Fir' || password === '"2023Fir') {
        password = '2023Fir#.*';
    }

    let cookieHeader = '';
    try {
        const loginRes = await sapRequestWithRetry(loginUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                CompanyDB: (process.env.SAP_COMPANY_DB || 'Firplak_SA').trim(),
                Password: password,
                UserName: (process.env.SAP_USERNAME || 'manager').trim(),
                Language: 23,
            }),
        });
        if (loginRes.status !== 200) {
            return fallbackADraft(payload, `No se pudo autenticar en SAP (${loginRes.status})`);
        }
        const setCookies = loginRes.headers['set-cookie'];
        cookieHeader = Array.isArray(setCookies)
            ? setCookies.map((c: string) => c.split(';')[0]).join('; ')
            : (loginRes.data?.SessionId ? `B1SESSION=${loginRes.data.SessionId}` : '');
    } catch (err: any) {
        return fallbackADraft(payload, `Error de login SAP: ${err?.message}`);
    }

    const authHeaders: Record<string, string> = {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
    };

    try {
        // 6.1 Buscar CardCode de proveedor y sus retenciones en SAP
        const { nitFilter, allowedNumericNits } = construirVariantesNit(nit);
        const bpUrl = `${baseUrl}/BusinessPartners?$filter=CardType eq 'cSupplier' and Valid eq 'tYES' and ${nitFilter}&$select=CardCode,CardName,FederalTaxID,SubjectToWithholdingTax,BPWithholdingTaxCollection`;
        const bpRes = await sapRequestWithRetry(encodeURI(bpUrl), { method: 'GET', headers: authHeaders });
        if (bpRes.status !== 200) {
            return fallbackADraft(payload, `Error consultando proveedor en SAP (${bpRes.status})`);
        }

        const bps: any[] = (bpRes.data?.value || []).filter((bp: any) => {
            const fedNum = String(bp.FederalTaxID || '').replace(/\D/g, '');
            const codeNum = String(bp.CardCode || '').split('-')[0].replace(/\D/g, '');
            return allowedNumericNits.has(fedNum) || allowedNumericNits.has(codeNum) || !fedNum;
        });

        if (bps.length === 0) {
            return fallbackADraft(payload, `Proveedor con NIT ${nit} no encontrado en SAP`);
        }

        // Regla de negocio SAP Firplak:
        // - Cuenta Puente Proveedores (inventario) → priorizar CardCode PN
        // - Gastos / servicios / compras fuera de inventario → priorizar CardCode AC
        const isCuentaPuente = tieneCuentaPuenteProveedores(distribuciones);
        const selectedBp = isCuentaPuente
            ? (bps.find((b) => String(b.CardCode).startsWith('PN')) || bps[0])
            : (bps.find((b) => String(b.CardCode).startsWith('AC')) || bps[0]);
        const cardCode = String(selectedBp.CardCode);
        const cardName = String(selectedBp.CardName || proveedorName || 'N/A');

        // 6.2 Validar retenciones del proveedor en SAP (0 = autorretenedor, 1 = ReteFuente permitida)
        const rawWtCodes: string[] = Array.from(
            new Set(
                (selectedBp.BPWithholdingTaxCollection || [])
                    .map((w: any) => String(w.WTCode || '').trim())
                    .filter(Boolean)
            )
        );

        let activeWtCodes = rawWtCodes;
        const wtBaseMinMap = new Map<string, number>();
        const wtRateMap = new Map<string, number>();
        const wtAccountMap = new Map<string, string>();
        if (rawWtCodes.length > 0) {
            const wtFilter = rawWtCodes.map((c) => `WTCode eq '${c.replace(/'/g, "''")}'`).join(' or ');
            const wtRes = await sapRequestWithRetry(
                encodeURI(`${baseUrl}/WithholdingTaxCodes?$filter=${wtFilter}&$select=WTCode,Inactive,U_HBT_BasMin,MinimumTaxableAmount,BaseAmount,Account`),
                { method: 'GET', headers: authHeaders }
            );
            if (wtRes.status === 200) {
                const activeSet = new Set<string>();
                for (const w of wtRes.data?.value || []) {
                    if (w.Inactive !== 'tYES') {
                        const code = String(w.WTCode);
                        activeSet.add(code);
                        const baseMin = Number(w.U_HBT_BasMin) || Number(w.MinimumTaxableAmount) || 0;
                        wtBaseMinMap.set(code, baseMin);
                        wtRateMap.set(code, Number(w.BaseAmount) || 0);
                        if (w.Account) wtAccountMap.set(code, String(w.Account));
                    }
                }
                activeWtCodes = rawWtCodes.filter((c) => activeSet.has(c));
            }
        }

        const reglasProveedor = await obtenerReglasRetencionProveedor(nit);
        const usaReglasPorCuenta = reglasProveedor.length > 0;
        const wtSubBasePorRegla = new Map<string, number>();

        if (usaReglasPorCuenta) {
            const reglaPorCuenta = new Map<string, string[]>();
            for (const r of reglasProveedor) {
                reglaPorCuenta.set(r.cuenta_contable, r.wt_codes);
            }

            const distList = Array.isArray(distribuciones) ? distribuciones : [];
            if (distList.length === 0) {
                return fallbackADraft(payload, 'Sin distribuciones para evaluar reglas de retención por cuenta');
            }

            const activeWtSet = new Set(activeWtCodes);
            for (const dist of distList) {
                const rawAccount = String(dist.cuenta || '').trim();
                const acctMatch = rawAccount.match(/^(\d+)/);
                const accountCode = acctMatch ? acctMatch[1] : rawAccount;
                const matchedCodes = resolverReglaPorCuenta(accountCode, reglaPorCuenta);
                if (!matchedCodes) {
                    return fallbackADraft(
                        payload,
                        `Cuenta ${accountCode} sin regla de retención matriculada para NIT ${nit}`
                    );
                }
                const codes = matchedCodes;
                const lineVal = Number(dist.valor) || (distList.length === 1 ? (Number(total) || 0) : 0);
                const lineCc = String(dist.centroCosto || dist.centroCostos || '').trim();
                for (const code of codes) {
                    if (!activeWtSet.has(code)) {
                        return fallbackADraft(
                            payload,
                            `Retención ${code} de la regla no está activa en SAP para ${cardCode}`
                        );
                    }
                    // Territorialidad ICA: omitir ICB* fuera de Bogotá e ICC* fuera de Cali
                    if (!esIcaTerritorialAplicable(code, [lineCc])) {
                        console.log(`[AutoSAP] [${nroFactura}] Omitiendo ${code} por territorialidad (CC="${lineCc || 'N/A'}")`);
                        continue;
                    }
                    // Coherencia tributaria: no aplicar retención de compras sobre cuentas de servicios/honorarios
                    if (esRetencionCompras(code) && esCuentaServiciosPura(accountCode)) {
                        return fallbackADraft(
                            payload,
                            `Inconsistencia tributaria: retención de compras (${code}) sobre cuenta de servicios (${accountCode})`
                        );
                    }
                    wtSubBasePorRegla.set(code, (wtSubBasePorRegla.get(code) || 0) + lineVal);
                }
            }
        } else {
            const rfCodes = activeWtCodes.filter(esReteFuentePermitida);
            const icaCodes = activeWtCodes.filter(esReteIcaPermitida);
            const otherCodes = activeWtCodes.filter((c) => !esReteFuentePermitida(c) && !esReteIcaPermitida(c));

            const combinacionPermitida =
                otherCodes.length === 0 &&
                (activeWtCodes.length === 0 ||
                    activeWtCodes.length === 1 ||
                    (activeWtCodes.length === 2 && rfCodes.length === 1 && icaCodes.length === 1));

            if (!combinacionPermitida) {
                return fallbackADraft(
                    payload,
                    `Combinación de retenciones requiere revisión manual (${activeWtCodes.join(', ')})`
                );
            }
        }

        // 6.3 Verificar que no exista ya la factura contabilizada en SAP (anti-duplicado)
        const escapedNum = String(nroFactura || '').replace(/'/g, "''");
        const dupRes = await sapRequestWithRetry(
            encodeURI(`${baseUrl}/PurchaseInvoices?$filter=CardCode eq '${cardCode.replace(/'/g, "''")}' and NumAtCard eq '${escapedNum}' and Cancelled eq 'tNO' and CancelStatus eq 'csNo'&$select=DocEntry,DocNum,TransNum`),
            { method: 'GET', headers: authHeaders }
        );
        if (dupRes.status === 200 && (dupRes.data?.value || []).length > 0) {
            const existingInv = dupRes.data.value[0];
            console.log(`[AutoSAP] [${nroFactura}] Ya existe contabilizada en SAP (DocEntry=${existingInv.DocEntry}, DocNum=${existingInv.DocNum})`);
            if (itemId && !isNaN(Number(itemId))) {
                try {
                    await supabaseAdmin
                        .from('Registro_Facturas')
                        .update({
                            Gestion_Contabilidad: 'Procesado',
                            FechaProcesado: new Date().toISOString(),
                            DigitadoPor: 'Contabilización Automática',
                            updated_at: new Date().toISOString(),
                        })
                        .eq('ID', Number(itemId));
                } catch (upErr: any) {
                    console.warn(`[AutoSAP] [${nroFactura}] Error marcando Procesado (alreadyExists):`, upErr?.message || upErr);
                }
            }
            return {
                success: true,
                autoPosted: true,
                alreadyExists: true,
                invoiceId: existingInv.DocEntry,
                docNum: existingInv.DocNum,
                transNum: existingInv.TransNum,
                cardCode,
                wtCode: activeWtCodes[0] || null,
            };
        }

        // 6.4 Construir DocumentLines y DocumentAdditionalExpenses (Cuenta Puente → Copiar de IR | Gastos/Servicios → Artículos + validación IVA)
        const documentLines: any[] = [];
        const documentAdditionalExpenses: any[] = [];
        const invoiceSubtotal = Number(total) || Number(xmlMeta?.subtotal) || 0;
        let sapGrossExpected: number | null = null;

        if (isCuentaPuente) {
            const entradas = normalizarEntradasMercancia(entradasMercancia);
            if (entradas.length === 0) {
                return fallbackADraft(payload, 'Cuenta Puente sin Entrada de Mercancías (IR) asociada');
            }

            let sumEntriesSubtotal = 0;
            let sumEntriesGross = 0;
            for (const ent of entradas) {
                let docEntryToUse = ent.docEntry;
                if (!docEntryToUse && ent.docNum) {
                    const lookupRes = await sapRequestWithRetry(
                        encodeURI(`${baseUrl}/PurchaseDeliveryNotes?$filter=DocNum eq ${Number(ent.docNum)} and DocumentStatus eq 'bost_Open'&$select=DocEntry`),
                        { method: 'GET', headers: authHeaders }
                    );
                    docEntryToUse = lookupRes.data?.value?.[0]?.DocEntry;
                }
                if (!docEntryToUse) {
                    return fallbackADraft(payload, `No se encontró Entrada de Mercancías abierta IR ${ent.docNum} en SAP`);
                }

                const pdnRes = await sapRequestWithRetry(
                    `${baseUrl}/PurchaseDeliveryNotes(${docEntryToUse})?$select=DocEntry,DocNum,CardCode,DocumentStatus,DocTotal,VatSum,DocumentLines,DocumentAdditionalExpenses`,
                    { method: 'GET', headers: authHeaders }
                );
                if (pdnRes.status !== 200 || pdnRes.data?.DocumentStatus !== 'bost_Open') {
                    return fallbackADraft(payload, `Entrada IR ${ent.docNum} no está abierta en SAP`);
                }
                if (String(pdnRes.data.CardCode) !== cardCode) {
                    return fallbackADraft(payload, `Entrada IR ${ent.docNum} pertenece a otro CardCode (${pdnRes.data.CardCode})`);
                }

                const openLines = (pdnRes.data.DocumentLines || []).filter((l: any) => l.LineStatus === 'bost_Open');
                if (openLines.length === 0) {
                    return fallbackADraft(payload, `Entrada IR ${ent.docNum} no tiene líneas abiertas`);
                }

                sumEntriesSubtotal += (Number(pdnRes.data.DocTotal) || 0) - (Number(pdnRes.data.VatSum) || 0);
                sumEntriesGross += Number(pdnRes.data.DocTotal) || 0;
                for (const line of openLines) {
                    documentLines.push({
                        BaseType: 20,
                        BaseEntry: Number(pdnRes.data.DocEntry),
                        BaseLine: Number(line.LineNum),
                    });
                }

                // Copiar también los Gastos Adicionales abiertos de la Entrada de Mercancías (SAP SL no los copia automáticamente con BaseType: 20)
                const openExpenses = (pdnRes.data.DocumentAdditionalExpenses || []).filter(
                    (e: any) => e.Status === 'bost_Open' && Number(e.LineTotal || 0) !== 0
                );
                for (const exp of openExpenses) {
                    const expenseItem: any = {
                        BaseDocType: 20,
                        BaseDocEntry: Number(pdnRes.data.DocEntry),
                        BaseDocLine: Number(exp.LineNum),
                        ExpenseCode: Number(exp.ExpenseCode),
                        LineTotal: Number(exp.LineTotal),
                    };
                    if (exp.TaxCode) expenseItem.TaxCode = exp.TaxCode;
                    if (exp.TaxLiable) expenseItem.TaxLiable = exp.TaxLiable;
                    if (exp.WTLiable) expenseItem.WTLiable = exp.WTLiable;
                    if (exp.DistributionMethod) expenseItem.DistributionMethod = exp.DistributionMethod;
                    if (exp.Stock) expenseItem.Stock = exp.Stock;
                    if (exp.Remarks) expenseItem.Remarks = exp.Remarks;
                    if (exp.Project) expenseItem.Project = exp.Project;
                    if (exp.DistributionRule) expenseItem.DistributionRule = exp.DistributionRule;
                    if (exp.DistributionRule2) expenseItem.DistributionRule2 = exp.DistributionRule2;
                    if (exp.DistributionRule3) expenseItem.DistributionRule3 = exp.DistributionRule3;
                    if (exp.DistributionRule4) expenseItem.DistributionRule4 = exp.DistributionRule4;
                    if (exp.DistributionRule5) expenseItem.DistributionRule5 = exp.DistributionRule5;
                    documentAdditionalExpenses.push(expenseItem);
                }
            }

            // Regla confirmada: si el valor de la Cuenta Puente difiere del de la Entrada IR (> $100) → preliminar
            if (Math.abs(sumEntriesSubtotal - invoiceSubtotal) > 100) {
                return fallbackADraft(
                    payload,
                    `Subtotal factura (${invoiceSubtotal}) difiere del subtotal de la(s) entrada(s) IR (${Math.round(sumEntriesSubtotal)})`
                );
            }
            sapGrossExpected = Math.round(sumEntriesGross * 100) / 100;
        } else {
            // Gastos / Servicios: mapear contra Articulos y validar IVA exacto contra datosXml.iva
            const [articulosRes, ccRes] = await Promise.all([
                supabaseAdmin.from('Articulos').select('ItemCode, Dscription, TaxCode, AcctCode'),
                supabaseAdmin.from('Centro_costos').select('codigo, "Título"'),
            ]);
            const articulos = articulosRes.data || [];
            const ccCatalog = ccRes.data || [];

            const usedTaxCodes = new Set<string>();
            const pendingLines: any[] = [];

            for (const dist of distribuciones || []) {
                const rawAccount = String(dist.cuenta || '').trim();
                const acctMatch = rawAccount.match(/^(\d+)/);
                const accountCode = acctMatch ? acctMatch[1] : rawAccount;
                const mapped = articulos.find((a: any) => String(a.AcctCode) === String(accountCode));
                if (!mapped || !mapped.ItemCode) {
                    return fallbackADraft(payload, `Cuenta ${accountCode} sin artículo asociado en Supabase`);
                }

                const taxCode = String(mapped.TaxCode || 'IVADC3').substring(0, 8);
                usedTaxCodes.add(taxCode);

                const rawCC = String(dist.centroCosto || dist.centroCostos || '').trim();
                let costCenter = '';
                if (rawCC && !rawCC.toLowerCase().includes('no aplica') && !rawCC.toLowerCase().startsWith('n/a')) {
                    const matchedCC = ccCatalog.find(
                        (c: any) =>
                            `${c.codigo ? c.codigo + ' - ' : ''}${c['Título']}` === rawCC ||
                            c.codigo === rawCC.split(' - ')[0]?.trim()
                    );
                    costCenter = matchedCC?.codigo || rawCC.split(' - ')[0]?.trim() || '';
                }

                const numericValor = Number(dist.valor) || 0;
                pendingLines.push({
                    ItemCode: String(mapped.ItemCode).substring(0, 50),
                    ItemDescription: String(mapped.Dscription || `FACTURA ${nroFactura}`).substring(0, 100),
                    AccountCode: String(mapped.AcctCode || accountCode).substring(0, 50),
                    ...(costCenter
                        ? {
                              CostingCode: String(costCenter).substring(0, 8),
                              U_CentroCostos: String(costCenter).substring(0, 30),
                          }
                        : {}),
                    Quantity: 1,
                    UnitPrice: numericValor,
                    LineTotal: numericValor,
                    TaxCode: taxCode,
                });
            }

            if (pendingLines.length === 0) {
                return fallbackADraft(payload, 'Sin líneas de distribución válidas');
            }

            // Conservar decimales exactos del XML si las líneas solo difieren por redondeo de centavos (<= $1)
            const xmlSubExact = xmlMeta?.subtotal != null ? Math.round(Number(xmlMeta.subtotal) * 100) / 100 : null;
            if (xmlSubExact && xmlSubExact > 0) {
                const sumPending = Math.round(pendingLines.reduce((acc, l) => acc + (Number(l.LineTotal) || 0), 0) * 100) / 100;
                const centDiff = Math.round((xmlSubExact - sumPending) * 100) / 100;
                if (Math.abs(centDiff) >= 0.01 && Math.abs(centDiff) <= 1.0) {
                    const lastLine = pendingLines[pendingLines.length - 1];
                    const adjustedVal = Math.round(((Number(lastLine.LineTotal) || 0) + centDiff) * 100) / 100;
                    if (adjustedVal > 0) {
                        lastLine.UnitPrice = adjustedVal;
                        lastLine.LineTotal = adjustedVal;
                        console.log(`[AutoSAP] [${nroFactura}] Ajustando centavos según subtotal XML exacto (${sumPending} → ${xmlSubExact}, diff ${centDiff > 0 ? '+' : ''}${centDiff})`);
                    }
                }
            }

            // Consultar tarifas reales de los TaxCodes en SAP para validar contra el IVA del XML
            const tcFilter = Array.from(usedTaxCodes)
                .map((c) => `Code eq '${c.replace(/'/g, "''")}'`)
                .join(' or ');
            const tcRes = await sapRequestWithRetry(
                encodeURI(`${baseUrl}/SalesTaxCodes?$filter=${tcFilter}&$select=Code,Rate`),
                { method: 'GET', headers: authHeaders }
            );
            if (tcRes.status !== 200) {
                return fallbackADraft(payload, 'No se pudo consultar tarifas de TaxCode en SAP');
            }

            const rateMap = new Map<string, number>();
            for (const tc of tcRes.data?.value || []) {
                rateMap.set(String(tc.Code), Number(tc.Rate) || 0);
            }

            let expectedVat = 0;
            for (const line of pendingLines) {
                const rate = rateMap.get(line.TaxCode);
                if (rate === undefined) {
                    return fallbackADraft(payload, `TaxCode ${line.TaxCode} no encontrado en SAP`);
                }
                expectedVat += (Number(line.LineTotal) * rate) / 100;
            }

            // Si el XML/PDF indica IVA = 0 (o no trae bloque de IVA) y total_xml coincide con el subtotal (±$100),
            // inferimos factura excluida/no responsable de IVA y asignamos IVADEX automáticamente en las líneas.
            let xmlIvaValue: number | null =
                xmlMeta?.iva !== null && xmlMeta?.iva !== undefined ? Number(xmlMeta.iva) : null;

            const sumPendingCheck = pendingLines.reduce((acc, l) => acc + (Number(l.LineTotal) || 0), 0);
            const totalXmlNum = xmlMeta?.total_xml !== null && xmlMeta?.total_xml !== undefined ? Number(xmlMeta.total_xml) : null;

            if (xmlIvaValue === null) {
                if (totalXmlNum !== null && Math.abs(totalXmlNum - sumPendingCheck) <= 100) {
                    xmlIvaValue = 0;
                } else {
                    return fallbackADraft(payload, 'Sin valor de IVA en XML para validar impuestos');
                }
            }

            if (xmlIvaValue === 0 && expectedVat > 0 && (totalXmlNum === null || Math.abs(totalXmlNum - sumPendingCheck) <= 100)) {
                for (const line of pendingLines) {
                    line.TaxCode = 'IVADEX';
                }
                expectedVat = 0;
                console.log(`[AutoSAP] [${nroFactura}] Factura sin IVA (xmlIva=0, total_xml=${totalXmlNum ?? 'N/A'} ≈ subtotal=${sumPendingCheck}) → aplicando IVADEX.`);
            }

            if (Math.abs(expectedVat - xmlIvaValue) > 100) {
                return fallbackADraft(
                    payload,
                    `IVA del XML ($${xmlIvaValue}) no coincide con el calculado por TaxCode ($${Math.round(expectedVat)})`
                );
            }

            const sumPendingFinal = pendingLines.reduce((acc, l) => acc + (Number(l.LineTotal) || 0), 0);
            sapGrossExpected = Math.round((sumPendingFinal + expectedVat) * 100) / 100;
            documentLines.push(...pendingLines);
        }

        // 6.5 Crear Factura de Proveedores definitiva en SAP (POST /PurchaseInvoices)
        const finalComments = String(observations || '').trim();
        const specialDueDate = obtenerFechaVencimientoEspecial(nit, fechaEmision);
        const invoiceBody: any = {
            DocType: 'dDocument_Items',
            CardCode: cardCode,
            NumAtCard: String(nroFactura || '').substring(0, 100),
            DocDate: fechaEmision,
            TaxDate: fechaEmision,
            ...(specialDueDate ? { DocDueDate: specialDueDate } : {}),
            DiscountPercent: 0,
            Comments: finalComments.substring(0, 250),
            DocumentLines: documentLines,
            ...(documentAdditionalExpenses.length > 0 ? { DocumentAdditionalExpenses: documentAdditionalExpenses } : {}),
            Series: -1,
            HandWritten: 'tYES',
        };

        // Aplicar redondeo automático en SAP si la diferencia contra el total del XML está dentro de ±$100
        const xmlTotalExact =
            xmlMeta?.total_xml !== null && xmlMeta?.total_xml !== undefined && Number(xmlMeta.total_xml) > 0
                ? Math.round(Number(xmlMeta.total_xml) * 100) / 100
                : null;
        if (sapGrossExpected !== null && xmlTotalExact !== null) {
            const roundingDiff = Math.round((xmlTotalExact - sapGrossExpected) * 100) / 100;
            if (Math.abs(roundingDiff) >= 0.01 && Math.abs(roundingDiff) <= 100) {
                invoiceBody.Rounding = 'tYES';
                invoiceBody.RoundingDiffAmount = roundingDiff;
                console.log(
                    `[AutoSAP] [${nroFactura}] Aplicando redondeo SAP (${roundingDiff > 0 ? '+' : ''}${roundingDiff}): SAP=${sapGrossExpected} → XML=${xmlTotalExact}`
                );
            }
        }

        const consecutivoValue = consecutivo
            ? parseInt(String(consecutivo), 10)
            : (itemId ? parseInt(String(itemId), 10) : null);
        if (consecutivoValue && !isNaN(consecutivoValue)) {
            invoiceBody.DocNum = consecutivoValue;
        }

        // Filtrar retenciones según la base mínima configurada en SAP (U_HBT_BasMin)
        // Si el proveedor usa reglas por cuenta, valida cada WTCode contra su propia sub-base
        // y soporta múltiples retenciones en la fuente simultáneas con bases parciales.
        let wtCodesAplicables: string[] = [];
        const wtCustomBaseMap = new Map<string, number>();

        if (usaReglasPorCuenta) {
            for (const [code, subBase] of wtSubBasePorRegla.entries()) {
                const baseMin = wtBaseMinMap.get(code) || 0;
                if (subBase > 0 && (baseMin <= 0 || subBase >= baseMin)) {
                    wtCodesAplicables.push(code);
                    wtCustomBaseMap.set(code, Math.round(subBase * 100) / 100);
                }
            }

            if (wtCodesAplicables.length > 0) {
                const hasPartialBases = wtCodesAplicables.some(
                    (code) => Math.abs((wtCustomBaseMap.get(code) || 0) - invoiceSubtotal) > 5
                );
                if (hasPartialBases) {
                    invoiceBody.WithholdingTaxDataCollection = wtCodesAplicables.map((WTCode) => {
                        const subBase = wtCustomBaseMap.get(WTCode) || invoiceSubtotal;
                        const rate = wtRateMap.get(WTCode) || 0;
                        const wtAmt = Math.round(((subBase * rate) / 100) * 100) / 100;
                        const hbtBaseRet = WTCode === 'RST' && xmlMeta?.iva != null && Number(xmlMeta.iva) > 0
                            ? Math.round(Number(xmlMeta.iva) * 100) / 100
                            : Math.round(subBase * 100) / 100;
                        return {
                            WTCode,
                            TaxableAmount: wtAmt,
                            WTAmount: wtAmt,
                            U_HBT_BaseRet: hbtBaseRet,
                            U_HBT_TipoCalculoRet: 'A',
                        };
                    });
                } else {
                    invoiceBody.WithholdingTaxDataCollection = wtCodesAplicables.map((WTCode) => {
                        const subBase = wtCustomBaseMap.get(WTCode) || invoiceSubtotal;
                        const hbtBaseRet = WTCode === 'RST' && xmlMeta?.iva != null && Number(xmlMeta.iva) > 0
                            ? Math.round(Number(xmlMeta.iva) * 100) / 100
                            : Math.round(subBase * 100) / 100;
                        return {
                            WTCode,
                            U_HBT_BaseRet: hbtBaseRet,
                            U_HBT_TipoCalculoRet: 'A',
                        };
                    });
                }
            }
        } else {
            const invoiceCostCenters = documentLines
                .map((l: any) => String(l.CostingCode || l.U_CentroCostos || '').trim())
                .filter(Boolean);
            const invoiceAccounts = documentLines
                .map((l: any) => String(l.AccountCode || '').trim())
                .filter(Boolean);

            wtCodesAplicables = activeWtCodes.filter((code) => {
                const terrSubBase = calcularSubBaseIcaTerritorial(code, documentLines);
                if (terrSubBase !== null) {
                    if (terrSubBase <= 0) {
                        console.log(`[AutoSAP] [${nroFactura}] Omitiendo ${code} por territorialidad (CCs=${invoiceCostCenters.join(',') || 'N/A'})`);
                        return false;
                    }
                    const baseMin = wtBaseMinMap.get(code) || 0;
                    if (baseMin > 0 && terrSubBase < baseMin) {
                        console.log(`[AutoSAP] [${nroFactura}] Omitiendo ${code}: sub-base territorial ($${terrSubBase}) < base mínima ($${baseMin})`);
                        return false;
                    }
                    wtCustomBaseMap.set(code, terrSubBase);
                    return true;
                }
                const baseMin = wtBaseMinMap.get(code) || 0;
                if (baseMin > 0 && invoiceSubtotal < baseMin) return false;
                wtCustomBaseMap.set(code, Math.round(invoiceSubtotal * 100) / 100);
                return true;
            });

            // Coherencia tributaria: no aplicar retención de compras sobre cuentas de servicios/honorarios
            const compraInconsistente = wtCodesAplicables.find(
                (code) => esRetencionCompras(code) && invoiceAccounts.some(esCuentaServiciosPura)
            );
            if (compraInconsistente) {
                const srvAcc = invoiceAccounts.find(esCuentaServiciosPura);
                return fallbackADraft(
                    payload,
                    `Inconsistencia tributaria: retención de compras (${compraInconsistente}) sobre cuenta de servicios (${srvAcc})`
                );
            }

            if (wtCodesAplicables.length > 0) {
                const hasPartialBases = wtCodesAplicables.some(
                    (code) => Math.abs((wtCustomBaseMap.get(code) ?? invoiceSubtotal) - invoiceSubtotal) > 5
                );
                if (hasPartialBases) {
                    invoiceBody.WithholdingTaxDataCollection = wtCodesAplicables.map((WTCode) => {
                        const subBase = wtCustomBaseMap.get(WTCode) ?? invoiceSubtotal;
                        const hbtBaseRet = WTCode === 'RST' && xmlMeta?.iva != null && Number(xmlMeta.iva) > 0
                            ? Math.round(Number(xmlMeta.iva) * 100) / 100
                            : Math.round(subBase * 100) / 100;
                        const rate = wtRateMap.get(WTCode) || 0;
                        const wtAmt = Math.round(((hbtBaseRet * rate) / 100) * 100) / 100;
                        return {
                            WTCode,
                            TaxableAmount: wtAmt,
                            WTAmount: wtAmt,
                            U_HBT_BaseRet: hbtBaseRet,
                            U_HBT_TipoCalculoRet: 'A',
                        };
                    });
                } else {
                    invoiceBody.WithholdingTaxDataCollection = wtCodesAplicables.map((WTCode) => {
                        const subBase = wtCustomBaseMap.get(WTCode) ?? invoiceSubtotal;
                        const hbtBaseRet = WTCode === 'RST' && xmlMeta?.iva != null && Number(xmlMeta.iva) > 0
                            ? Math.round(Number(xmlMeta.iva) * 100) / 100
                            : Math.round(subBase * 100) / 100;
                        return {
                            WTCode,
                            U_HBT_BaseRet: hbtBaseRet,
                            U_HBT_TipoCalculoRet: 'A',
                        };
                    });
                }
            }
        }

        console.log(
            `[AutoSAP] [${nroFactura}] Contabilizando factura definitiva (CardCode=${cardCode}, DocDate=${fechaEmision}, Base=${invoiceSubtotal}, WT=${wtCodesAplicables.join('+') || 'Sin retención'}, Puente=${isCuentaPuente})...`
        );

        let postRes = await sapRequestWithRetry(`${baseUrl}/PurchaseInvoices`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify(invoiceBody),
        });

        // Si SAP rechaza por la validación de precio vs Entrada de Mercancías (> 1000 pesos),
        // reintentar cambiando U_AutPrecioFacProv ('Validación E almacén vs Factur') a 'SI'
        if (postRes.status !== 201 && postRes.status !== 200) {
            const firstErr = String(postRes.data?.error?.message?.value || JSON.stringify(postRes.data || ''));
            if (/precio de item de factura superior al de la entrada de mcia/i.test(firstErr)) {
                console.log(`[AutoSAP] [${nroFactura}] Reintentando con U_AutPrecioFacProv='SI' por validación SP# de precio vs Entrada...`);
                invoiceBody.U_AutPrecioFacProv = 'SI';
                postRes = await sapRequestWithRetry(`${baseUrl}/PurchaseInvoices`, {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify(invoiceBody),
                });
            }
        }

        if (postRes.status !== 201 && postRes.status !== 200) {
            const sapErr = postRes.data?.error?.message?.value || JSON.stringify(postRes.data);
            console.warn(`[AutoSAP] [${nroFactura}] SAP rechazó PurchaseInvoices (${postRes.status}): ${sapErr}. Cayendo a preliminar.`);
            // Logout antes de fallback para no dejar sesión abierta
            await sapRequest(`${baseUrl}/Logout`, { method: 'POST', headers: { Cookie: cookieHeader } }).catch(() => {});
            cookieHeader = '';
            return fallbackADraft(payload, `SAP rechazó contabilización directa: ${sapErr}`);
        }

        const created = postRes.data;
        console.log(`[AutoSAP] [${nroFactura}] ✅ Contabilizada en SAP: DocEntry=${created.DocEntry}, DocNum=${created.DocNum}, TransNum=${created.TransNum}`);

        // 6.6 Marcar Procesado en Supabase INMEDIATAMENTE después de crear la factura en SAP
        // (antes del PATCH al asiento y Logout, para que nunca quede en 'Por Procesar' si ocurre un timeout posterior)
        if (itemId && !isNaN(Number(itemId))) {
            try {
                const { error: markErr } = await supabaseAdmin
                    .from('Registro_Facturas')
                    .update({
                        Gestion_Contabilidad: 'Procesado',
                        FechaProcesado: new Date().toISOString(),
                        DigitadoPor: 'Contabilización Automática',
                        updated_at: new Date().toISOString(),
                    })
                    .eq('ID', Number(itemId));
                if (markErr) {
                    console.warn(`[AutoSAP] [${nroFactura}] Error marcando Procesado en Supabase:`, markErr.message);
                }
            } catch (upErr: any) {
                console.warn(`[AutoSAP] [${nroFactura}] Excepción marcando Procesado en Supabase:`, upErr?.message || upErr);
            }
        }

        // 6.7 Completar campos de localización HBT en el asiento contable (U_HBT_Tercero, U_HBT_Impuesto, U_HBT_Base, U_HBT_TarRet)
        if (created?.TransNum) {
            await actualizarCamposHbtEnAsiento(
                baseUrl,
                authHeaders,
                created,
                cardCode,
                wtRateMap,
                wtAccountMap,
                wtCustomBaseMap.size > 0 ? wtCustomBaseMap : undefined
            );
        }

        return {
            success: true,
            autoPosted: true,
            invoiceId: created.DocEntry,
            docNum: created.DocNum,
            transNum: created.TransNum,
            cardCode,
            wtCode: wtCodesAplicables.length > 0 ? wtCodesAplicables.join(' + ') : null,
        };
    } finally {
        if (cookieHeader) {
            await sapRequest(`${baseUrl}/Logout`, {
                method: 'POST',
                headers: { Cookie: cookieHeader },
            }).catch(() => {});
        }
    }
}

/**
 * Contabilización automática en SAP para Documentos Soporte (serie DSE activa, sin IVA / IVADEX).
 * - Si cumple todas las validaciones: crea PurchaseInvoices definitivo en la serie DSE activa,
 *   aplica retenciones del tercero respetando U_HBT_BasMin y completa U_HBT_Tercero y campos HBT
 *   en el asiento contable. El documento queda listo en el Monitor de SGI/HBT como "Pendiente"
 *   para su transmisión a la DIAN.
 * - Si no cumple alguna regla o SAP rechaza: cae automáticamente a createSapDraft (preliminar).
 */
export async function procesarDocumentoSoporteOSapDraft(payload: AutoSapPayload): Promise<AutoSapResult> {
    const {
        nit,
        total,
        distribuciones,
        anticipo,
        anticipoTexto,
        observations,
        nroFactura,
        itemId,
        proveedorName,
        docCurrency,
        fechaCreacion,
    } = payload;

    // 1. Excluir Anticipos y Compras con Tarjeta
    const anticipoLower = String(anticipoTexto || anticipo || '').toLowerCase();
    if (
        anticipo === 't' ||
        anticipoLower === 'true' ||
        anticipoLower.includes('con anticipo') ||
        anticipoLower.includes('tarjeta')
    ) {
        return fallbackADraft(payload, 'Documento Soporte con anticipo o pago con tarjeta');
    }

    // 2. Excluir Moneda Extranjera
    const moneda = String(docCurrency || 'COP').trim().toUpperCase();
    if (moneda && moneda !== 'COP' && moneda !== '$') {
        return fallbackADraft(payload, `Moneda extranjera (${moneda})`);
    }

    // 3. Excluir Cuenta Puente Proveedores (Documento Soporte es de servicios/gastos directos)
    if (tieneCuentaPuenteProveedores(distribuciones)) {
        return fallbackADraft(payload, 'Documento Soporte con Cuenta Puente requiere revisión manual');
    }

    // 3.5 Verificar lista blanca del tercero en Supabase (proveedores.contabilizacion_automatica)
    const habilitado = await proveedorHabilitadoAutoContabilizacion(nit);
    if (!habilitado) {
        return fallbackADraft(payload, 'Proveedor no activado en lista de Contabilización Automática');
    }

    // Determinar fecha de contabilización a partir de la fecha_creacion del Documento Soporte
    const parseFechaColombia = (raw?: string | null): string | null => {
        if (!raw) return null;
        const s = String(raw).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        const d = new Date(s);
        if (isNaN(d.getTime())) return null;
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(d);
    };

    let fechaDocumento = parseFechaColombia(fechaCreacion);
    if (!fechaDocumento && itemId && !isNaN(Number(itemId))) {
        try {
            const { data: dsRow } = await supabaseAdmin
                .from('Documento_Soporte')
                .select('fecha_creacion, created_at')
                .eq('id', Number(itemId))
                .maybeSingle();
            fechaDocumento = parseFechaColombia(dsRow?.fecha_creacion || dsRow?.created_at);
        } catch {}
    }
    if (!fechaDocumento) {
        fechaDocumento = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
    }

    // 4. Autenticar en SAP
    const loginUrl = process.env.SAP_API_URL || 'https://200.7.96.194:50000/b1s/v1/Login';
    const baseUrl = loginUrl.replace('/Login', '');

    let password = (process.env.SAP_PASSWORD || '2023Fir#.*').trim();
    if (password === '2023Fir' || password === '"2023Fir') {
        password = '2023Fir#.*';
    }

    let cookieHeader = '';
    try {
        const loginRes = await sapRequestWithRetry(loginUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                CompanyDB: (process.env.SAP_COMPANY_DB || 'Firplak_SA').trim(),
                Password: password,
                UserName: (process.env.SAP_USERNAME || 'manager').trim(),
                Language: 23,
            }),
        });
        if (loginRes.status !== 200) {
            return fallbackADraft(payload, `No se pudo autenticar en SAP (${loginRes.status})`);
        }
        const setCookies = loginRes.headers['set-cookie'];
        cookieHeader = Array.isArray(setCookies)
            ? setCookies.map((c: string) => c.split(';')[0]).join('; ')
            : (loginRes.data?.SessionId ? `B1SESSION=${loginRes.data.SessionId}` : '');
    } catch (err: any) {
        return fallbackADraft(payload, `Error de login SAP: ${err?.message}`);
    }

    const authHeaders: Record<string, string> = {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
    };

    try {
        // 4.1 Buscar CardCode de proveedor en SAP (priorizar AC para Documentos Soporte)
        const { nitFilter, allowedNumericNits } = construirVariantesNit(nit);
        const bpUrl = `${baseUrl}/BusinessPartners?$filter=CardType eq 'cSupplier' and Valid eq 'tYES' and ${nitFilter}&$select=CardCode,CardName,FederalTaxID,SubjectToWithholdingTax,BPWithholdingTaxCollection`;
        const bpRes = await sapRequestWithRetry(encodeURI(bpUrl), { method: 'GET', headers: authHeaders });
        if (bpRes.status !== 200) {
            return fallbackADraft(payload, `Error consultando proveedor en SAP (${bpRes.status})`);
        }

        const bps: any[] = (bpRes.data?.value || []).filter((bp: any) => {
            const fedNum = String(bp.FederalTaxID || '').replace(/\D/g, '');
            const codeNum = String(bp.CardCode || '').split('-')[0].replace(/\D/g, '');
            return allowedNumericNits.has(fedNum) || allowedNumericNits.has(codeNum) || !fedNum;
        });

        if (bps.length === 0) {
            return fallbackADraft(payload, `Proveedor con NIT ${nit} no encontrado en SAP`);
        }

        const selectedBp = bps.find((b) => String(b.CardCode).startsWith('AC')) || bps[0];
        const cardCode = String(selectedBp.CardCode);
        const cardName = String(selectedBp.CardName || proveedorName || 'N/A');

        // 4.2 Anti-duplicado: verificar por consecutivo DSE guardado (o ID en Comments para registros previos)
        if (itemId && !payload.skipDuplicateCheck) {
            const consecNum = Number(String(payload.consecutivo || '').replace(/\D/g, ''));
            const dupFilter =
                consecNum > 0 && String(consecNum) !== String(itemId)
                    ? `CardCode eq '${cardCode.replace(/'/g, "''")}' and Cancelled eq 'tNO' and CancelStatus eq 'csNo' and (DocNum eq ${consecNum} or contains(Comments,'ID: ${String(itemId).replace(/'/g, "''")}'))`
                    : `CardCode eq '${cardCode.replace(/'/g, "''")}' and Cancelled eq 'tNO' and CancelStatus eq 'csNo' and contains(Comments,'ID: ${String(itemId).replace(/'/g, "''")}')`;
            const dupRes = await sapRequestWithRetry(
                encodeURI(`${baseUrl}/PurchaseInvoices?$filter=${dupFilter}&$select=DocEntry,DocNum,TransNum`),
                { method: 'GET', headers: authHeaders }
            );
            if (dupRes.status === 200 && (dupRes.data?.value || []).length > 0) {
                const existing = dupRes.data.value[0];
                console.log(`[AutoSAP-DS] [ID ${itemId}] Ya existe contabilizado en SAP (DocEntry=${existing.DocEntry}, DocNum=${existing.DocNum})`);
                return {
                    success: true,
                    autoPosted: true,
                    alreadyExists: true,
                    invoiceId: existing.DocEntry,
                    docNum: existing.DocNum,
                    transNum: existing.TransNum,
                    cardCode,
                };
            }
        }

        // 4.3 Obtener última serie DSE activa (objeto 18)
        const seriesRes = await sapRequestWithRetry(`${baseUrl}/SeriesService_GetDocumentSeries`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ DocumentTypeParams: { Document: '18' } }),
        });
        const dseSeriesList = (seriesRes.data?.value || [])
            .filter((s: any) => s.Locked !== 'tYES' && (String(s.Prefix || '').toUpperCase() === 'DSE' || /^DSE/i.test(String(s.Name || ''))))
            .sort((a: any, b: any) => Number(b.Series) - Number(a.Series));

        const activeDseSeries = dseSeriesList[0];
        if (!activeDseSeries?.Series) {
            return fallbackADraft(payload, 'No se encontró una serie DSE activa en SAP');
        }

        // 4.4 Validar retenciones del tercero en SAP
        const rawWtCodes: string[] = Array.from(
            new Set(
                (selectedBp.BPWithholdingTaxCollection || [])
                    .map((w: any) => String(w.WTCode || '').trim())
                    .filter(Boolean)
            )
        );

        let activeWtCodes = rawWtCodes;
        const wtBaseMinMap = new Map<string, number>();
        const wtRateMap = new Map<string, number>();
        const wtAccountMap = new Map<string, string>();
        if (rawWtCodes.length > 0) {
            const wtFilter = rawWtCodes.map((c) => `WTCode eq '${c.replace(/'/g, "''")}'`).join(' or ');
            const wtRes = await sapRequestWithRetry(
                encodeURI(`${baseUrl}/WithholdingTaxCodes?$filter=${wtFilter}&$select=WTCode,Inactive,U_HBT_BasMin,MinimumTaxableAmount,BaseAmount,Account`),
                { method: 'GET', headers: authHeaders }
            );
            if (wtRes.status === 200) {
                const activeSet = new Set<string>();
                for (const w of wtRes.data?.value || []) {
                    if (w.Inactive !== 'tYES') {
                        const code = String(w.WTCode);
                        activeSet.add(code);
                        const baseMin = Number(w.U_HBT_BasMin) || Number(w.MinimumTaxableAmount) || 0;
                        wtBaseMinMap.set(code, baseMin);
                        wtRateMap.set(code, Number(w.BaseAmount) || 0);
                        if (w.Account) wtAccountMap.set(code, String(w.Account));
                    }
                }
                activeWtCodes = rawWtCodes.filter((c) => activeSet.has(c));
            }
        }

        const reglasProveedor = await obtenerReglasRetencionProveedor(nit);
        const usaReglasPorCuenta = reglasProveedor.length > 0;
        const wtSubBasePorRegla = new Map<string, number>();

        if (usaReglasPorCuenta) {
            const reglaPorCuenta = new Map<string, string[]>();
            for (const r of reglasProveedor) {
                reglaPorCuenta.set(r.cuenta_contable, r.wt_codes);
            }

            const distList = Array.isArray(distribuciones) ? distribuciones : [];
            if (distList.length === 0) {
                return fallbackADraft(payload, 'Sin distribuciones para evaluar reglas de retención por cuenta');
            }

            const activeWtSet = new Set(activeWtCodes);
            for (const dist of distList) {
                const rawAccount = String(dist.cuenta || '').trim();
                const acctMatch = rawAccount.match(/^(\d+)/);
                const accountCode = acctMatch ? acctMatch[1] : rawAccount;
                const matchedCodes = resolverReglaPorCuenta(accountCode, reglaPorCuenta);
                if (!matchedCodes) {
                    return fallbackADraft(
                        payload,
                        `Cuenta ${accountCode} sin regla de retención matriculada para NIT ${nit}`
                    );
                }
                const codes = matchedCodes;
                const lineVal = Number(dist.valor) || (distList.length === 1 ? (Number(total) || 0) : 0);
                const lineCc = String(dist.centroCosto || dist.centroCostos || '').trim();
                for (const code of codes) {
                    if (!activeWtSet.has(code)) {
                        return fallbackADraft(
                            payload,
                            `Retención ${code} de la regla no está activa en SAP para ${cardCode}`
                        );
                    }
                    // Territorialidad ICA: omitir ICB* fuera de Bogotá e ICC* fuera de Cali
                    if (!esIcaTerritorialAplicable(code, [lineCc])) {
                        console.log(`[AutoSAP] [${nroFactura}] Omitiendo ${code} por territorialidad (CC="${lineCc || 'N/A'}")`);
                        continue;
                    }
                    // Coherencia tributaria: no aplicar retención de compras sobre cuentas de servicios/honorarios
                    if (esRetencionCompras(code) && esCuentaServiciosPura(accountCode)) {
                        return fallbackADraft(
                            payload,
                            `Inconsistencia tributaria: retención de compras (${code}) sobre cuenta de servicios (${accountCode})`
                        );
                    }
                    wtSubBasePorRegla.set(code, (wtSubBasePorRegla.get(code) || 0) + lineVal);
                }
            }
        } else {
            const rfCodes = activeWtCodes.filter(esReteFuentePermitida);
            const icaCodes = activeWtCodes.filter(esReteIcaPermitida);
            const otherCodes = activeWtCodes.filter((c) => !esReteFuentePermitida(c) && !esReteIcaPermitida(c));

            const combinacionPermitida =
                otherCodes.length === 0 &&
                (activeWtCodes.length === 0 ||
                    activeWtCodes.length === 1 ||
                    (activeWtCodes.length === 2 && rfCodes.length === 1 && icaCodes.length === 1));

            if (!combinacionPermitida) {
                return fallbackADraft(
                    payload,
                    `Combinación de retenciones requiere revisión manual (${activeWtCodes.join(', ')})`
                );
            }
        }

        // 4.5 Mapear líneas contra Articulos y Centro_costos (siempre TaxCode = 'IVADEX' en Documento Soporte)
        const [articulosRes, ccRes] = await Promise.all([
            supabaseAdmin.from('Articulos').select('ItemCode, Dscription, TaxCode, AcctCode'),
            supabaseAdmin.from('Centro_costos').select('codigo, "Título"'),
        ]);
        const articulos = articulosRes.data || [];
        const ccCatalog = ccRes.data || [];

        const documentLines: any[] = [];
        let linesTotal = 0;

        for (const dist of distribuciones || []) {
            const rawAccount = String(dist.cuenta || '').trim();
            const acctMatch = rawAccount.match(/^(\d+)/);
            const accountCode = acctMatch ? acctMatch[1] : rawAccount;
            const mapped = articulos.find((a: any) => String(a.AcctCode) === String(accountCode));
            if (!mapped || !mapped.ItemCode) {
                return fallbackADraft(payload, `Cuenta ${accountCode} sin artículo asociado en Supabase`);
            }

            const rawCC = String(dist.centroCosto || dist.centroCostos || '').trim();
            let costCenter = '';
            if (rawCC && !rawCC.toLowerCase().includes('no aplica') && !rawCC.toLowerCase().startsWith('n/a')) {
                const matchedCC = ccCatalog.find(
                    (c: any) =>
                        `${c.codigo ? c.codigo + ' - ' : ''}${c['Título']}` === rawCC ||
                        c.codigo === rawCC.split(' - ')[0]?.trim()
                );
                costCenter = matchedCC?.codigo || rawCC.split(' - ')[0]?.trim() || '';
            }

            const numericValor = Number(dist.valor) || 0;
            linesTotal += numericValor;
            documentLines.push({
                ItemCode: String(mapped.ItemCode).substring(0, 50),
                ItemDescription: String(mapped.Dscription || `DOCUMENTO SOPORTE ${itemId || ''}`).substring(0, 100),
                AccountCode: String(mapped.AcctCode || accountCode).substring(0, 50),
                ...(costCenter
                    ? {
                          CostingCode: String(costCenter).substring(0, 8),
                          U_CentroCostos: String(costCenter).substring(0, 30),
                      }
                    : {}),
                Quantity: 1,
                UnitPrice: numericValor,
                LineTotal: numericValor,
                TaxCode: 'IVADEX',
                WTLiable: 'tYES',
            });
        }

        if (documentLines.length === 0) {
            return fallbackADraft(payload, 'Documento Soporte sin líneas de distribución válidas');
        }

        const expectedTotal = Number(String(total || 0).replace(/[^0-9.-]/g, '')) || 0;
        if (expectedTotal > 0 && Math.abs(linesTotal - expectedTotal) > 50) {
            return fallbackADraft(
                payload,
                `Diferencia entre suma de distribuciones ($${Math.round(linesTotal)}) y valor total del Documento Soporte ($${Math.round(expectedTotal)})`
            );
        }

        const docSubtotal = linesTotal > 0 ? linesTotal : expectedTotal;

        // Filtrar retenciones según reglas por cuenta (si existen), territorialidad ICA y base mínima (U_HBT_BasMin)
        const dsCostCenters = documentLines
            .map((l: any) => String(l.CostingCode || l.U_CentroCostos || '').trim())
            .filter(Boolean);
        let wtCodesAplicables: string[] = [];
        const wtCustomBaseMap = new Map<string, number>();

        if (usaReglasPorCuenta) {
            for (const [code, subBase] of wtSubBasePorRegla.entries()) {
                const baseMin = wtBaseMinMap.get(code) || 0;
                if (subBase > 0 && (baseMin <= 0 || subBase >= baseMin)) {
                    wtCodesAplicables.push(code);
                    wtCustomBaseMap.set(code, Math.round(subBase * 100) / 100);
                }
            }
        } else {
            wtCodesAplicables = activeWtCodes.filter((code) => {
                const terrSubBase = calcularSubBaseIcaTerritorial(code, documentLines);
                if (terrSubBase !== null) {
                    if (terrSubBase <= 0) {
                        console.log(`[AutoSAP-DS] [ID ${itemId}] Omitiendo ${code} por territorialidad (CCs=${dsCostCenters.join(',') || 'N/A'})`);
                        return false;
                    }
                    const baseMin = wtBaseMinMap.get(code) || 0;
                    if (baseMin > 0 && terrSubBase < baseMin) {
                        console.log(`[AutoSAP-DS] [ID ${itemId}] Omitiendo ${code}: sub-base territorial ($${terrSubBase}) < base mínima ($${baseMin})`);
                        return false;
                    }
                    wtCustomBaseMap.set(code, terrSubBase);
                    return true;
                }
                const baseMin = wtBaseMinMap.get(code) || 0;
                if (baseMin > 0 && docSubtotal < baseMin) return false;
                wtCustomBaseMap.set(code, Math.round(docSubtotal * 100) / 100);
                return true;
            });
        }

        if (wtCodesAplicables.length === 0) {
            for (const line of documentLines) {
                line.WTLiable = 'tNO';
            }
        }

        // 4.6 Crear Documento Soporte definitivo en SAP (POST /PurchaseInvoices con serie DSE)
        const nextNumStr = String(activeDseSeries.NextNumber || nroFactura || itemId || '').substring(0, 100);
        const finalComments = String(observations || '').trim();
        const specialDueDateDs = obtenerFechaVencimientoEspecial(nit, fechaDocumento);

        const invoiceBody: any = {
            DocType: 'dDocument_Items',
            Series: Number(activeDseSeries.Series),
            CardCode: cardCode,
            NumAtCard: nextNumStr,
            DocDate: fechaDocumento,
            TaxDate: fechaDocumento,
            ...(specialDueDateDs ? { DocDueDate: specialDueDateDs } : {}),
            DiscountPercent: 0,
            Comments: finalComments.substring(0, 250),
            U_HBT_MedPag: '10',
            U_HBT_Tipo_Operacion: '10',
            U_HBT_FecEntEfec: fechaDocumento,
            U_HBT_DocNoTributar: '01-A',
            DocumentLines: documentLines,
        };

        if (wtCodesAplicables.length > 0) {
            const hasPartialBases = wtCodesAplicables.some(
                (code) => Math.abs((wtCustomBaseMap.get(code) ?? docSubtotal) - docSubtotal) > 5
            );
            if (hasPartialBases) {
                invoiceBody.WithholdingTaxDataCollection = wtCodesAplicables.map((WTCode) => {
                    const subBase = wtCustomBaseMap.get(WTCode) ?? docSubtotal;
                    const rate = wtRateMap.get(WTCode) || 0;
                    const wtAmt = Math.round(((subBase * rate) / 100) * 100) / 100;
                    return {
                        WTCode,
                        TaxableAmount: wtAmt,
                        WTAmount: wtAmt,
                        U_HBT_BaseRet: Math.round(subBase * 100) / 100,
                        U_HBT_TipoCalculoRet: 'A',
                    };
                });
            } else {
                invoiceBody.WithholdingTaxDataCollection = wtCodesAplicables.map((WTCode) => ({
                    WTCode,
                    U_HBT_BaseRet: Math.round((wtCustomBaseMap.get(WTCode) ?? docSubtotal) * 100) / 100,
                    U_HBT_TipoCalculoRet: 'A',
                }));
            }
        }

        console.log(
            `[AutoSAP-DS] [ID ${itemId}] Contabilizando Documento Soporte (CardCode=${cardCode}, Series=${activeDseSeries.Series}/${activeDseSeries.Name}, Fecha=${fechaDocumento}, Base=${docSubtotal}, WT=${wtCodesAplicables.join('+') || 'Sin retención'})...`
        );

        const postRes = await sapRequestWithRetry(`${baseUrl}/PurchaseInvoices`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify(invoiceBody),
        });

        if (postRes.status !== 201 && postRes.status !== 200) {
            const sapErr = postRes.data?.error?.message?.value || JSON.stringify(postRes.data);
            console.warn(`[AutoSAP-DS] [ID ${itemId}] SAP rechazó Documento Soporte (${postRes.status}): ${sapErr}. Cayendo a preliminar.`);
            await sapRequest(`${baseUrl}/Logout`, { method: 'POST', headers: { Cookie: cookieHeader } }).catch(() => {});
            cookieHeader = '';
            return fallbackADraft(payload, `SAP rechazó Documento Soporte: ${sapErr}`);
        }

        const created = postRes.data;
        console.log(`[AutoSAP-DS] [ID ${itemId}] ✅ Documento Soporte contabilizado en SAP: DocEntry=${created.DocEntry}, DocNum=${created.DocNum}, TransNum=${created.TransNum}`);

        // 4.7 Actualizar U_HBT_Tercero y campos HBT en el asiento contable
        if (created?.TransNum) {
            await actualizarCamposHbtEnAsiento(
                baseUrl,
                authHeaders,
                created,
                cardCode,
                wtRateMap,
                wtAccountMap,
                wtCustomBaseMap.size > 0 ? wtCustomBaseMap : undefined
            );
        }

        return {
            success: true,
            autoPosted: true,
            invoiceId: created.DocEntry,
            docNum: created.DocNum,
            transNum: created.TransNum,
            cardCode,
            wtCode: wtCodesAplicables.length > 0 ? wtCodesAplicables.join(' + ') : null,
        };
    } finally {
        if (cookieHeader) {
            await sapRequest(`${baseUrl}/Logout`, {
                method: 'POST',
                headers: { Cookie: cookieHeader },
            }).catch(() => {});
        }
    }
}

/**
 * Obtiene la TRM / tasa de cambio para (currency, fechaIso) en SAP.
 * Si SAP no la tiene registrada para esa fecha, consulta la tasa oficial (datos.gov.co para USD,
 * datos.gov.co + frankfurter.app histórico para EUR) y la registra en SAP vía SBOBobService_SetCurrencyRate.
 */
async function obtenerYAsegurarTrmEnSap(
    baseUrl: string,
    authHeaders: Record<string, string>,
    currency: string,
    fechaIso: string
): Promise<{ ok: boolean; rate?: number; error?: string }> {
    const cur = String(currency || 'USD').trim().toUpperCase();
    if (cur === 'COP' || cur === '$') {
        return { ok: true, rate: 1 };
    }

    const sapDate = fechaIso.replace(/-/g, ''); // YYYYMMDD

    // 1. Consultar si SAP ya tiene la tasa registrada para esa fecha
    try {
        const getRes = await sapRequestWithRetry(`${baseUrl}/SBOBobService_GetCurrencyRate`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ Currency: cur, Date: sapDate }),
        });
        if (getRes.status === 200) {
            const rawRate = typeof getRes.data === 'number' ? getRes.data : Number(getRes.data?.value ?? getRes.data);
            if (Number.isFinite(rawRate) && rawRate > 0) {
                console.log(`[AutoSAP-IMP] TRM encontrada en SAP para ${cur} (${fechaIso}): ${rawRate}`);
                return { ok: true, rate: rawRate };
            }
        }
    } catch (e: any) {
        console.warn(`[AutoSAP-IMP] No se encontró TRM en SAP para ${cur} (${fechaIso}):`, e?.message || e);
    }

    // 2. Consultar TRM oficial histórica en datos.gov.co (Superfinanciera)
    try {
        const apiDate = `${fechaIso}T00:00:00.000`;
        const usdUrl = `https://www.datos.gov.co/resource/32sa-8pi3.json?$where=vigenciadesde<='${apiDate}' AND vigenciahasta>='${apiDate}'`;
        let usdRate: number | null = null;

        const r1 = await fetch(usdUrl);
        if (r1.ok) {
            const d1 = await r1.json().catch(() => []);
            if (Array.isArray(d1) && d1.length > 0 && d1[0]?.valor) {
                usdRate = parseFloat(String(d1[0].valor));
            }
        }
        if (!usdRate || !Number.isFinite(usdRate)) {
            const r2 = await fetch(
                `https://www.datos.gov.co/resource/32sa-8pi3.json?$where=vigenciadesde<='${fechaIso}T23:59:59.999'&$order=vigenciadesde DESC&$limit=1`
            );
            if (r2.ok) {
                const d2 = await r2.json().catch(() => []);
                if (Array.isArray(d2) && d2.length > 0 && d2[0]?.valor) {
                    usdRate = parseFloat(String(d2[0].valor));
                }
            }
        }
        if (!usdRate || !Number.isFinite(usdRate) || usdRate <= 0) {
            return { ok: false, error: `No se pudo obtener TRM USD oficial para ${fechaIso}` };
        }

        let finalRate = Math.round(usdRate * 100) / 100;
        if (cur === 'EUR') {
            const crossRes = await fetch(`https://api.frankfurter.app/${fechaIso}?from=USD&to=EUR`);
            if (!crossRes.ok) {
                return { ok: false, error: `No se pudo obtener tasa histórica USD/EUR para ${fechaIso}` };
            }
            const crossData = await crossRes.json().catch(() => null);
            const eurFactor = Number(crossData?.rates?.EUR);
            if (!Number.isFinite(eurFactor) || eurFactor <= 0) {
                return { ok: false, error: `Tasa USD/EUR inválida para ${fechaIso}` };
            }
            finalRate = Math.round((usdRate / eurFactor) * 100) / 100;
        } else if (cur !== 'USD') {
            return { ok: false, error: `Moneda no soportada para TRM automática: ${cur}` };
        }

        // 3. Registrar la tasa en SAP para que acepte la factura en esa fecha
        const setRes = await sapRequestWithRetry(`${baseUrl}/SBOBobService_SetCurrencyRate`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
                Currency: cur,
                Rate: String(finalRate),
                RateDate: sapDate,
            }),
        });
        if (setRes.status !== 200 && setRes.status !== 204) {
            console.warn(`[AutoSAP-IMP] Advertencia cargando TRM en SAP (${setRes.status}):`, setRes.data);
        } else {
            console.log(`[AutoSAP-IMP] ✅ TRM ${cur} (${fechaIso}) registrada en SAP: ${finalRate}`);
        }

        return { ok: true, rate: finalRate };
    } catch (e: any) {
        return { ok: false, error: `Error obteniendo TRM para ${cur} (${fechaIso}): ${e?.message || e}` };
    }
}

/**
 * Descarga el PDF/imagen adjunto de Radicados_de_importacion y extrae fecha_emision, moneda y total vía Gemini Vision.
 */
async function extraerDatosRadicadoPdf(itemId?: string | number): Promise<DatosXmlFactura | null> {
    if (!itemId || isNaN(Number(itemId))) return null;
    try {
        const { data: row } = await supabaseAdmin
            .from('Radicados_de_importacion')
            .select('adjuntos_url, datos_ocr')
            .eq('id', Number(itemId))
            .maybeSingle();

        if (row?.datos_ocr?.fecha_emision && row?.datos_ocr?.total_xml != null) {
            return row.datos_ocr as DatosXmlFactura;
        }

        const rawUrl = String(row?.adjuntos_url || '').trim();
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;

        let fileBuffer: Buffer | null = null;
        if (rawUrl.includes('sharepoint.com')) {
            const spFile = await fetchSharePointFileByDirectUrl(rawUrl);
            if (spFile?.buffer) fileBuffer = Buffer.from(spFile.buffer);
        } else {
            const res = await fetch(rawUrl);
            if (res.ok) {
                const ab = await res.arrayBuffer();
                if (ab.byteLength > 100) fileBuffer = Buffer.from(ab);
            }
        }
        if (!fileBuffer) return null;

        const mimeType = detectarMimeTypeArchivo(fileBuffer, rawUrl);
        const geminiMeta = await extraerDatosConGeminiVision(fileBuffer, mimeType, itemId);
        if (!geminiMeta) return null;

        try {
            await supabaseAdmin
                .from('Radicados_de_importacion')
                .update({ datos_ocr: geminiMeta })
                .eq('id', Number(itemId));
        } catch {}

        return geminiMeta;
    } catch (e: any) {
        console.warn(`[AutoSAP-IMP] Error extrayendo PDF del radicado ${itemId}:`, e?.message || e);
        return null;
    }
}

/**
 * Contabilización automática en SAP para Radicados de Importación (USD, EUR o COP):
 * - Aplica a todos los radicados aprobados con proveedor del exterior (PE*).
 * - Lee fecha de emisión, moneda y total desde el PDF adjunto con Gemini Vision.
 * - Valida que el monto del radicado coincida con el total del PDF (tolerancia 1 USD/EUR o 50 COP).
 * - Obtiene (y registra si falta) la TRM exacta de la fecha de emisión de la factura.
 * - Contabiliza en cuenta 14650505 (Item ZZCC01-0162-000-0000), IVADEX, sin retenciones,
 *   consecutivo manual (3001XXX) y observaciones limpias tal como fueron digitadas.
 * - Si falta algún dato o falla alguna validación, cae automáticamente a preliminar (createSapDraft).
 */
export async function procesarRadicadoImportacionOSapDraft(payload: AutoSapPayload): Promise<AutoSapResult> {
    const {
        nit,
        total,
        distribuciones,
        anticipo,
        anticipoTexto,
        observations,
        nroFactura,
        itemId,
        consecutivo,
        docCurrency,
    } = payload;

    // 1. Excluir Notas Crédito
    if (/^NC(?:CP|[-\d\s])/i.test(String(nroFactura || '').trim())) {
        return fallbackADraft(payload, 'Nota Crédito de importación siempre va a preliminar');
    }

    // 2. Excluir Anticipos y Compras con Tarjeta
    const anticipoLower = String(anticipoTexto || anticipo || '').toLowerCase();
    if (
        anticipo === 't' ||
        anticipoLower === 'true' ||
        anticipoLower.includes('con anticipo') ||
        anticipoLower.includes('tarjeta')
    ) {
        return fallbackADraft(payload, 'Radicado con anticipo o tarjeta va a preliminar');
    }

    // 3. Leer PDF adjunto con Gemini Vision para obtener fecha de emisión, moneda y total
    const ocrMeta = await extraerDatosRadicadoPdf(itemId);
    if (ocrMeta?.es_nota_credito) {
        return fallbackADraft(payload, 'Nota Crédito detectada en PDF de importación');
    }

    const fechaEmision =
        ocrMeta?.fecha_emision && /^\d{4}-\d{2}-\d{2}$/.test(ocrMeta.fecha_emision)
            ? ocrMeta.fecha_emision
            : null;
    if (!fechaEmision) {
        return fallbackADraft(payload, 'No se pudo extraer fecha de emisión del PDF de importación');
    }

    // 4. Determinar moneda (prioridad: moneda seleccionada en el radicado -> moneda del PDF -> USD)
    const rawCur = String(docCurrency || ocrMeta?.moneda || 'USD').trim().toUpperCase();
    const monedaFinal = ['USD', 'EUR', 'COP'].includes(rawCur) ? rawCur : 'USD';

    // 5. Validar cruce de valor (Monto digitado en radicado vs Total leído en el PDF)
    const montoRadicado = Number(String(total ?? 0).replace(/[^0-9.-]/g, '')) || 0;
    if (montoRadicado <= 0) {
        return fallbackADraft(payload, 'Monto del radicado inválido o en cero');
    }
    if (ocrMeta?.total_xml != null && ocrMeta.total_xml > 0) {
        const tolerancia = monedaFinal === 'COP' ? 50 : 1;
        const diff = Math.abs(montoRadicado - ocrMeta.total_xml);
        if (diff > tolerancia) {
            return fallbackADraft(
                payload,
                `Diferencia de valor entre radicado (${montoRadicado} ${monedaFinal}) y PDF (${ocrMeta.total_xml})`
            );
        }
    }

    // 6. Autenticar en SAP
    const loginUrl = process.env.SAP_API_URL || 'https://200.7.96.194:50000/b1s/v1/Login';
    const baseUrl = loginUrl.replace('/Login', '');
    let password = (process.env.SAP_PASSWORD || '2023Fir#.*').trim();
    if (password === '2023Fir' || password === '"2023Fir') {
        password = '2023Fir#.*';
    }

    let cookieHeader = '';
    try {
        const loginRes = await sapRequestWithRetry(loginUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                CompanyDB: (process.env.SAP_COMPANY_DB || 'Firplak_SA').trim(),
                Password: password,
                UserName: (process.env.SAP_USERNAME || 'manager').trim(),
                Language: 23,
            }),
        });
        if (loginRes.status !== 200) {
            return fallbackADraft(payload, `No se pudo autenticar en SAP (${loginRes.status})`);
        }
        const setCookies = loginRes.headers['set-cookie'];
        cookieHeader = Array.isArray(setCookies)
            ? setCookies.map((c: string) => c.split(';')[0]).join('; ')
            : '';
        const authHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            Cookie: cookieHeader,
        };

        // 6.1 Buscar Socio de Negocio (priorizando PE* para importaciones)
        const { nitFilter, allowedNumericNits } = construirVariantesNit(nit);
        const bpUrl = `${baseUrl}/BusinessPartners?$filter=CardType eq 'cSupplier' and Valid eq 'tYES' and ${nitFilter}&$select=CardCode,CardName,CardType,FederalTaxID,Currency,Frozen`;
        const bpRes = await sapRequestWithRetry(encodeURI(bpUrl), { method: 'GET', headers: authHeaders });
        if (bpRes.status !== 200) {
            return fallbackADraft(payload, `Error consultando proveedor en SAP (${bpRes.status})`);
        }
        const suppliers: any[] = (bpRes.data?.value || []).filter((bp: any) => {
            if (bp.Frozen === 'tYES') return false;
            const fedNum = String(bp.FederalTaxID || '').replace(/\D/g, '');
            const codeNum = String(bp.CardCode || '').split('-')[0].replace(/\D/g, '');
            return allowedNumericNits.has(fedNum) || allowedNumericNits.has(codeNum) || !fedNum;
        });

        if (suppliers.length === 0) {
            return fallbackADraft(payload, `No se encontró socio de negocio proveedor en SAP para NIT ${nit}`);
        }
        const selectedBp =
            suppliers.find((s) => String(s.CardCode).toUpperCase().startsWith('PE')) ||
            suppliers.find((s) => String(s.CardCode).toUpperCase().startsWith('PN')) ||
            suppliers.find((s) => String(s.CardCode).toUpperCase().startsWith('AC')) ||
            suppliers[0];

        const cardCode = String(selectedBp.CardCode);

        // 6.2 Verificar si la factura ya existe en SAP (CardCode + NumAtCard)
        const safeRef = String(nroFactura || '').trim().replace(/'/g, "''");
        if (safeRef) {
            const dupFilter = encodeURIComponent(
                `CardCode eq '${cardCode.replace(/'/g, "''")}' and NumAtCard eq '${safeRef}' and Cancelled eq 'tNO' and CancelStatus eq 'csNo'`
            );
            const dupRes = await sapRequestWithRetry(
                `${baseUrl}/PurchaseInvoices?$filter=${dupFilter}&$select=DocEntry,DocNum,TransNum&$top=1`,
                { method: 'GET', headers: authHeaders }
            );
            const existing = dupRes.data?.value?.[0];
            if (existing) {
                console.log(`[AutoSAP-IMP] [${nroFactura}] Ya existe en SAP (DocEntry=${existing.DocEntry}, DocNum=${existing.DocNum}).`);
                if (itemId && !isNaN(Number(itemId))) {
                    await supabaseAdmin
                        .from('Radicados_de_importacion')
                        .update({
                            Gestion_Contabilidad: 'Procesado',
                            FechaProcesado: new Date().toISOString(),
                            DigitadoPor: 'Contabilización Automática',
                        })
                        .eq('id', Number(itemId));
                }
                return {
                    success: true,
                    autoPosted: true,
                    alreadyExists: true,
                    invoiceId: existing.DocEntry,
                    docNum: existing.DocNum,
                    transNum: existing.TransNum,
                    cardCode,
                    wtCode: null,
                };
            }
        }

        // 6.3 Obtener / asegurar TRM exacta para la fecha de emisión
        const trmRes = await obtenerYAsegurarTrmEnSap(baseUrl, authHeaders, monedaFinal, fechaEmision);
        if (!trmRes.ok || !trmRes.rate) {
            return fallbackADraft(payload, trmRes.error || `No se pudo obtener TRM para ${monedaFinal} (${fechaEmision})`);
        }

        // 6.4 Resolver cuenta y artículo (por defecto 14650505 / ZZCC01-0162-000-0000)
        let targetAccount = '14650505';
        if (Array.isArray(distribuciones) && distribuciones.length > 0) {
            const firstCuenta = String(distribuciones[0]?.cuenta || '');
            const accM = firstCuenta.match(/\b(\d{6,10})\b/);
            if (accM) targetAccount = accM[1];
        }
        let targetItemCode = 'ZZCC01-0162-000-0000';
        if (targetAccount !== '14650505') {
            const itemRes = await sapRequestWithRetry(
                `${baseUrl}/Items?$filter=${encodeURIComponent(`startswith(ItemCode,'ZZCC')`)}&$select=ItemCode,ItemName,ItemWarehouseInfoCollection&$top=200`,
                { method: 'GET', headers: authHeaders }
            );
            const matchedItem = (itemRes.data?.value || []).find((it: any) =>
                String(it.ItemName || '').includes(targetAccount)
            );
            if (matchedItem?.ItemCode) targetItemCode = matchedItem.ItemCode;
        }

        // 6.5 Construir POST /PurchaseInvoices con observaciones limpias y sin retenciones
        const cleanComments = String(observations || '').trim().substring(0, 250);
        const numericConsecutivo = Number(String(consecutivo || '').replace(/\D/g, ''));

        const invoiceBody: any = {
            DocType: 'dDocument_Items',
            CardCode: cardCode,
            NumAtCard: String(nroFactura || '').substring(0, 100),
            DocDate: fechaEmision,
            TaxDate: fechaEmision,
            DocCurrency: monedaFinal,
            ...(monedaFinal !== 'COP' ? { DocRate: trmRes.rate } : {}),
            DiscountPercent: 0,
            Comments: cleanComments,
            U_HBT_Tipo_Operacion: '10',
            U_HBT_FecEntEfec: fechaEmision,
            U_HBT_DocNoTributar: '01-A',
            DocumentLines: [
                {
                    ItemCode: targetItemCode,
                    AccountCode: targetAccount,
                    Quantity: 1,
                    UnitPrice: montoRadicado,
                    Currency: monedaFinal,
                    TaxCode: 'IVADEX',
                    WTLiable: 'tNO',
                },
            ],
        };

        if (numericConsecutivo > 0 && !isNaN(numericConsecutivo)) {
            invoiceBody.Series = -1;
            invoiceBody.HandWritten = 'tYES';
            invoiceBody.DocNum = numericConsecutivo;
        }

        console.log(
            `[AutoSAP-IMP] [${nroFactura}] Contabilizando importación (CardCode=${cardCode}, DocNum=${numericConsecutivo || 'auto'}, DocDate=${fechaEmision}, ${montoRadicado} ${monedaFinal}, TRM=${trmRes.rate}, Obs="${cleanComments}")...`
        );

        const postRes = await sapRequestWithRetry(`${baseUrl}/PurchaseInvoices`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify(invoiceBody),
        });

        if (postRes.status !== 201 && postRes.status !== 200) {
            const sapErr = postRes.data?.error?.message?.value || JSON.stringify(postRes.data);
            console.warn(`[AutoSAP-IMP] [${nroFactura}] SAP rechazó importación (${postRes.status}): ${sapErr}. Cayendo a preliminar.`);
            await sapRequest(`${baseUrl}/Logout`, { method: 'POST', headers: { Cookie: cookieHeader } }).catch(() => {});
            cookieHeader = '';
            return fallbackADraft(payload, `SAP rechazó importación: ${sapErr}`);
        }

        const created = postRes.data;
        console.log(`[AutoSAP-IMP] [${nroFactura}] ✅ Importación contabilizada en SAP: DocEntry=${created.DocEntry}, DocNum=${created.DocNum}, TransNum=${created.TransNum}`);

        // Marcar Procesado inmediatamente en Supabase tras crear la factura en SAP
        if (itemId && !isNaN(Number(itemId))) {
            try {
                await supabaseAdmin
                    .from('Radicados_de_importacion')
                    .update({
                        Gestion_Contabilidad: 'Procesado',
                        FechaProcesado: new Date().toISOString(),
                        DigitadoPor: 'Contabilización Automática',
                    })
                    .eq('id', Number(itemId));
            } catch (dbErr: any) {
                console.warn(`[AutoSAP-IMP] No se pudo marcar Procesado en Supabase para ID ${itemId}:`, dbErr?.message || dbErr);
            }
        }

        // Actualizar U_HBT_Tercero en el asiento contable
        if (created?.TransNum) {
            await actualizarCamposHbtEnAsiento(baseUrl, authHeaders, created, cardCode, new Map(), new Map());
        }

        return {
            success: true,
            autoPosted: true,
            invoiceId: created.DocEntry,
            docNum: created.DocNum,
            transNum: created.TransNum,
            cardCode,
            wtCode: null,
        };
    } finally {
        if (cookieHeader) {
            await sapRequest(`${baseUrl}/Logout`, {
                method: 'POST',
                headers: { Cookie: cookieHeader },
            }).catch(() => {});
        }
    }
}
