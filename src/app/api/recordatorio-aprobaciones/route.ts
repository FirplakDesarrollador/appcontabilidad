import { NextResponse } from 'next/server';
import { APP_BASE_URL, asignarCorreos, escaparHtml, obtenerPendientes, type Pendiente } from '@/lib/aprobacionesPendientes';
import { esCierreDeMes, esDiaHabil, fechaBogota, ultimoDiaDelMes } from '@/lib/diasHabilesColombia';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Se envía lo que lleve MÁS de este número de días hábiles por aprobar.
const DIAS_HABILES_LIMITE = 2;
// En los últimos días hábiles del mes el mensaje es urgente e incluye todos los pendientes, sin importar los días.
// Solo avisa: el rechazo lo hace Contabilidad manualmente.
const DIAS_HABILES_CIERRE = 3;
// Tope de seguridad: Teams acepta mensajes de hasta 27.000 bytes.
const MAX_DOCUMENTOS_POR_MENSAJE = 100;

const textoDias = (dias: number) =>
    dias <= 0 ? 'nuevo' : dias === 1 ? '1 día hábil' : `${dias} días hábiles`;

function construirMensaje(nombre: string, items: Pendiente[], hoy: string): string {
    const primerNombre = escaparHtml(nombre.split(' ')[0] || '');
    const filas = items.slice(0, MAX_DOCUMENTOS_POR_MENSAJE).map(p =>
        `<li><a href="${escaparHtml(p.url)}">${p.tipo} ${escaparHtml(p.numero)}</a> - ${escaparHtml(p.proveedor)} (${textoDias(p.dias)})</li>`
    ).join('');
    const restantes = items.length - MAX_DOCUMENTOS_POR_MENSAJE;
    const enlace = `${APP_BASE_URL}/externo/pendientes?responsable=${encodeURIComponent(nombre)}`;
    const cantidad = items.length === 1 ? '1 documento' : `${items.length} documentos`;
    const finDeMes = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', day: 'numeric', month: 'long' })
        .format(new Date(`${ultimoDiaDelMes(hoy)}T00:00:00Z`));
    const cierre = esCierreDeMes(hoy, DIAS_HABILES_CIERRE);
    const urgente = cierre
        ? `<p><strong>URGENTE - Cierre de mes:</strong> necesitamos tu aprobación lo antes posible. Los documentos que no estén aprobados pasarán a ser rechazados el ${finDeMes}, último día del mes.</p>`
        : '';
    return urgente + `<p>Hola ${primerNombre}, buenos días. Tienes ${cantidad} ${cierre ? '' : `con más de ${DIAS_HABILES_LIMITE} días hábiles `}por aprobar:</p>`
        + `<ul>${filas}</ul>`
        + (restantes > 0 ? `<p>Y ${restantes} más.</p>` : '')
        + `<p><a href="${escaparHtml(enlace)}">Ver todos mis pendientes</a></p>`;
}

/**
 * Lista de recordatorios por Teams para responsables con aprobaciones vencidas.
 * Solo consulta: los mensajes los envía una tarea programada de Claude desde la cuenta de Mateo.
 * En días no hábiles devuelve la lista vacía.
 */
export async function GET(req: Request) {
    const secreto = process.env.RECORDATORIO_SECRET;
    if (!secreto || req.headers.get('authorization') !== `Bearer ${secreto}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const hoy = fechaBogota(new Date());
        if (!esDiaHabil(hoy)) {
            return NextResponse.json({ hoy, diaHabil: false, totalDocumentos: 0, mensajes: [], sinCorreo: [] });
        }

        const cierre = esCierreDeMes(hoy, DIAS_HABILES_CIERRE);
        const pendientes = (await obtenerPendientes(hoy)).filter(p => cierre || p.dias > DIAS_HABILES_LIMITE);
        const { conCorreo, sinCorreo } = await asignarCorreos(pendientes);
        const porCorreo = new Map<string, { nombre: string; items: Pendiente[] }>();
        for (const p of conCorreo) {
            const grupo = porCorreo.get(p.correo) || { nombre: p.responsable || p.correo, items: [] };
            grupo.items.push(p);
            porCorreo.set(p.correo, grupo);
        }

        const mensajes = [...porCorreo].map(([correo, { nombre, items }]) => ({
            correo,
            nombre,
            documentos: items.length,
            html: construirMensaje(nombre, items, hoy),
        }));
        if (sinCorreo.length) console.warn('[Recordatorio] Sin correo:', JSON.stringify(sinCorreo));
        return NextResponse.json({ hoy, diaHabil: true, totalDocumentos: pendientes.length, mensajes, sinCorreo });
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error('[Recordatorio] Error:', message);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
