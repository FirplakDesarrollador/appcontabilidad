import { NextResponse } from 'next/server';
import { APP_BASE_URL, asignarCorreos, DIAS_HABILES_CIERRE, DIAS_HABILES_LIMITE, enlacePendientes, escaparHtml, obtenerPendientes, type Pendiente } from '@/lib/aprobacionesPendientes';
import { esCierreDeMes, esDiaHabil, fechaBogota, ultimoDiaDelMes } from '@/lib/diasHabilesColombia';
import { getGraphClient } from '@/lib/sharepoint';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CORREO_FACTURAS = '890927404@factureinbox.co';
// Máximo de personas que el conector de Teams permite etiquetar en un mensaje.
const MAX_ETIQUETAS = 50;

interface Etiqueta { id: string; displayName: string }

const contar = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;

function resumirPersona(items: Pendiente[]): string {
    const soportes = items.filter(p => p.tipo === 'Documento soporte').length;
    const facturas = items.length - soportes;
    const partes = [
        facturas ? contar(facturas, 'factura', 'facturas') : '',
        soportes ? contar(soportes, 'documento soporte', 'documentos soporte') : '',
    ].filter(Boolean).join(' y ');
    const vencidos = items.filter(p => p.dias > DIAS_HABILES_LIMITE).length;
    const plazo = `con más de ${DIAS_HABILES_LIMITE} días hábiles`;
    if (!vencidos) return partes;
    if (vencidos < items.length) return `${partes}, <strong>${vencidos} ${plazo}</strong>`;
    return items.length === 1 ? `${partes}, <strong>${plazo}</strong>` : `${partes}, <strong>${soportes ? 'todos' : 'todas'} ${plazo}</strong>`;
}

function construirMensaje(lineas: string[], total: number, vencidos: number, hoy: string) {
    const formato = (fecha: string, opciones: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', ...opciones }).format(new Date(`${fecha}T00:00:00Z`));
    const cierre = esCierreDeMes(hoy, DIAS_HABILES_CIERRE);
    const cantidad = `<strong>${contar(total, 'documento', 'documentos')} por aprobar</strong>`
        + (vencidos ? `, ${vencidos === total ? 'todos' : vencidos} con más de ${DIAS_HABILES_LIMITE} días hábiles` : '');
    const fecha = formato(hoy, { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '');
    const intro = cierre
        ? `<p><strong>URGENTE: estamos en cierre de mes.</strong> Los documentos que no estén aprobados pasarán a ser rechazados el <strong>${formato(ultimoDiaDelMes(hoy), { day: 'numeric', month: 'long' })}</strong>, último día del mes.</p>`
            + `<p>Buenos días. Hoy, ${fecha}, tenemos ${cantidad}. Por favor revisen y aprueben los suyos hoy mismo:</p>`
        : `<p>Buenos días. Hoy, ${fecha}, tenemos ${cantidad}. Les agradecemos revisar y aprobar los que tienen a su cargo:</p>`;
    return {
        subject: cierre ? 'URGENTE - Cierre de mes: aprobación de facturas' : 'Aprobación de facturas',
        html: intro
            + `<ul>${lineas.map(l => `<li>${l}</li>`).join('')}</ul>`
            + '<p><strong>Recuerden:</strong></p><ul>'
            + `<li>El único correo para la recepción de facturas electrónicas es <strong>${CORREO_FACTURAS}</strong>.</li>`
            + `<li>Los documentos soporte se deben montar en este enlace: <a href="${escaparHtml(APP_BASE_URL)}/externo/documento-soporte">${escaparHtml(APP_BASE_URL)}/externo/documento-soporte</a></li></ul>`,
    };
}

/**
 * Resumen diario de aprobaciones para el canal APROBACIÓN FACTURAS, con las personas por etiquetar.
 * Solo consulta: lo publica una tarea programada de Claude desde la cuenta de Mateo.
 * `mensaje` es null en días no hábiles o si no hay pendientes.
 */
export async function GET(req: Request) {
    const secreto = process.env.RECORDATORIO_SECRET;
    if (!secreto || req.headers.get('authorization') !== `Bearer ${secreto}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    try {
        const hoy = fechaBogota(new Date());
        const diaHabil = esDiaHabil(hoy);
        const pendientes = diaHabil ? await obtenerPendientes(hoy) : [];
        if (!pendientes.length) return NextResponse.json({ hoy, diaHabil, totalDocumentos: 0, mensaje: null, sinEtiqueta: [] });

        const { conCorreo } = await asignarCorreos(pendientes);
        const correoDe = new Map(conCorreo.map(p => [p.clave, p.correo]));
        const grupos = new Map<string, { nombre: string; correo?: string; items: Pendiente[] }>();
        const sinResponsable: Pendiente[] = [];
        for (const p of pendientes) {
            const correo = correoDe.get(p.clave);
            const clave = correo || p.responsable;
            if (!clave) { sinResponsable.push(p); continue; }
            const grupo = grupos.get(clave) || { nombre: p.responsable || clave, correo, items: [] };
            grupo.items.push(p);
            grupos.set(clave, grupo);
        }

        const client = await getGraphClient();
        const personas = await Promise.all([...grupos.values()].map(async g => {
            if (!g.correo) return { ...g, etiqueta: null };
            try {
                const u = await client.api(`/users/${encodeURIComponent(g.correo)}`).select('id,displayName').get();
                return { ...g, nombre: u.displayName as string, etiqueta: { id: u.id, displayName: u.displayName } as Etiqueta };
            } catch (e) {
                // Sin cuenta en Microsoft 365: aparece en la lista, pero no se puede etiquetar.
                if ((e as { statusCode?: number }).statusCode !== 404) throw e;
                return { ...g, etiqueta: null };
            }
        }));
        personas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));

        const verPendientes = (items: Pendiente[]) => {
            const enlace = enlacePendientes(items);
            return enlace ? ` - <a href="${escaparHtml(enlace)}">Ver pendientes</a>` : '';
        };
        const lineas = personas.map(p => `<strong>${escaparHtml(p.nombre)}:</strong> ${resumirPersona(p.items)}${verPendientes(p.items)}`);
        if (sinResponsable.length) {
            lineas.push(`<strong>Sin responsable asignado:</strong> ${sinResponsable.map(p => escaparHtml(`${p.tipo} ${p.numero}`)).join(', ')}`);
        }
        const conEtiqueta = personas.filter(p => p.etiqueta).slice(0, MAX_ETIQUETAS);
        const vencidos = pendientes.filter(p => p.dias > DIAS_HABILES_LIMITE).length;
        return NextResponse.json({
            hoy, diaHabil, totalDocumentos: pendientes.length,
            mensaje: { ...construirMensaje(lineas, pendientes.length, vencidos, hoy), mentions: conEtiqueta.map(p => p.etiqueta) },
            sinEtiqueta: personas.filter(p => !conEtiqueta.includes(p)).map(p => p.nombre),
        });
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error('[Resumen aprobaciones] Error:', message);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}
