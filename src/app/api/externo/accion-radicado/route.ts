import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabaseClient';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { procesarRadicadoImportacionOSapDraft } from '@/lib/autoContabilizacionSap';

export async function POST(req: NextRequest) {
    try {
        const {
            itemId,
            action,
            observaciones,
            distribuciones,
            valor,
        } = await req.json();

        if (!itemId || !action) {
            return NextResponse.json({ error: 'Missing itemId or action' }, { status: 400 });
        }

        if (action !== 'Aprobado' && action !== 'Rechazado') {
            return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
        }

        // Build distribution JSON if present
        let jsonDist: string | null = null;
        if (distribuciones && Array.isArray(distribuciones) && distribuciones.length > 0) {
            const centroCostosArray = distribuciones.map((d: any) => ({
                centroCosto: d.centroCosto || d.centroCostos || '',
                cuenta: d.cuenta || '',
                valor: d.valor ? String(d.valor) : '0'
            }));
            jsonDist = JSON.stringify(centroCostosArray);
        }

        // Clean numeric valor
        let cleanValor: number | null = null;
        if (valor) {
            const numericValue = String(valor).replace(/[^0-9.]/g, '');
            cleanValor = numericValue ? Number(numericValue) : null;
        }

        const updateData: any = {
            Aprobacion_Doliente: action,
            FechaAprobacion: new Date().toISOString(),
        };

        if (action === 'Aprobado') {
            updateData.Gestion_Contabilidad = 'Por Procesar';
        }
        if (cleanValor !== null) {
            updateData.Monto = cleanValor;
        }
        if (observaciones) {
            updateData.Observaciones = observaciones;
        }
        if (jsonDist) {
            updateData.centro_costos = jsonDist;
        }

        const { error: updateError } = await supabase
            .from('Radicados_de_importacion')
            .update(updateData)
            .eq('id', itemId);

        if (updateError) {
            throw updateError;
        }

        // Si fue aprobado, disparar contabilización automática en SAP (con fallback a preliminar)
        let sapResult: any = null;
        if (action === 'Aprobado') {
            try {
                const { data: rad } = await supabaseAdmin
                    .from('Radicados_de_importacion')
                    .select('*')
                    .eq('id', Number(itemId))
                    .maybeSingle();

                if (rad) {
                    const parsedDist = Array.isArray(distribuciones) && distribuciones.length > 0
                        ? distribuciones
                        : [{ cuenta: String(rad.centro_costos || '14650505'), valor: String(rad.Monto || 0) }];

                    sapResult = await procesarRadicadoImportacionOSapDraft({
                        nit: String(rad.Nit || '').replace(/[.\s]/g, '').trim(),
                        total: String(rad.Monto || 0),
                        distribuciones: parsedDist,
                        anticipo: 'f',
                        observations: String(rad.Observaciones || '').trim(),
                        nroFactura: String(rad.Nro_Factura || 'S/N'),
                        docTypeDesc: 'RADICADO IMPORTACION',
                        itemId: String(rad.id),
                        consecutivo: String(rad.Consecutivo || rad.id),
                        proveedorName: String(rad.Proveedor || ''),
                        docCurrency: String(rad.moneda || 'USD'),
                    });
                }
            } catch (sapErr: any) {
                console.error('[accion-radicado] Error disparando contabilización automática SAP:', sapErr?.message || sapErr);
            }
        }

        return NextResponse.json({ success: true, sap: sapResult });

    } catch (error: any) {
        console.error('Error in accion-radicado:', error);
        return NextResponse.json({ error: error.message || 'Error al procesar la acción' }, { status: 500 });
    }
}
