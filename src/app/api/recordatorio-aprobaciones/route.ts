import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getGraphClient, getCachedSiteId, getCachedUserDirectory } from '@/lib/sharepoint';
import { diasHabilesTranscurridos, esCierreDeMes, esDiaHabil, fechaBogota, ultimoDiaDelMes } from '@/lib/diasHabilesColombia';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Se envía lo que lleve MÁS de este número de días hábiles por aprobar.
const DIAS_HABILES_LIMITE = 2;
// En los últimos días hábiles del mes el mensaje es urgente e incluye todos los pendientes, sin importar los días.
// Solo avisa: el rechazo lo hace Contabilidad manualmente.
const DIAS_HABILES_CIERRE = 3;
// Tope de seguridad: Teams acepta mensajes de hasta 27.000 bytes.
const MAX_DOCUMENTOS_POR_MENSAJE = 100;
const ESTADOS_PENDIENTES = ['Por Aprobar', 'Pendiente'];
const APP_BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://appcontabilidad.vercel.app';

interface Pendiente {
    tipo: 'Factura' | 'Documento soporte' | 'Factura Viventta';
    numero: string;
    proveedor: string;
    dias: number;
    url: string;
    responsable: string;
    correo: string | null;
}

const normalizar = (s?: string | null) =>
    (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const correoValido = (s?: string | null) => {
    const correo = (s || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo) ? correo : null;
};

// Algunos nombres vienen del XML ya escapados ("A &amp; B"); se normalizan para no escapar dos veces.
const escaparHtml = (s: string) =>
    s.replace(/&amp;/g, '&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function obtenerPendientes(hoy: string): Promise<Pendiente[]> {
    const [facturas, documentos, viventta] = await Promise.all([
        supabaseAdmin.from('Registro_Facturas')
            .select('ID, Nro_Factura, Proveedor, Responsable_de_Autorizar, Creado')
            .in('Aprobacion_Doliente', ESTADOS_PENDIENTES).order('Creado').limit(1000),
        supabaseAdmin.from('Documento_Soporte')
            .select('id, consecutivo, proveedor, responsable_nombre, responsable_id, fecha_creacion')
            .in('aprobacion_doliente', ESTADOS_PENDIENTES).order('fecha_creacion').limit(1000),
        supabaseAdmin.from('Facturas_Viventta')
            .select('id, Nro_Factura, Consecutivo, Proveedor, Responsable_de_Autorizar, Responsable_email, Creado, created_at')
            .in('Aprobacion_Doliente', ESTADOS_PENDIENTES).order('created_at').limit(1000),
    ]);
    // Mejor fallar que enviar un recordatorio incompleto.
    const error = facturas.error || documentos.error || viventta.error;
    if (error) throw new Error(`Error consultando pendientes: ${error.message}`);

    const dias = (creado?: string | null) =>
        creado ? diasHabilesTranscurridos(fechaBogota(new Date(creado)), hoy) : 0;

    const todos: Pendiente[] = [
        ...(facturas.data || []).map((f): Pendiente => ({
            tipo: 'Factura',
            numero: String(f.Nro_Factura || 'S/N'),
            proveedor: f.Proveedor || 'N/A',
            dias: dias(f.Creado),
            url: `${APP_BASE_URL}/externo/factura/${f.ID}`,
            responsable: (f.Responsable_de_Autorizar || '').trim(),
            correo: null,
        })),
        ...(documentos.data || []).map((d): Pendiente => ({
            tipo: 'Documento soporte',
            numero: String(d.consecutivo || 'S/N'),
            proveedor: d.proveedor || 'N/A',
            dias: dias(d.fecha_creacion),
            url: `${APP_BASE_URL}/externo/documento/${d.id}`,
            responsable: (d.responsable_nombre || '').trim(),
            correo: correoValido(d.responsable_id),
        })),
        ...(viventta.data || []).map((v): Pendiente => ({
            tipo: 'Factura Viventta',
            numero: String(v.Nro_Factura || v.Consecutivo || 'S/N'),
            proveedor: v.Proveedor || 'N/A',
            dias: dias(v.Creado || v.created_at),
            url: `${APP_BASE_URL}/externo/factura-viventta/${v.id}`,
            responsable: (v.Responsable_de_Autorizar || '').trim(),
            correo: correoValido(v.Responsable_email),
        })),
    ];
    const cierre = esCierreDeMes(hoy, DIAS_HABILES_CIERRE);
    return todos.filter(p => cierre || p.dias > DIAS_HABILES_LIMITE).sort((a, b) => b.dias - a.dias);
}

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

        const pendientes = await obtenerPendientes(hoy);
        const client = await getGraphClient();
        const directorio = await getCachedUserDirectory(client, await getCachedSiteId(client, 'FPKContabilidad'));
        // getCachedUserDirectory devuelve [] si SharePoint falla; sin directorio casi nadie recibiría el aviso.
        if (!directorio.length) throw new Error('No se pudo cargar el directorio de usuarios de SharePoint');

        const porCorreo = new Map<string, { nombre: string; items: Pendiente[] }>();
        const sinCorreo: { responsable: string; documento: string; motivo: string }[] = [];
        for (const p of pendientes) {
            // Solo coincidencia exacta de nombre: ante la duda no se envía a nadie.
            const candidatos = p.correo || !p.responsable ? [] : [...new Set(directorio
                .filter(u => normalizar(u.name) === normalizar(p.responsable))
                .map(u => correoValido(u.email))
                .filter((c): c is string => c !== null))];
            const correo = p.correo || (candidatos.length === 1 ? candidatos[0] : null);
            if (!correo) {
                sinCorreo.push({
                    responsable: p.responsable || '(sin responsable)',
                    documento: `${p.tipo} ${p.numero}`,
                    motivo: candidatos.length > 1 ? `varios correos: ${candidatos.join(', ')}` : 'sin correo',
                });
                continue;
            }
            const grupo = porCorreo.get(correo) || { nombre: p.responsable || correo, items: [] };
            grupo.items.push(p);
            porCorreo.set(correo, grupo);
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
