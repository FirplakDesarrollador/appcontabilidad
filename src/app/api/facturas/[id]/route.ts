import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { obtenerCentrosCostoInvalidos } from '@/lib/validarCentrosCosto';

export const dynamic = 'force-dynamic';

export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        if (!id) {
            return NextResponse.json({ error: 'Missing invoice id' }, { status: 400 });
        }

        const body = await req.json();
        const updatePayload: Record<string, any> = {
            updated_at: new Date().toISOString(),
        };

        if (body.Proveedor !== undefined) {
            updatePayload.Proveedor = String(body.Proveedor).trim();
        }
        if (body.Nit !== undefined) {
            updatePayload.Nit = String(body.Nit).trim();
        }
        if (body.Consecutivo !== undefined) {
            updatePayload.Consecutivo = String(body.Consecutivo).trim();
        }
        if (body.Nro_Factura !== undefined) {
            updatePayload.Nro_Factura = String(body.Nro_Factura).trim();
        }
        if (body.Valor_total !== undefined) {
            const rawVal = String(body.Valor_total).trim();
            updatePayload.Valor_total = rawVal;
        }
        if (body.tiene_anticipo !== undefined) {
            updatePayload.tiene_anticipo = body.tiene_anticipo;
        }
        if (body.Observaciones !== undefined) {
            updatePayload.Observaciones = String(body.Observaciones);
        }
        if (body.Aprobacion_Doliente !== undefined) {
            const validStates = ['Por Aprobar', 'Pendiente', 'Aprobado', 'Rechazado'];
            if (!validStates.includes(body.Aprobacion_Doliente)) {
                return NextResponse.json({ error: 'Estado de aprobación inválido' }, { status: 400 });
            }
            updatePayload.Aprobacion_Doliente = body.Aprobacion_Doliente;
            if (body.Aprobacion_Doliente === 'Aprobado') {
                updatePayload.FechaAprobacion = body.FechaAprobacion || new Date().toISOString();
            }
        }

        if (body.centro_costos !== undefined) {
            let parsedDist: any[] = [];
            try {
                parsedDist = typeof body.centro_costos === 'string'
                    ? JSON.parse(body.centro_costos)
                    : body.centro_costos;
                if (!Array.isArray(parsedDist)) parsedDist = [];
            } catch {
                return NextResponse.json({ error: 'Formato inválido para centro_costos' }, { status: 400 });
            }

            const cleanedDist = parsedDist
                .filter((d) => d && (d.centroCosto || d.centroCostos || d.cuenta || d.valor))
                .map((d) => ({
                    centroCosto: String(d.centroCosto || d.centroCostos || '').trim(),
                    cuenta: String(d.cuenta || '').trim(),
                    valor: d.valor !== undefined && d.valor !== null ? String(d.valor).trim() : '0',
                }));

            const withCC = cleanedDist.filter((d) => d.centroCosto);
            if (withCC.length > 0) {
                const invalidos = await obtenerCentrosCostoInvalidos(withCC);
                if (invalidos.length > 0) {
                    return NextResponse.json({
                        error: `Los siguientes centros de costos no existen en el catálogo: ${invalidos.join(', ')}. Selecciónalos del desplegable.`
                    }, { status: 400 });
                }
            }

            const jsonStr = JSON.stringify(cleanedDist);
            updatePayload.centro_costos = jsonStr;
            updatePayload.tablaCostos = jsonStr;
        }

        const numericId = Number(id);
        let query = supabaseAdmin.from('Registro_Facturas').update(updatePayload);
        if (!isNaN(numericId)) {
            query = query.eq('ID', numericId);
        } else {
            query = query.eq('sharepoint_id', id);
        }

        const { data, error } = await query.select();

        if (error) {
            console.error('[PATCH /api/facturas/[id]] Supabase error:', error);
            return NextResponse.json({ error: error.message }, { status: 500 });
        }

        if (!data || data.length === 0) {
            return NextResponse.json({ error: 'Factura no encontrada' }, { status: 404 });
        }

        return NextResponse.json({ success: true, item: data[0] });
    } catch (error: any) {
        console.error('[PATCH /api/facturas/[id]] Error:', error);
        return NextResponse.json({ error: error.message || 'Error interno del servidor' }, { status: 500 });
    }
}
