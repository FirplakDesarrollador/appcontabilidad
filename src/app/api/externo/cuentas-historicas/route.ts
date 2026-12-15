import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

/**
 * GET /api/externo/cuentas-historicas?nit=900337062&excludeId=123
 * Devuelve las cuentas contables usadas en facturas aprobadas de ese proveedor
 * durante los últimos 6 meses (180 días), ordenadas por frecuencia.
 */
export async function GET(req: NextRequest) {
    try {
        const { searchParams } = new URL(req.url);
        const rawNit = String(searchParams.get('nit') || '').trim();
        const excludeId = String(searchParams.get('excludeId') || '').trim();

        const cleanNit = rawNit.split('-')[0].replace(/\D/g, '');
        if (!cleanNit || cleanNit.length < 5) {
            return NextResponse.json({ success: true, totalFacturas: 0, cuentas: [] });
        }

        const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();

        const { data: rows, error } = await supabaseAdmin
            .from('Registro_Facturas')
            .select('ID, Nit, centro_costos, FechaAprobacion, Creado')
            .eq('Aprobacion_Doliente', 'Aprobado')
            .ilike('Nit', `${cleanNit}%`)
            .gte('Creado', sixMonthsAgo)
            .order('ID', { ascending: false })
            .limit(300);

        if (error) {
            console.error('[cuentas-historicas] Error Supabase:', error.message);
            return NextResponse.json({ success: false, error: error.message, cuentas: [] }, { status: 500 });
        }

        const cuentaStats = new Map<string, { codigo: string; nombre: string; count: number }>();
        let totalFacturas = 0;

        for (const row of rows || []) {
            if (excludeId && String(row.ID) === excludeId) continue;

            // Verificar coincidencia exacta del NIT base (para evitar prefijos parciales)
            const rowBaseNit = String(row.Nit || '').split('-')[0].replace(/\D/g, '');
            if (rowBaseNit !== cleanNit) continue;

            let dists: any[] = [];
            try {
                dists = typeof row.centro_costos === 'string'
                    ? JSON.parse(row.centro_costos)
                    : (Array.isArray(row.centro_costos) ? row.centro_costos : []);
            } catch {
                dists = [];
            }

            if (!Array.isArray(dists) || dists.length === 0) continue;

            const seenInInvoice = new Set<string>();
            for (const d of dists) {
                const rawCuenta = String(d?.cuenta || d?.Cuenta || '').trim();
                if (!rawCuenta) continue;
                const match = rawCuenta.match(/^(\d+)/);
                const codigo = match ? match[1] : rawCuenta;
                if (!codigo || seenInInvoice.has(codigo)) continue;
                seenInInvoice.add(codigo);

                const prev = cuentaStats.get(codigo);
                if (prev) {
                    prev.count += 1;
                    if (rawCuenta.length > prev.nombre.length) prev.nombre = rawCuenta;
                } else {
                    cuentaStats.set(codigo, { codigo, nombre: rawCuenta, count: 1 });
                }
            }

            if (seenInInvoice.size > 0) {
                totalFacturas += 1;
            }
        }

        const cuentas = Array.from(cuentaStats.values()).sort((a, b) => b.count - a.count);

        return NextResponse.json({
            success: true,
            nit: cleanNit,
            totalFacturas,
            cuentas,
        });
    } catch (err: any) {
        console.error('[cuentas-historicas] Error:', err);
        return NextResponse.json({ success: false, error: err?.message || 'Error interno', cuentas: [] }, { status: 500 });
    }
}
