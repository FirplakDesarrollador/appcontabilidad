import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getGraphClient, getCachedSiteId, getCachedUserDirectory } from '@/lib/sharepoint';
import { diasHabilesTranscurridos, fechaBogota } from '@/lib/diasHabilesColombia';

export const APP_BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://appcontabilidad.vercel.app';
/** Un documento está vencido cuando lleva MÁS de este número de días hábiles por aprobar. */
export const DIAS_HABILES_LIMITE = 2;
/** Últimos días hábiles del mes en que los avisos son urgentes. Solo avisan: Contabilidad rechaza manualmente. */
export const DIAS_HABILES_CIERRE = 3;
const ESTADOS_PENDIENTES = ['Por Aprobar', 'Pendiente'];
const LIMITE_CONSULTA = 1000;

export interface Pendiente {
    /** Identificador estable entre tablas: F-<ID>, DS-<id> o FV-<id>. */
    clave: string;
    /** Fecha de creación en Bogotá ('YYYY-MM-DD'), o null si no tiene. */
    creado: string | null;
    tipo: 'Factura' | 'Documento soporte' | 'Factura Viventta';
    numero: string;
    proveedor: string;
    /** Días hábiles por aprobar. */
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
export const escaparHtml = (s: string) =>
    s.replace(/&amp;/g, '&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Enlace a la lista de pendientes de una persona, o null si no hay nombre. Esa página busca por nombre, y a veces
 * la misma persona está registrada de dos formas: se usan las palabras comunes para que aparezcan todos sus documentos.
 */
export function enlacePendientes(items: Pendiente[]): string | null {
    const nombres = [...new Set(items.map(p => p.responsable).filter(Boolean))];
    if (!nombres.length) return null;
    const otros = nombres.slice(1).map(n => normalizar(n).split(' '));
    const comunes = nombres[0].split(/\s+/).filter(palabra => otros.every(o => o.includes(normalizar(palabra))));
    const responsable = comunes.length >= 2 ? comunes.join(' ') : nombres[0];
    return `${APP_BASE_URL}/externo/pendientes?responsable=${encodeURIComponent(responsable)}`;
}

/** Saludo según la hora de Bogotá. */
export function saludo(): string {
    const hora = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    return hora < 12 ? 'buenos días' : hora < 18 ? 'buenas tardes' : 'buenas noches';
}

/** Todos los documentos por aprobar, del más antiguo al más reciente. */
export async function obtenerPendientes(hoy: string): Promise<Pendiente[]> {
    const [facturas, documentos, viventta] = await Promise.all([
        supabaseAdmin.from('Registro_Facturas')
            .select('ID, Nro_Factura, Proveedor, Responsable_de_Autorizar, Creado')
            .in('Aprobacion_Doliente', ESTADOS_PENDIENTES).order('Creado').limit(LIMITE_CONSULTA),
        supabaseAdmin.from('Documento_Soporte')
            .select('id, consecutivo, proveedor, responsable_nombre, responsable_id, fecha_creacion')
            .in('aprobacion_doliente', ESTADOS_PENDIENTES).order('fecha_creacion').limit(LIMITE_CONSULTA),
        supabaseAdmin.from('Facturas_Viventta')
            .select('id, Nro_Factura, Consecutivo, Proveedor, Responsable_de_Autorizar, Responsable_email, Creado, created_at')
            .in('Aprobacion_Doliente', ESTADOS_PENDIENTES).order('created_at').limit(LIMITE_CONSULTA),
    ]);
    // Mejor fallar que enviar un recordatorio incompleto.
    const error = facturas.error || documentos.error || viventta.error;
    if (error) throw new Error(`Error consultando pendientes: ${error.message}`);

    // Una lista cortada haría pasar por resueltos documentos que siguen pendientes.
    if ([facturas, documentos, viventta].some(r => (r.data || []).length >= LIMITE_CONSULTA)) {
        throw new Error('Demasiados pendientes: la consulta llegó al límite');
    }

    const fecha = (creado?: string | null) => (creado ? fechaBogota(new Date(creado)) : null);
    const dias = (creado?: string | null) =>
        creado ? diasHabilesTranscurridos(fechaBogota(new Date(creado)), hoy) : 0;

    const todos: Pendiente[] = [
        ...(facturas.data || []).map((f): Pendiente => ({
            tipo: 'Factura',
            clave: `F-${f.ID}`,
            creado: fecha(f.Creado),
            numero: String(f.Nro_Factura || 'S/N'),
            proveedor: f.Proveedor || 'N/A',
            dias: dias(f.Creado),
            url: `${APP_BASE_URL}/externo/factura/${f.ID}`,
            responsable: (f.Responsable_de_Autorizar || '').trim(),
            correo: null,
        })),
        ...(documentos.data || []).map((d): Pendiente => ({
            tipo: 'Documento soporte',
            clave: `DS-${d.id}`,
            creado: fecha(d.fecha_creacion),
            numero: String(d.consecutivo || 'S/N'),
            proveedor: d.proveedor || 'N/A',
            dias: dias(d.fecha_creacion),
            url: `${APP_BASE_URL}/externo/documento/${d.id}`,
            responsable: (d.responsable_nombre || '').trim(),
            correo: correoValido(d.responsable_id),
        })),
        ...(viventta.data || []).map((v): Pendiente => ({
            tipo: 'Factura Viventta',
            clave: `FV-${v.id}`,
            creado: fecha(v.Creado || v.created_at),
            numero: String(v.Nro_Factura || v.Consecutivo || 'S/N'),
            proveedor: v.Proveedor || 'N/A',
            dias: dias(v.Creado || v.created_at),
            url: `${APP_BASE_URL}/externo/factura-viventta/${v.id}`,
            responsable: (v.Responsable_de_Autorizar || '').trim(),
            correo: correoValido(v.Responsable_email),
        })),
    ];
    return todos.sort((a, b) => b.dias - a.dias);
}

export interface SinCorreo { responsable: string; documento: string; motivo: string }

/** Resuelve el correo de cada responsable con el directorio de SharePoint. */
export async function asignarCorreos(pendientes: Pendiente[]) {
    const client = await getGraphClient();
    const directorio = await getCachedUserDirectory(client, await getCachedSiteId(client, 'FPKContabilidad'));
    // getCachedUserDirectory devuelve [] si SharePoint falla; sin directorio casi nadie recibiría el aviso.
    if (!directorio.length) throw new Error('No se pudo cargar el directorio de usuarios de SharePoint');

    const conCorreo: (Pendiente & { correo: string })[] = [];
    const sinCorreo: SinCorreo[] = [];
    for (const p of pendientes) {
        // Solo coincidencia exacta de nombre: ante la duda no se envía a nadie.
        const candidatos = p.correo || !p.responsable ? [] : [...new Set(directorio
            .filter(u => normalizar(u.name) === normalizar(p.responsable))
            .map(u => correoValido(u.email))
            .filter((c): c is string => c !== null))];
        // Si la persona también figura con un correo personal, vale el corporativo.
        const corporativos = candidatos.filter(c => c.endsWith('@firplak.com'));
        const unico = corporativos.length ? corporativos : candidatos;
        const correo = p.correo || (unico.length === 1 ? unico[0] : null);
        if (correo) conCorreo.push({ ...p, correo });
        else sinCorreo.push({
            responsable: p.responsable || '(sin responsable)',
            documento: `${p.tipo} ${p.numero}`,
            motivo: candidatos.length > 1 ? `varios correos: ${candidatos.join(', ')}` : 'sin correo',
        });
    }
    return { conCorreo, sinCorreo };
}
