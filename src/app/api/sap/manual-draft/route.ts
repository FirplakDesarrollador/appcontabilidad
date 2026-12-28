import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSharePointInvoiceById, getSharePointItemById } from '@/lib/sharepoint';
import { createSapDraft } from '@/lib/sap';
import { procesarContabilizacionOSapDraft, procesarDocumentoSoporteOSapDraft, procesarRadicadoImportacionOSapDraft } from '@/lib/autoContabilizacionSap';
import { normalizarEntradasMercancia } from '@/lib/cuentaPuente';

export const dynamic = 'force-dynamic';
export const maxDuration = 120; // SAP (login + búsqueda de SN + draft) puede tardar más que el límite por defecto

const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    (serviceKey && serviceKey !== 'REEMPLAZAR_CON_TU_SERVICE_ROLE_KEY') ? serviceKey : process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export async function POST(req: NextRequest) {
    try {
        const body = await req.json();
        const { invoiceId, source = "Registro_de_Facturas", centro_costos: passedCC, tablaCostos: passedTC, distribuciones: passedDist } = body;

        if (!invoiceId) {
            return NextResponse.json({ success: false, error: 'Missing invoiceId' }, { status: 400 });
        }

        console.log(`[Manual SAP Draft] Triggering for invoice ID: ${invoiceId}`);

        // 1. Fetch invoice data
        let invoice: any = null;
        try {
            if (source === 'Documento_Soporte') {
                console.log(`[Manual SAP Draft] Fetching from Supabase Documento_Soporte...`);
                const { data: supaDoc, error: supaErr } = await supabase
                    .from('Documento_Soporte')
                    .select('*')
                    .eq('id', Number(invoiceId))
                    .single();
                
                if (supaErr || !supaDoc) {
                    throw new Error(`Documento Soporte ${invoiceId} not found in Supabase`);
                }

                let nitValue = supaDoc.nit || "N/A";
                nitValue = String(nitValue).replace(/[.\s]/g, '').trim();

                invoice = {
                    id: supaDoc.id,
                    Nro_Factura: supaDoc.nro_factura || supaDoc.Nro_Factura || "S/N",
                    Proveedor: supaDoc.proveedor || supaDoc.razon_social || supaDoc.Proveedor || "Proveedor Supabase",
                    Nit: String(nitValue),
                    Responsable_de_Autorizar: supaDoc.responsable_de_autorizar || supaDoc.Responsable_de_Autorizar,
                    Observaciones: supaDoc.observaciones || supaDoc.Observaciones || 'Sincronización manual desde portal de aprobación',
                    centro_costos: supaDoc.centro_costos || supaDoc.tablaCostos || passedCC || "[]",
                    "Valor total": String(supaDoc.monto || supaDoc.valor_total || supaDoc.Monto || 0),
                    tiene_anticipo: supaDoc.tiene_anticipo === true || supaDoc.tiene_anticipo === 'true' || supaDoc.tiene_anticipo === 't' || String(supaDoc.tiene_anticipo || '').toLowerCase().includes('con anticipo') || String(supaDoc.tiene_anticipo || '').toLowerCase().includes('tarjeta'),
                    tiene_anticipo_texto: supaDoc.tiene_anticipo ? String(supaDoc.tiene_anticipo) : '',
                    fecha_creacion: supaDoc.fecha_creacion || supaDoc.created_at || null,
                    Consecutivo: supaDoc.consecutivo || supaDoc.Consecutivo || String(invoiceId)
                };
                console.log(`[Manual SAP Draft] Supabase Documento Soporte ${invoiceId} loaded successfully.`);
            } else if (source === 'Radicados_de_importacion') {
                console.log(`[Manual SAP Draft] Fetching from Supabase Radicados_de_importacion...`);
                const { data: supaDoc, error: supaErr } = await supabase
                    .from('Radicados_de_importacion')
                    .select('*')
                    .eq('id', Number(invoiceId))
                    .single();
                
                if (supaErr || !supaDoc) {
                    throw new Error(`Radicado de Importación ${invoiceId} not found in Supabase`);
                }

                let nitValue = supaDoc.Nit || "N/A";
                nitValue = String(nitValue).replace(/[.\s]/g, '').trim();

                invoice = {
                    id: supaDoc.id,
                    Nro_Factura: supaDoc.Nro_Factura || "S/N",
                    Proveedor: supaDoc.Proveedor || "Proveedor Supabase",
                    Nit: String(nitValue),
                    Responsable_de_Autorizar: supaDoc.Responsable_de_Autorizar,
                    Observaciones: supaDoc.Observaciones || 'Sincronización manual desde portal de aprobación',
                    centro_costos: supaDoc.centro_costos || passedCC || "[]",
                    "Valor total": String(supaDoc.Monto || 0),
                    moneda: supaDoc.moneda || "USD",
                    tiene_anticipo: false,
                    Consecutivo: supaDoc.Consecutivo || String(invoiceId)
                };
                console.log(`[Manual SAP Draft] Supabase Radicado de Importación ${invoiceId} loaded successfully.`);
            } else {
                // Try Supabase FIRST for fast & reliable metadata
                console.log(`[Manual SAP Draft] Fetching from Supabase Registro_Facturas...`);
                const { data: supaInvoice } = await supabase
                    .from('Registro_Facturas')
                    .select('*')
                    .or(`ID.eq.${isNaN(Number(invoiceId)) ? 0 : invoiceId},sharepoint_id.eq.${invoiceId}`)
                    .maybeSingle();

                if (supaInvoice) {
                    let nitValue = supaInvoice.Nit || supaInvoice.Title || "N/A";
                    nitValue = String(nitValue).replace(/[.\s]/g, '').trim();
                    const montoValue = supaInvoice.Valor_total ?? supaInvoice["Valor total"] ?? supaInvoice.Valortotal ?? supaInvoice.Monto ?? 0;
                    const nroFactura = supaInvoice.Nro_Factura || "S/N";

                    invoice = {
                        id: supaInvoice.ID || supaInvoice.sharepoint_id || invoiceId,
                        Nro_Factura: nroFactura,
                        Proveedor: supaInvoice.Proveedor || "Proveedor en Supabase",
                        Nit: String(nitValue),
                        Responsable_de_Autorizar: supaInvoice.Responsable_de_Autorizar,
                        Observaciones: supaInvoice.Observaciones || 'Sincronización manual desde portal de aprobación',
                        centro_costos: supaInvoice.centro_costos || supaInvoice.tablaCostos || passedCC || "[]",
                        "Valor total": String(montoValue),
                        tiene_anticipo: supaInvoice.tiene_anticipo === 't' || supaInvoice.tiene_anticipo === true || supaInvoice.tiene_anticipo === 'true' || String(supaInvoice.tiene_anticipo || '').toLowerCase().includes('con anticipo') || String(supaInvoice.tiene_anticipo || '').toLowerCase().includes('tarjeta'),
                        tiene_anticipo_texto: supaInvoice.tiene_anticipo ? String(supaInvoice.tiene_anticipo) : '',
                        datos_xml: supaInvoice.datos_xml || null,
                        Consecutivo: supaInvoice.Consecutivo || String(invoiceId)
                    };
                    console.log(`[Manual SAP Draft] Supabase Registro_Facturas Item ${invoiceId} loaded successfully.`);
                } else {
                    console.log(`[Manual SAP Draft] Falling back to SharePoint...`);
                    const spItem = await getSharePointItemById(String(invoiceId), source);
                    if (!spItem) {
                        throw new Error(`Invoice ${invoiceId} not found in SharePoint or Supabase`);
                    }

                    let nitValue = spItem.Nit || spItem.Nit_x0020_ || spItem["Nit "] || spItem.Title || "N/A";
                    nitValue = String(nitValue).replace(/[.\s]/g, '').trim();
                    const montoValue = spItem.Valortotal ?? spItem.Valor_x0020_total ?? spItem["Valor total"] ?? spItem.Monto ?? 0;
                    const nroFactura = spItem.Nro_Factura || spItem.Nro_x002e__x0020_Factura || spItem.Nro_Factura_x0020_ || "S/N";
                    
                    invoice = {
                        id: spItem.id,
                        Nro_Factura: nroFactura,
                        Proveedor: spItem.Proveedor || spItem.tsic || spItem.Nombre_proveedor || spItem.Razon_social || "Proveedor en SharePoint",
                        Nit: String(nitValue),
                        Responsable_de_Autorizar: spItem.Responsable_de_Autorizar,
                        Observaciones: spItem.Observaciones || 'Sincronización manual desde portal de aprobación',
                        centro_costos: (typeof spItem.centro_costos === 'string' && spItem.centro_costos)
                            || (typeof spItem.Centro_x0020_de_x0020_costos === 'string' && spItem.Centro_x0020_de_x0020_costos)
                            || (typeof spItem.tablaCostos === 'string' && spItem.tablaCostos)
                            || passedCC
                            || "[]",
                        "Valor total": String(montoValue),
                        tiene_anticipo: spItem.tiene_anticipo === 't' || spItem.tiene_anticipo === true || spItem.tiene_anticipo === 'true' || spItem.Tiene_x0020_anticipo === 't',
                        Consecutivo: spItem.Consecutivo || String(invoiceId)
                    };
                    console.log(`[Manual SAP Draft] SharePoint Item ${invoiceId} loaded successfully.`);
                }
            }

        } catch (spErr: any) {
            console.error(`[Manual SAP Draft] Invoice fetch error:`, spErr.message);
            throw new Error(`Failed to retrieve invoice: ${spErr.message}`);
        }

        // 2. Prepare distribution lines
        const consecutivoReal = invoice.Consecutivo || invoiceId;
        const proveedorReal = invoice.Proveedor || "Proveedor Desconocido";

        // 3. Prepare distribution lines
        let distribuciones: any[] = [];
        
        if (source === 'Radicados_de_importacion') {
            distribuciones = [{
                cuenta: '14650505',
                centroCostos: '',
                valor: Number(invoice["Valor total"]) || 0
            }];
            console.log(`[Manual SAP Draft] Hardcoded distribution for Radicados_de_importacion.`);
        } else if (Array.isArray(passedDist) && passedDist.length > 0) {
            distribuciones = passedDist.map((d: any) => ({
                centroCostos: d.centroCostos || d.centroCosto || d.centro_costos || d.CentroCostos || '',
                cuenta: d.cuenta || d.Cuenta || '',
                valor: d.valor || d.Valor || d.monto || 0
            }));
            console.log(`[Manual SAP Draft] Using ${distribuciones.length} distributions passed in request.`);
        } else {
            try {
                let raw = invoice.centro_costos || passedCC;
                
                // Parse if it's a string
                if (typeof raw === 'string') {
                    raw = JSON.parse(raw);
                }
                
                // If still a string after first parse (double-encoded), parse again
                if (typeof raw === 'string') {
                    raw = JSON.parse(raw);
                }
                
                // Ensure it's an array
                if (!Array.isArray(raw)) {
                    raw = raw ? [raw] : [];
                }
                
                console.log("[Manual SAP Draft] Raw distribution array:", JSON.stringify(raw, null, 2));
                
                // Normalize to what createSapDraft expects (centroCostos)
                distribuciones = raw.map((d: any) => ({
                    centroCostos: d.centroCostos || d.centroCosto || d.centro_costos || d.CentroCostos || d.TableCostos || '',
                    cuenta: d.cuenta || d.Cuenta || '',
                    valor: d.valor || d.Valor || d.monto || 0,
                    ...(Array.isArray(d.entradasMercancia) ? { entradasMercancia: d.entradasMercancia } : {})
                }));
                
                console.log(`[Manual SAP Draft] Normalized ${distribuciones.length} distribution lines.`);
            } catch (e) {
                console.error("[Manual SAP Draft] Error parsing centro_costos:", e);
            }
        }

        // Fallback: try reading from Supabase if SharePoint didn't have distribuciones
        if (distribuciones.length === 0) {
            try {
                console.log(`[Manual SAP Draft] Trying Supabase fallback for invoice ${invoiceId}...`);
                const table = source === 'Documento_Soporte' ? 'Documento_Soporte' : (source === 'Radicados_de_importacion' ? 'Radicados_de_importacion' : 'Registro_Facturas');
                const idCol = (source === 'Documento_Soporte' || source === 'Radicados_de_importacion') ? 'id' : 'ID';
                
                let supaQuery = supabase.from(table).select('*');
                if (table === 'Registro_Facturas') {
                    supaQuery = supaQuery.or(`ID.eq.${isNaN(Number(invoiceId)) ? 0 : invoiceId},sharepoint_id.eq.${invoiceId}`);
                } else {
                    supaQuery = supaQuery.eq(idCol, Number(invoiceId));
                }
                
                const { data: supaRecord } = await supaQuery.maybeSingle();
                
                if (supaRecord) {
                    let rawSupa = supaRecord.distribuciones || supaRecord.centro_costos || supaRecord.tablaCostos;
                    if (typeof rawSupa === 'string') rawSupa = JSON.parse(rawSupa);
                    if (typeof rawSupa === 'string') rawSupa = JSON.parse(rawSupa);
                    if (!Array.isArray(rawSupa)) rawSupa = rawSupa ? [rawSupa] : [];
                    
                    distribuciones = rawSupa.map((d: any) => ({
                        centroCostos: d.centroCostos || d.centroCosto || d.centro_costos || d.CentroCostos || '',
                        cuenta: d.cuenta || d.Cuenta || '',
                        valor: d.valor || d.Valor || d.monto || 0
                    }));
                    console.log(`[Manual SAP Draft] Got ${distribuciones.length} lines from Supabase fallback.`);
                }
            } catch (supaErr) {
                console.error("[Manual SAP Draft] Supabase fallback error:", supaErr);
            }
        }

        if (distribuciones.length === 0) {
            return NextResponse.json({ 
                success: false, 
                error: 'No se encontraron centros de costos configurados para esta factura.' 
            }, { status: 400 });
        }

        // Si las líneas de distribución tienen valor 0 o vacío pero la factura tiene valor total, distribuir el total
        const totalInvoiceAmount = Number(String(invoice["Valor total"] || 0).replace(/[^0-9.-]/g, '')) || 0;
        const currentTotalLines = distribuciones.reduce((acc: number, d: any) => acc + (Number(d.valor) || 0), 0);

        if (currentTotalLines === 0 && totalInvoiceAmount > 0 && distribuciones.length > 0) {
            console.log(`[Manual SAP Draft] Distribution lines had 0 values. Distributing totalInvoiceAmount (${totalInvoiceAmount}) across lines.`);
            let remainingVal = totalInvoiceAmount;
            distribuciones = distribuciones.map((d: any, idx: number) => {
                let lineVal = 0;
                if (distribuciones.length === 1) {
                    lineVal = totalInvoiceAmount;
                } else if (idx === distribuciones.length - 1) {
                    lineVal = Math.round(remainingVal * 100) / 100;
                } else {
                    const pct = Number(d.porcentaje);
                    if (pct > 0 && pct < 100) {
                        lineVal = Math.round(((pct / 100) * totalInvoiceAmount) * 100) / 100;
                    } else {
                        lineVal = Math.round((totalInvoiceAmount / distribuciones.length) * 100) / 100;
                    }
                    remainingVal = Math.round((remainingVal - lineVal) * 100) / 100;
                }
                return {
                    ...d,
                    valor: lineVal
                };
            });
        }

        // 4. Trigger SAP Draft Creation
        let sapResult = null;
        try {
            const isImport = source === 'Radicados_de_importacion';
            const docCurrency = isImport ? 'USD' : undefined;

            console.log(`[Manual SAP Draft] Payload distribuciones (Currency: ${docCurrency || 'Local'}):`, JSON.stringify(distribuciones, null, 2));

            if (source === 'Registro_de_Facturas') {
                // Extraer entradasMercancia desde distribuciones o fallback desde "IR #####" en Observaciones
                let entradas = normalizarEntradasMercancia(
                    distribuciones.flatMap((d: any) => (Array.isArray(d.entradasMercancia) ? d.entradasMercancia : []))
                );
                if (entradas.length === 0 && invoice.Observaciones) {
                    const matches = Array.from(String(invoice.Observaciones).matchAll(/\bIR\s*#?\s*(\d{4,7})\b/gi));
                    if (matches.length > 0) {
                        entradas = normalizarEntradasMercancia(matches.map((m) => m[1]));
                    }
                }

                sapResult = await procesarContabilizacionOSapDraft({
                    nit: invoice.Nit!,
                    total: invoice["Valor total"]!,
                    distribuciones: distribuciones,
                    entradasMercancia: entradas,
                    anticipo: invoice.tiene_anticipo ? 't' : 'f',
                    anticipoTexto: invoice.tiene_anticipo_texto || '',
                    observations: invoice.Observaciones || 'Sincronización manual desde portal de aprobación',
                    nroFactura: invoice.Nro_Factura!,
                    docTypeDesc: 'FACTURA',
                    itemId: String(invoiceId),
                    consecutivo: consecutivoReal,
                    proveedorName: proveedorReal,
                    docCurrency: docCurrency,
                    datosXml: invoice.datos_xml || null,
                });

                if (sapResult.success && sapResult.autoPosted && !isNaN(Number(invoiceId))) {
                    await supabase
                        .from('Registro_Facturas')
                        .update({
                            Gestion_Contabilidad: 'Procesado',
                            FechaProcesado: new Date().toISOString(),
                            DigitadoPor: 'Contabilización Automática',
                            updated_at: new Date().toISOString(),
                        })
                        .eq('ID', Number(invoiceId));
                }

                return NextResponse.json({
                    success: true,
                    message: sapResult.autoPosted
                        ? 'Factura contabilizada automáticamente en SAP'
                        : 'Documento preliminar creado exitosamente en SAP',
                    sap: sapResult,
                });
            }

            if (source === 'Documento_Soporte') {
                sapResult = await procesarDocumentoSoporteOSapDraft({
                    nit: invoice.Nit!,
                    total: invoice["Valor total"]!,
                    distribuciones: distribuciones,
                    anticipo: invoice.tiene_anticipo ? 't' : 'f',
                    anticipoTexto: invoice.tiene_anticipo_texto || '',
                    observations: invoice.Observaciones || 'Sincronización manual desde portal de aprobación',
                    nroFactura: invoice.Nro_Factura!,
                    docTypeDesc: 'DOCUMENTO SOPORTE',
                    itemId: String(invoiceId),
                    consecutivo: consecutivoReal,
                    proveedorName: proveedorReal,
                    seriesName: 'DSE6',
                    fechaCreacion: invoice.fecha_creacion || null,
                });

                // Guardar consecutivo DSE asignado por SAP SIN cambiar gestion_contabilidad (queda en Por Procesar hasta transmisión DIAN)
                if (sapResult.success && sapResult.autoPosted && sapResult.docNum && !isNaN(Number(invoiceId))) {
                    await supabase
                        .from('Documento_Soporte')
                        .update({
                            consecutivo: String(sapResult.docNum),
                            DigitadoPor: 'Contabilización Automática',
                            updated_at: new Date().toISOString(),
                        })
                        .eq('id', Number(invoiceId));
                }

                return NextResponse.json({
                    success: true,
                    message: sapResult.autoPosted
                        ? `Documento Soporte contabilizado en SAP (DSE ${sapResult.docNum}). Pendiente de transmitir a la DIAN en el monitor de SAP.`
                        : 'Documento preliminar creado exitosamente en SAP',
                    sap: sapResult,
                });
            }

            if (source === 'Radicados_de_importacion') {
                sapResult = await procesarRadicadoImportacionOSapDraft({
                    nit: invoice.Nit!,
                    total: invoice["Valor total"]!,
                    distribuciones: distribuciones,
                    anticipo: invoice.tiene_anticipo ? 't' : 'f',
                    observations: invoice.Observaciones || '',
                    nroFactura: invoice.Nro_Factura!,
                    docTypeDesc: 'RADICADO IMPORTACION',
                    itemId: String(invoiceId),
                    consecutivo: consecutivoReal,
                    proveedorName: proveedorReal,
                    docCurrency: invoice.moneda || 'USD',
                });

                return NextResponse.json({
                    success: true,
                    message: sapResult.autoPosted
                        ? `Factura de importación contabilizada automáticamente en SAP (DocNum ${sapResult.docNum})`
                        : 'Documento preliminar creado exitosamente en SAP',
                    sap: sapResult,
                });
            }

            sapResult = await createSapDraft({
                nit: invoice.Nit!,
                total: invoice["Valor total"]!,
                distribuciones: distribuciones,
                anticipo: invoice.tiene_anticipo ? 't' : 'f',
                observations: invoice.Observaciones || 'Sincronización manual desde portal de aprobación',
                nroFactura: invoice.Nro_Factura!,
                docTypeDesc: isImport ? 'RADICADO IMPORTACION' : (source === 'Documento_Soporte' ? 'DOCUMENTO SOPORTE' : 'FACTURA'),
                itemId: String(invoiceId),
                consecutivo: consecutivoReal,
                proveedorName: proveedorReal,
                docCurrency: docCurrency
            });

            return NextResponse.json({ 
                success: true, 
                message: 'Documento preliminar creado exitosamente en SAP',
                sap: sapResult 
            });

        } catch (sapErr: any) {
            console.error('[Manual SAP Draft] SAP fail:', sapErr.message);
            
            // LOG ERROR TO SUPABASE
            try {
                await supabase.from('log_errores_sap').insert({
                    factura_id: Number(invoiceId),
                    nro_factura: invoice.Nro_Factura || String(invoiceId),
                    proveedor: proveedorReal,
                    error_mensaje: sapErr.message,
                    detalles: sapErr
                });
            } catch (logErr) {
                console.error('[Manual SAP Draft] Failed to log error to DB:', logErr);
            }

            return NextResponse.json({ 
                success: false, 
                error: sapErr.message 
            }, { status: 500 });
        }

    } catch (error: any) {
        console.error('[Manual SAP Draft] General API error:', error);
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
}
