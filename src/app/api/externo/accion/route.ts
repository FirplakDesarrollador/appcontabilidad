import { NextRequest, NextResponse } from 'next/server';
import { createSapDraft } from '@/lib/sap';
import { procesarContabilizacionOSapDraft, procesarDocumentoSoporteOSapDraft } from '@/lib/autoContabilizacionSap';
import { createClient } from '@supabase/supabase-js';
import { obtenerCentrosCostoInvalidos } from '@/lib/validarCentrosCosto';
import { validarObservacionRechazo } from '@/lib/validarObservacionRechazo';
import {
    esCuentaPuenteProveedores,
    tieneCuentaPuenteProveedores,
    normalizarEntradasMercancia,
    anexarIRaObservaciones
} from '@/lib/cuentaPuente';

const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

export const maxDuration = 120; // Permitir hasta 2 minutos para procesamiento de SAP, Facture y Teams

export async function POST(req: NextRequest) {
    try {
        const { itemId, action, observaciones, distribuciones, entradasMercancia, anticipo, valor, nit, nroFactura, listName = 'Registro_de_Facturas' } = await req.json();

        if (!itemId || !action) {
            return NextResponse.json({ error: 'Missing itemId or action' }, { status: 400 });
        }

        if (action !== 'Aprobado' && action !== 'Rechazado') {
            return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
        }

        const isDocSoporteEarly = listName === 'Documento_Soporte';
        if (action === 'Rechazado') {
            let currentObs: string | null = null;
            if (isDocSoporteEarly) {
                const { data: docRow } = await supabase
                    .from('Documento_Soporte')
                    .select('observaciones')
                    .eq('id', Number(itemId))
                    .maybeSingle();
                currentObs = docRow?.observaciones ?? null;
            } else {
                const { data: invRow } = await supabase
                    .from('Registro_Facturas')
                    .select('Observaciones')
                    .eq('ID', Number(itemId))
                    .maybeSingle();
                currentObs = invRow?.Observaciones ?? null;
            }
            const obsCheck = validarObservacionRechazo(observaciones, currentObs);
            if (!obsCheck.valid) {
                return NextResponse.json({ error: obsCheck.error }, { status: 400 });
            }
        }

        // Clean valor if present (Number field in SP)
        let cleanValor: number | null = null;
        if (valor) {
            // Interpreta "10880872.1", "1.234.567,89" y "1,234,567.89" sin perder el separador decimal
            let s = String(valor).replace(/[^0-9.,-]/g, '');
            const lastDot = s.lastIndexOf('.');
            const lastComma = s.lastIndexOf(',');
            if (lastDot !== -1 && lastComma !== -1) {
                s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
            } else if (lastComma !== -1) {
                s = /,\d{1,2}$/.test(s) && s.indexOf(',') === lastComma ? s.replace(',', '.') : s.replace(/,/g, '');
            } else if (lastDot !== -1) {
                const multiDot = s.indexOf('.') !== lastDot;
                if (multiDot || /\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
            }
            const parsed = parseFloat(s);
            cleanValor = !isNaN(parsed) && parsed > 0 ? Math.round(parsed) : null;
        }

        // Validar que los centros de costos existan en el catálogo antes de aprobar
        if (action === 'Aprobado' && Array.isArray(distribuciones) && distribuciones.length > 0) {
            const invalidos = await obtenerCentrosCostoInvalidos(distribuciones);
            if (invalidos.length > 0) {
                return NextResponse.json({
                    error: `Los siguientes centros de costos no existen en el catálogo: ${invalidos.join(', ')}. Corrígelos y vuelve a intentar.`
                }, { status: 400 });
            }
        }

        // Validar Entrada de Mercancías (IR) obligatoria cuando se usa Cuenta Puente Proveedores (NAL o EXT)
        const entradasNormalizadas = normalizarEntradasMercancia(entradasMercancia);
        if (action === 'Aprobado' && !isDocSoporteEarly && tieneCuentaPuenteProveedores(distribuciones) && entradasNormalizadas.length === 0) {
            return NextResponse.json({
                error: 'Debes seleccionar o ingresar al menos un número de Entrada de Mercancías (IR) cuando usas Cuenta Puente Proveedores.'
            }, { status: 400 });
        }

        const observacionesFinales = (action === 'Aprobado' && !isDocSoporteEarly && entradasNormalizadas.length > 0)
            ? anexarIRaObservaciones(observaciones, entradasNormalizadas)
            : observaciones;

        // Update the Item AND Fetch current fields for SAP
        let jsonDist = "";
        if (distribuciones && Array.isArray(distribuciones) && distribuciones.length > 0) {
            const centroCostosArray = distribuciones.map((d: any) => ({
                centroCosto: d.centroCosto || d.centroCostos || "",
                cuenta: d.cuenta || "",
                valor: d.valor ? String(d.valor) : "0",
                ...(esCuentaPuenteProveedores(d.cuenta) && entradasNormalizadas.length > 0
                    ? { entradasMercancia: entradasNormalizadas }
                    : {})
            }));
            jsonDist = JSON.stringify(centroCostosArray);
        }

        const isDocSoporte = listName === 'Documento_Soporte';
        // If it's Documento_Soporte, skip SharePoint entirely
        if (isDocSoporte) {
            let consecutivoReal = String(itemId);
            let proveedorReal = "Proveedor Desconocido";
            let fechaCreacionDoc: string | null = null;

            try {
                const supabaseUpdate: any = {
                    aprobacion_doliente: action,
                    updated_at: new Date().toISOString()
                };
                if (action === 'Aprobado') {
                    supabaseUpdate.fecha_aprobacion = new Date().toISOString(); // Setting approval date!
                }
                if (cleanValor !== null) {
                    supabaseUpdate.valor_total = cleanValor;
                }
                if (observaciones) {
                    supabaseUpdate.observaciones = observaciones;
                }
                if (anticipo) {
                    supabaseUpdate.tiene_anticipo = anticipo;
                }
                if (jsonDist) {
                    supabaseUpdate.centro_costos = jsonDist;
                }

                const { data: updatedDoc, error: supaErr } = await supabase
                    .from('Documento_Soporte')
                    .update(supabaseUpdate)
                    .eq('id', Number(itemId))
                    .select('consecutivo, proveedor, fecha_creacion, created_at')
                    .single();
                
                if (supaErr) throw supaErr;
                
                if (updatedDoc) {
                    if (updatedDoc.consecutivo) consecutivoReal = String(updatedDoc.consecutivo);
                    if (updatedDoc.proveedor) proveedorReal = updatedDoc.proveedor;
                    fechaCreacionDoc = updatedDoc.fecha_creacion || updatedDoc.created_at || null;
                }
                console.log(`Supabase cache updated for Documento_Soporte item ${itemId}`);
            } catch (supaErr) {
                console.error('Failed to update Supabase for Documento Soporte:', supaErr);
                throw new Error('Error al actualizar Documento Soporte en Supabase');
            }

            // Trigger SAP Auto-Posting (or Draft fallback) on Approval
            let sapResult: any = null;
            if (action === 'Aprobado') {
                try {
                    console.log(`Externo Accion: Triggering SAP Auto/Draft for Documento Soporte ${itemId} (Consecutivo: ${consecutivoReal})...`);

                    sapResult = await procesarDocumentoSoporteOSapDraft({
                        nit: nit || "",
                        total: cleanValor !== null ? cleanValor : (valor || "0"),
                        distribuciones: distribuciones || [],
                        anticipo: anticipo === 'Con anticipo' ? 't' : 'f',
                        anticipoTexto: anticipo ? String(anticipo) : '',
                        observations: observaciones || 'Aprobado vía portal externo',
                        nroFactura: nroFactura || itemId,
                        docTypeDesc: 'DOCUMENTO SOPORTE',
                        itemId: String(itemId),
                        consecutivo: consecutivoReal,
                        proveedorName: proveedorReal,
                        seriesName: 'DSE6',
                        fechaCreacion: fechaCreacionDoc
                    });

                    // Guardar consecutivo asignado por SAP (DSE) SIN cambiar gestion_contabilidad a 'Procesado'
                    // (contabilidad lo marca como Procesado después de transmitirlo a la DIAN en el monitor de SAP)
                    if (sapResult?.success && sapResult?.autoPosted && sapResult?.docNum) {
                        await supabase
                            .from('Documento_Soporte')
                            .update({
                                consecutivo: String(sapResult.docNum),
                                DigitadoPor: 'Contabilización Automática',
                                updated_at: new Date().toISOString(),
                            })
                            .eq('id', Number(itemId));
                    }
                } catch (sapErr: any) {
                    console.error('Failed to trigger SAP Draft registration:', sapErr.message);
                    sapResult = { success: false, error: sapErr.message };

                    try {
                        await supabase.from('log_errores_sap').insert({
                            factura_id: Number(itemId),
                            nro_factura: nroFactura || String(itemId),
                            proveedor: proveedorReal,
                            error_mensaje: sapErr.message,
                            detalles: sapErr
                        });
                    } catch (logErr) {
                        console.error('Failed to log SAP error to database:', logErr);
                    }
                }
            }

            return NextResponse.json({ success: true, sap: sapResult });
        }

        // --- For Registro_de_Facturas ---
        // Determinar si es un ID nativo de Supabase (generado por Facture) o un ID legacy de SharePoint
        const isSupabaseNativeId = Number(itemId) > 1000000;

        if (isSupabaseNativeId) {
            // ─── FLUJO SUPABASE DIRECTO (facturas creadas por Facture) ───
            let consecutivoReal = String(itemId);
            let proveedorReal = "Proveedor Desconocido";

            try {
                const supabaseUpdate: any = {
                    Aprobacion_Doliente: action,
                    updated_at: new Date().toISOString()
                };
                if (action === 'Aprobado') {
                    supabaseUpdate.FechaAprobacion = new Date().toISOString();
                }
                if (cleanValor !== null) {
                    supabaseUpdate.Valor_total = cleanValor;
                }
                if (observacionesFinales) {
                    supabaseUpdate.Observaciones = observacionesFinales;
                }
                if (anticipo) {
                    supabaseUpdate.tiene_anticipo = anticipo;
                }
                if (jsonDist) {
                    supabaseUpdate.centro_costos = jsonDist;
                    supabaseUpdate.tablaCostos = jsonDist;
                }

                const { data: updatedInvoice, error: supaErr } = await supabase
                    .from('Registro_Facturas')
                    .update(supabaseUpdate)
                    .eq('ID', Number(itemId))
                    .select('Consecutivo, Proveedor, Responsable_de_Autorizar')
                    .single();

                if (supaErr) throw supaErr;

                if (updatedInvoice) {
                    if (updatedInvoice.Consecutivo) consecutivoReal = String(updatedInvoice.Consecutivo);
                    if (updatedInvoice.Proveedor) proveedorReal = updatedInvoice.Proveedor;
                }
                console.log(`Supabase updated for Registro_Facturas item ${itemId} (Supabase-native)`);
            } catch (supaErr) {
                console.error('Failed to update Supabase for Registro_Facturas:', supaErr);
                throw new Error('Error al actualizar factura en Supabase');
            }

            // Ejecutar en paralelo: Creación de borrador SAP, Notificación a Teams y Eventos Facture
            let sapResult: any = null;
            let factureResult: any = null;

            const [sapSettled, _notifySettled, factureSettled] = await Promise.allSettled([
                // 1. Contabilización Automática SAP o Borrador (Preliminar)
                (action === 'Aprobado') ? (async () => {
                    try {
                        let datosXml: any = null;
                        try {
                            const { data: xmlRow } = await supabase
                                .from('Registro_Facturas')
                                .select('datos_xml')
                                .eq('ID', Number(itemId))
                                .maybeSingle();
                            datosXml = xmlRow?.datos_xml || null;
                        } catch {
                            // Si la columna datos_xml aún no existe, sigue normalmente hacia preliminar
                        }

                        console.log(`Externo Accion: Evaluando SAP (Auto/Draft) para item ${itemId} (Consecutivo: ${consecutivoReal})...`);
                        const sapRes = await procesarContabilizacionOSapDraft({
                            nit: nit || "",
                            total: cleanValor !== null ? cleanValor : (valor || "0"),
                            distribuciones: distribuciones || [],
                            entradasMercancia: entradasNormalizadas,
                            anticipo: anticipo === 'Con anticipo' ? 't' : 'f',
                            anticipoTexto: anticipo || "",
                            observations: observacionesFinales || 'Aprobado vía portal externo',
                            nroFactura: nroFactura || itemId,
                            itemId: String(itemId),
                            consecutivo: consecutivoReal,
                            proveedorName: proveedorReal,
                            datosXml
                        });

                        if (sapRes.success && sapRes.autoPosted) {
                            await supabase
                                .from('Registro_Facturas')
                                .update({
                                    Gestion_Contabilidad: 'Procesado',
                                    FechaProcesado: new Date().toISOString(),
                                    DigitadoPor: 'Contabilización Automática',
                                    updated_at: new Date().toISOString()
                                })
                                .eq('ID', Number(itemId));
                        }

                        return sapRes;
                    } catch (sapErr: any) {
                        console.error('Failed to trigger SAP Draft registration:', sapErr.message);
                        try {
                            await supabase.from('log_errores_sap').insert({
                                factura_id: Number(itemId),
                                nro_factura: nroFactura || String(itemId),
                                proveedor: proveedorReal,
                                error_mensaje: sapErr.message,
                                detalles: sapErr
                            });
                        } catch (logErr) {}
                        return { success: false, error: sapErr.message };
                    }
                })() : Promise.resolve(null),

                // 2. Notificación Teams Webhook
                (action === 'Aprobado' || action === 'Rechazado') ? (async () => {
                    try {
                        const { sendApprovalNotification } = await import('@/lib/sendApprovalNotification');
                        const responsableNombre = (await supabase
                            .from('Registro_Facturas')
                            .select('Responsable_de_Autorizar')
                            .eq('ID', Number(itemId))
                            .single()).data?.Responsable_de_Autorizar || "Responsable Desconocido";

                        await sendApprovalNotification({
                            factura: nroFactura || String(itemId),
                            proveedor: proveedorReal,
                            nit: nit || "",
                            responsable_aprobacion: responsableNombre,
                            estado_aprobacion: action === 'Aprobado' ? "Aprobada" : "Rechazada",
                            observaciones: observacionesFinales || (action === 'Aprobado' ? 'Aprobado vía portal externo' : 'Rechazado vía portal externo')
                        });
                    } catch (notifyErr) {
                        console.error('Failed to send approval notification:', notifyErr);
                    }
                })() : Promise.resolve(null),

                // 3. Eventos Facture (Recibo de Bienes + Aceptación)
                (async () => {
                    try {
                        const { triggerFactureEventForInvoice } = await import('@/lib/facture');
                        return await triggerFactureEventForInvoice(itemId, action, { observaciones: observacionesFinales });
                    } catch (factureErr: any) {
                        console.error('Failed to trigger Facture event:', factureErr);
                        return { success: false, error: factureErr?.message };
                    }
                })()
            ]);

            if (sapSettled.status === 'fulfilled') sapResult = sapSettled.value;
            if (factureSettled.status === 'fulfilled') factureResult = factureSettled.value;

            return NextResponse.json({ success: true, sap: sapResult, facture: factureResult });
        }

        // ─── FLUJO LEGACY SHAREPOINT (IDs cortos de SharePoint) ───
        const updatePayload: any = {};

        updatePayload.Aprobacion_Doliente = action;

        if (action === 'Aprobado') {
            updatePayload.FechaAprobacion = new Date().toISOString();
        }

        if (observaciones) {
            updatePayload.Observaciones = observaciones;
        }
        
        if (anticipo) {
            updatePayload.tiene_anticipo = anticipo;
        }

        if (cleanValor !== null) {
            updatePayload.Valortotal = cleanValor;
        }

        if (jsonDist) {
            updatePayload.centro_costos = jsonDist;
        }

        // 1. Sync to Supabase directly (Primary Source of Truth)
        let consecutivoReal = itemId;
        let proveedorReal = "Proveedor Desconocido";
        let responsableReal = "Responsable Desconocido";

        try {
            const supabaseUpdate: any = {
                Aprobacion_Doliente: action,
                updated_at: new Date().toISOString()
            };
            if (updatePayload.FechaAprobacion) {
                supabaseUpdate.FechaAprobacion = updatePayload.FechaAprobacion;
            }
            if (cleanValor !== null) {
                supabaseUpdate["Valor_total"] = cleanValor;
            }
            if (observaciones) {
                supabaseUpdate.Observaciones = observaciones;
            }
            if (anticipo) {
                supabaseUpdate.tiene_anticipo = anticipo;
            }
            if (updatePayload.centro_costos) {
                supabaseUpdate.centro_costos = updatePayload.centro_costos;
                supabaseUpdate.tablaCostos = jsonDist; // Keep full version in Supabase
            }

            const { data: supaUpdated, error: supaErr } = await supabase
                .from('Registro_Facturas')
                .update(supabaseUpdate)
                .eq('ID', Number(itemId))
                .select('Consecutivo, Proveedor, Responsable_de_Autorizar')
                .single();
            
            if (supaErr) throw supaErr;

            if (supaUpdated) {
                if (supaUpdated.Consecutivo) consecutivoReal = supaUpdated.Consecutivo;
                if (supaUpdated.Proveedor) proveedorReal = supaUpdated.Proveedor;
                if (supaUpdated.Responsable_de_Autorizar) responsableReal = supaUpdated.Responsable_de_Autorizar;
            }
            console.log(`Supabase updated for Registro_Facturas item ${itemId}`);
        } catch (supaErr) {
            console.error('Failed to update Supabase:', supaErr);
        }

        // Ejecutar en paralelo: Creación de borrador SAP, Notificación a Teams y Eventos Facture
        let sapResult: any = null;
        let factureResult: any = null;

        const [sapSettled, _notifySettled, factureSettled] = await Promise.allSettled([
            // 4. Trigger SAP Draft Creation on Approval
            (action === 'Aprobado') ? (async () => {
                try {
                    console.log(`Externo Accion: Triggering SAP Draft for item ${itemId} (Consecutivo: ${consecutivoReal})...`);
                    return await createSapDraft({
                        nit: nit || "",
                        total: cleanValor !== null ? cleanValor : (valor || "0"),
                        distribuciones: distribuciones || [],
                        anticipo: anticipo === 'Con anticipo' ? 't' : 'f',
                        observations: observaciones || 'Aprobado vía portal externo',
                        nroFactura: nroFactura || itemId,
                        docTypeDesc: isDocSoporte ? 'DOCUMENTO SOPORTE' : 'FACTURA',
                        itemId: String(itemId),
                        consecutivo: consecutivoReal,
                        proveedorName: proveedorReal,
                        seriesName: isDocSoporte ? 'DSE3' : undefined
                    });
                } catch (sapErr: any) {
                    console.error('Failed to trigger SAP Draft registration:', sapErr.message);
                    try {
                        await supabase.from('log_errores_sap').insert({
                            factura_id: Number(itemId),
                            nro_factura: nroFactura || String(itemId),
                            proveedor: proveedorReal,
                            error_mensaje: sapErr.message,
                            detalles: sapErr
                        });
                    } catch (logErr) {}
                    return { success: false, error: sapErr.message };
                }
            })() : Promise.resolve(null),

            // 5. Enviar Notificación por Webhook de Power Automate
            (action === 'Aprobado' || action === 'Rechazado') ? (async () => {
                try {
                    const { sendApprovalNotification } = await import('@/lib/sendApprovalNotification');
                    await sendApprovalNotification({
                        factura: nroFactura || String(itemId),
                        proveedor: proveedorReal,
                        nit: nit || "",
                        responsable_aprobacion: responsableReal || spItem?.Responsable_de_Autorizar || "Responsable Desconocido",
                        estado_aprobacion: action === 'Aprobado' ? "Aprobada" : "Rechazada",
                        observaciones: observaciones || (action === 'Aprobado' ? 'Aprobado vía portal externo' : 'Rechazado vía portal externo')
                    });
                } catch (notifyErr) {
                    console.error('Failed to send approval notification:', notifyErr);
                }
            })() : Promise.resolve(null),

            // 6. Enviar evento a Facture (Aprobado o Rechazado) únicamente si es Registro_de_Facturas
            (!isDocSoporte && (listName === 'Registro_de_Facturas' || listName === 'Registro_Facturas')) ? (async () => {
                try {
                    const { triggerFactureEventForInvoice } = await import('@/lib/facture');
                    return await triggerFactureEventForInvoice(itemId, action, {
                        responsableName: responsableReal || spItem?.Responsable_de_Autorizar,
                        observaciones
                    });
                } catch (factureErr: any) {
                    console.error('Failed to trigger Facture event:', factureErr);
                    return { success: false, error: factureErr?.message };
                }
            })() : Promise.resolve(null)
        ]);

        if (sapSettled.status === 'fulfilled') sapResult = sapSettled.value;
        if (factureSettled.status === 'fulfilled') factureResult = factureSettled.value;

        return NextResponse.json({ success: true, sap: sapResult, facture: factureResult });
    } catch (error: any) {
        console.error('Error in externo-accion API:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

