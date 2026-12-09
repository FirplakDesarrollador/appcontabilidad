export interface EntradaMercanciaSeleccionada {
    docEntry?: number;
    docNum: string;
    numAtCard?: string;
    docDate?: string;
    subtotal?: number;
    docTotal?: number;
    vatSum?: number;
    docCurrency?: string;
    cardCode?: string;
    comments?: string;
    manual?: boolean;
}

/**
 * Determina si una cuenta corresponde a Cuenta Puente Proveedores
 * (Nacional: 22050510 o Exterior: 22100510).
 */
export function esCuentaPuenteProveedores(cuenta?: string | null): boolean {
    if (!cuenta) return false;
    const upper = String(cuenta).trim().toUpperCase();
    return (
        upper.startsWith('22050510') ||
        upper.startsWith('22100510') ||
        upper.includes('CUENTA PUENTE PROVEEDORES')
    );
}

export function tieneCuentaPuenteProveedores(
    distribuciones?: Array<{ cuenta?: string | null }> | null
): boolean {
    if (!Array.isArray(distribuciones)) return false;
    return distribuciones.some((d) => esCuentaPuenteProveedores(d?.cuenta));
}

export function normalizarEntradasMercancia(input: unknown): EntradaMercanciaSeleccionada[] {
    if (!Array.isArray(input)) return [];
    const seen = new Set<string>();
    const result: EntradaMercanciaSeleccionada[] = [];

    for (const raw of input) {
        if (!raw) continue;
        if (typeof raw === 'string' || typeof raw === 'number') {
            const cleaned = String(raw).replace(/^IR\s*/i, '').trim();
            if (!cleaned || seen.has(cleaned)) continue;
            seen.add(cleaned);
            result.push({ docNum: cleaned, manual: true });
            continue;
        }
        if (typeof raw === 'object') {
            const obj = raw as Record<string, unknown>;
            const rawDocNum = obj.docNum ?? obj.DocNum ?? obj.docEntry ?? obj.DocEntry ?? '';
            const cleaned = String(rawDocNum).replace(/^IR\s*/i, '').trim();
            if (!cleaned || seen.has(cleaned)) continue;
            seen.add(cleaned);

            const docEntryNum = Number(obj.docEntry ?? obj.DocEntry);
            result.push({
                ...(Number.isFinite(docEntryNum) && docEntryNum > 0 ? { docEntry: docEntryNum } : {}),
                docNum: cleaned,
                ...(obj.numAtCard ? { numAtCard: String(obj.numAtCard) } : {}),
                ...(obj.docDate ? { docDate: String(obj.docDate) } : {}),
                ...(obj.subtotal !== undefined && obj.subtotal !== null ? { subtotal: Number(obj.subtotal) } : {}),
                ...(obj.docTotal !== undefined && obj.docTotal !== null ? { docTotal: Number(obj.docTotal) } : {}),
                ...(obj.vatSum !== undefined && obj.vatSum !== null ? { vatSum: Number(obj.vatSum) } : {}),
                ...(obj.docCurrency ? { docCurrency: String(obj.docCurrency) } : {}),
                ...(obj.cardCode ? { cardCode: String(obj.cardCode) } : {}),
                ...(obj.comments ? { comments: String(obj.comments) } : {}),
                ...(obj.manual ? { manual: true } : {}),
            });
        }
    }
    return result;
}

export function formatearEtiquetaIR(entradas: EntradaMercanciaSeleccionada[]): string {
    return entradas.map((e) => `IR ${e.docNum}`).join(', ');
}

/**
 * Anexa las referencias "IR #####" a Observaciones si no están ya mencionadas,
 * manteniendo la trazabilidad visible en el portal, Teams y comentarios de SAP.
 */
export function anexarIRaObservaciones(
    observaciones: string | null | undefined,
    entradas: EntradaMercanciaSeleccionada[]
): string {
    const base = String(observaciones || '').trim();
    if (!entradas || entradas.length === 0) return base;

    const faltantes = entradas.filter((e) => {
        const escaped = e.docNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:IR\\s*#?\\s*|\\b)${escaped}\\b`, 'i');
        return !re.test(base);
    });

    if (faltantes.length === 0) return base;
    const tag = formatearEtiquetaIR(faltantes);
    return base ? `${base} | ${tag}` : tag;
}
