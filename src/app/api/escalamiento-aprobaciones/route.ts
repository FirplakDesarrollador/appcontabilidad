import { NextResponse } from 'next/server';
import { asignarCorreos, obtenerPendientes } from '@/lib/aprobacionesPendientes';
import { esDiaHabil, esPrimerDiaHabilDeLaSemana, fechaBogota } from '@/lib/diasHabilesColombia';
import { procesarEscalamiento } from '@/lib/escalamientoAprobaciones';
import { getGraphClient } from '@/lib/sharepoint';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CORREO_CONTABILIDAD = 'mateo.benavides@firplak.com';
// Plan "FPK Contabilidad", depósito "Facturas pendientes + 7 días".
const PLAN_ID = 'XB0E--MTB0O2IpaUy8yFmGQAAK7h';
const BUCKET_ID = 'Spd86YnwQ0ejdEQH_RfB0mQAOdZ-';

/**
 * Crea y escala las tareas de Planner de documentos con más de 7 días por aprobar y devuelve los
 * avisos de Teams, que envía una tarea programada de Claude. ?simular=1 no escribe nada.
 * ?semanal=1 solo procesa el primer día hábil de la semana (el lunes, o el martes si el lunes es festivo).
 */
export async function POST(req: Request) {
    const secreto = process.env.RECORDATORIO_SECRET;
    if (!secreto || req.headers.get('authorization') !== `Bearer ${secreto}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    try {
        const params = new URL(req.url).searchParams;
        const simular = params.get('simular') === '1';
        const hoy = fechaBogota(new Date());
        const diaHabil = esDiaHabil(hoy);
        if (!diaHabil || (params.get('semanal') === '1' && !esPrimerDiaHabilDeLaSemana(hoy))) {
            return NextResponse.json({ hoy, diaHabil, simular, resumen: {}, mensajes: [], sinCorreo: [], errores: [], avisos: [] });
        }
        const pendientes = await obtenerPendientes(hoy);
        const { conCorreo, sinCorreo } = await asignarCorreos(pendientes);
        const resultado = await procesarEscalamiento({
            client: await getGraphClient(),
            planId: PLAN_ID,
            bucketId: BUCKET_ID,
            pendientes,
            documentos: conCorreo,
            correoContabilidad: CORREO_CONTABILIDAD,
            hoy,
            simular,
        });
        if (resultado.errores.length) console.error('[Escalamiento] Errores:', JSON.stringify(resultado.errores));
        return NextResponse.json({ hoy, diaHabil: true, simular, ...resultado, sinCorreo });
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error('[Escalamiento] Error:', message);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
