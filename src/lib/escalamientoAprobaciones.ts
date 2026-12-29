import type { Client } from '@microsoft/microsoft-graph-client';
import { escaparHtml, type Pendiente } from '@/lib/aprobacionesPendientes';
import { diasCalendarioTranscurridos, diasHabilesTranscurridos, fechaBogota, sumarDiasHabiles } from '@/lib/diasHabilesColombia';

/** Días calendario pendientes a partir de los cuales (sin incluirlo) se crea la tarea. */
const DIAS_CALENDARIO_LIMITE = 7;
/** Días hábiles que tiene el responsable, y luego el jefe, para aprobar. */
const PLAZO_DIAS_HABILES = 2;
const EN_PARALELO = 4;

type Documento = Pendiente & { correo: string };
interface Persona { id: string; nombre: string; correo: string }
interface TareaPlanner {
    id: string;
    '@odata.etag': string;
    title: string;
    percentComplete: number;
    assignments: Record<string, { assignedDateTime: string } | null>;
}
/**
 * El plan de Planner es el único registro del proceso: la clave del documento va al final del
 * título y los plazos corren desde la fecha en que se asignó a cada persona.
 */
type Fase = 'crear' | 'reasignar' | 'responsable' | 'escalar' | 'jefe' | 'sin_jefe' | 'vencida';
interface Caso { doc: Documento; responsable: Persona; jefe: Persona | null; tarea?: TareaPlanner; fase: Fase; desde: string }

const claveDeTitulo = (titulo: string) => titulo.match(/\[((?:F|DS|FV)-[^\]]+)\]\s*$/)?.[1] ?? null;
const tituloTarea = (d: Documento) => `${`Aprobar ${d.tipo} ${d.numero} - ${d.proveedor.replace(/&amp;/g, '&')}`.slice(0, 200)} [${d.clave}]`;
const asignacion = { '@odata.type': '#microsoft.graph.plannerAssignment', orderHint: ' !' };
const vencimiento = (desde: string) => `${sumarDiasHabiles(desde, PLAZO_DIAS_HABILES)}T17:00:00Z`;
const mensajeError = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function enTandas<T>(items: T[], fn: (item: T) => Promise<void>) {
    for (let i = 0; i < items.length; i += EN_PARALELO) await Promise.all(items.slice(i, i + EN_PARALELO).map(fn));
}

async function leerTareas(client: Client, planId: string): Promise<TareaPlanner[]> {
    const tareas: TareaPlanner[] = [];
    let ruta: string | null = `/planner/plans/${planId}/tasks`;
    while (ruta) {
        const r: { value: TareaPlanner[]; '@odata.nextLink'?: string } = await client.api(ruta).get();
        tareas.push(...r.value);
        ruta = r['@odata.nextLink'] ?? null;
    }
    return tareas;
}

function clasificar(doc: Documento, responsable: Persona, jefe: Persona | null, tarea: TareaPlanner | undefined, hoy: string): Caso {
    const base = { doc, responsable, jefe, tarea };
    if (!tarea) return { ...base, fase: 'crear', desde: hoy };
    const asignado = (p: Persona | null) => {
        const fecha = p && tarea.assignments?.[p.id]?.assignedDateTime;
        return fecha ? fechaBogota(new Date(fecha)) : null;
    };
    const desdeResponsable = asignado(responsable);
    // Cambió el responsable en la app: el plazo empieza de nuevo para la persona nueva.
    if (!desdeResponsable) return { ...base, fase: 'reasignar', desde: hoy };
    const vencido = (desde: string) => diasHabilesTranscurridos(desde, hoy) > PLAZO_DIAS_HABILES;
    const desdeJefe = asignado(jefe);
    if (desdeJefe) return { ...base, fase: vencido(desdeJefe) ? 'vencida' : 'jefe', desde: desdeJefe };
    if (!vencido(desdeResponsable)) return { ...base, fase: 'responsable', desde: desdeResponsable };
    return jefe ? { ...base, fase: 'escalar', desde: hoy } : { ...base, fase: 'sin_jefe', desde: desdeResponsable };
}

async function aplicar(client: Client, planId: string, bucketId: string, c: Caso, avisos: string[]) {
    if (c.fase === 'crear') {
        const tarea = await client.api('/planner/tasks').post({
            planId,
            bucketId,
            title: tituloTarea(c.doc),
            dueDateTime: vencimiento(c.desde),
            assignments: { [c.responsable.id]: asignacion },
        });
        try {
            const detalle = await client.api(`/planner/tasks/${tarea.id}/details`).get();
            await client.api(`/planner/tasks/${tarea.id}/details`).header('If-Match', detalle['@odata.etag']).patch({
                description: `Aprueba o rechaza el documento en: ${c.doc.url}\n\nLa tarea se cierra sola cuando el documento deja de estar pendiente.`,
            });
        } catch (e) {
            avisos.push(`${c.doc.tipo} ${c.doc.numero}: tarea creada sin descripción (${mensajeError(e)})`);
        }
        return;
    }
    const cambios: Record<string, unknown> = {};
    if (c.fase === 'escalar' && c.jefe) {
        cambios.assignments = { [c.jefe.id]: asignacion };
        cambios.dueDateTime = vencimiento(c.desde);
    } else if (c.fase === 'reasignar') {
        const anteriores = Object.keys(c.tarea!.assignments || {}).map(id => [id, null]);
        cambios.assignments = { ...Object.fromEntries(anteriores), [c.responsable.id]: asignacion };
        cambios.dueDateTime = vencimiento(c.desde);
    }
    // La marcaron completa en Planner, pero el documento sigue sin aprobar en la app.
    if (c.tarea!.percentComplete === 100) cambios.percentComplete = 0;
    if (Object.keys(cambios).length) {
        await client.api(`/planner/tasks/${c.tarea!.id}`).header('If-Match', c.tarea!['@odata.etag']).patch(cambios);
    }
}

const fechaLarga = (fecha: string) =>
    new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${fecha}T00:00:00Z`));

function construirMensajes(casos: Caso[], correoContabilidad: string, hoy: string) {
    const porCorreo = new Map<string, { nombre: string; documentos: number; secciones: string[] }>();
    const agregar = (correo: string, nombre: string, intro: string, items: Caso[], detalle: (c: Caso) => string) => {
        const m = porCorreo.get(correo) || { nombre, documentos: 0, secciones: [] };
        const filas = items.map(({ doc }, i) =>
            `<li><a href="${escaparHtml(doc.url)}">${doc.tipo} ${escaparHtml(doc.numero)}</a> - ${escaparHtml(doc.proveedor)}${detalle(items[i])}</li>`).join('');
        m.documentos += items.length;
        m.secciones.push(`<p>${intro}</p><ul>${filas}</ul>`);
        porCorreo.set(correo, m);
    };
    const agrupar = (items: Caso[], clave: (c: Caso) => string) => {
        const g = new Map<string, Caso[]>();
        for (const c of items) g.set(clave(c), [...(g.get(clave(c)) || []), c]);
        return g.values();
    };
    const antiguedad = (c: Caso) => ` (${diasCalendarioTranscurridos(c.doc.creado!, hoy)} días)`;
    const limite = `<strong>${fechaLarga(sumarDiasHabiles(hoy, PLAZO_DIAS_HABILES))}</strong>`;

    // Los avisos salen del estado y no de la acción, para que repetir la consulta el mismo día dé lo mismo.
    const nuevos = casos.filter(c => ['crear', 'reasignar', 'responsable'].includes(c.fase) && c.desde === hoy);
    for (const g of agrupar(nuevos, c => c.responsable.correo)) {
        const { correo, nombre } = g[0].responsable;
        agregar(correo, nombre, `Estos documentos llevan más de ${DIAS_CALENDARIO_LIMITE} días sin aprobar, así que se te asignó una tarea en Planner por cada uno. Tienes ${PLAZO_DIAS_HABILES} días hábiles, hasta el ${limite}, para aprobarlos. Si no se cumple, se agregará a tu jefe a la tarea, quien tendrá otros ${PLAZO_DIAS_HABILES} días hábiles; después de ese plazo serán rechazados.`, g, antiguedad);
    }
    const escalados = casos.filter(c => ['escalar', 'jefe'].includes(c.fase) && c.desde === hoy);
    for (const g of agrupar(escalados, c => c.jefe!.correo)) {
        const { correo, nombre } = g[0].jefe!;
        agregar(correo, nombre, `Se te agregó a la tarea en Planner de estos documentos porque la persona responsable no los aprobó en el plazo. Tienen hasta el ${limite} para que queden aprobados; de lo contrario serán rechazados.`, g, c => `${antiguedad(c)}, responsable: ${escaparHtml(c.responsable.nombre)}`);
    }
    for (const g of agrupar(escalados, c => c.responsable.correo)) {
        const { correo, nombre } = g[0].responsable;
        agregar(correo, nombre, `Se venció el plazo de estos documentos y se agregó a tu jefe a la tarea en Planner. Si no quedan aprobados a más tardar el ${limite}, serán rechazados.`, g, c => `${antiguedad(c)}, jefe: ${escaparHtml(c.jefe!.nombre)}`);
    }
    const vencidas = casos.filter(c => c.fase === 'vencida');
    if (vencidas.length) agregar(correoContabilidad, 'Mateo', 'Estos documentos cumplieron los dos plazos sin aprobación. Quedan para que los rechaces manualmente:', vencidas, c => `${antiguedad(c)}, responsable: ${escaparHtml(c.responsable.nombre)}, jefe: ${escaparHtml(c.jefe!.nombre)}`);
    const sinJefe = casos.filter(c => c.fase === 'sin_jefe');
    if (sinJefe.length) agregar(correoContabilidad, 'Mateo', 'Estos documentos vencieron su primer plazo, pero la persona responsable no tiene jefe registrado en Microsoft 365. Define cómo seguir:', sinJefe, c => `${antiguedad(c)}, responsable: ${escaparHtml(c.responsable.nombre)}`);

    return [...porCorreo].map(([correo, m]) => ({
        correo, nombre: m.nombre, documentos: m.documentos,
        html: `<p>Hola ${escaparHtml(m.nombre.split(' ')[0])}, buenos días.</p>${m.secciones.join('')}`,
    }));
}

/**
 * Sincroniza las tareas de Planner con los documentos pendientes y devuelve los avisos de hoy.
 * Nunca rechaza documentos. Con `simular` no escribe nada en Planner.
 */
export async function procesarEscalamiento({ client, planId, bucketId, pendientes, documentos, correoContabilidad, hoy, simular }: {
    client: Client; planId: string; bucketId: string; pendientes: Pendiente[]; documentos: Documento[];
    correoContabilidad: string; hoy: string; simular: boolean;
}) {
    const errores: string[] = [];
    const avisos: string[] = [];
    const tareas = await leerTareas(client, planId);

    const porClave = new Map<string, TareaPlanner>();
    for (const t of tareas) {
        const clave = claveDeTitulo(t.title);
        if (clave && !porClave.has(clave)) porClave.set(clave, t);
    }

    const aplicables = documentos.filter(d => porClave.has(d.clave)
        || (d.creado !== null && diasCalendarioTranscurridos(d.creado, hoy) > DIAS_CALENDARIO_LIMITE));

    const personas = new Map<string, { responsable: Persona; jefe: Persona | null }>();
    await enTandas([...new Set(aplicables.map(d => d.correo))], async correo => {
        try {
            const u = await client.api(`/users/${encodeURIComponent(correo)}`).select('id,displayName').get();
            let jefe: Persona | null = null;
            try {
                const j = await client.api(`/users/${u.id}/manager`).select('id,displayName,mail').get();
                if (j.mail) jefe = { id: j.id, nombre: j.displayName, correo: j.mail.toLowerCase() };
            } catch (e) {
                if ((e as { statusCode?: number }).statusCode !== 404) throw e;
            }
            personas.set(correo, { responsable: { id: u.id, nombre: u.displayName, correo }, jefe });
        } catch (e) {
            errores.push(`No se pudo consultar a ${correo}: ${mensajeError(e)}`);
        }
    });

    const casos: Caso[] = [];
    await enTandas(aplicables.filter(d => personas.has(d.correo)), async doc => {
        const { responsable, jefe } = personas.get(doc.correo)!;
        const caso = clasificar(doc, responsable, jefe, porClave.get(doc.clave), hoy);
        try {
            if (!simular) await aplicar(client, planId, bucketId, caso, avisos);
            casos.push(caso);
        } catch (e) {
            // Sin tarea no hay aviso: no se anuncia algo que no quedó hecho.
            errores.push(`${doc.tipo} ${doc.numero} (${caso.fase}): ${mensajeError(e)}`);
        }
    });

    // Se compara con todos los pendientes, también los que no tienen correo.
    const siguenPendientes = new Set(pendientes.map(p => p.clave));
    const resueltas = [...porClave].filter(([clave, t]) => !siguenPendientes.has(clave) && t.percentComplete < 100).map(([, t]) => t);
    let cerradas = 0;
    await enTandas(resueltas, async t => {
        try {
            if (!simular) await client.api(`/planner/tasks/${t.id}`).header('If-Match', t['@odata.etag']).patch({ percentComplete: 100 });
            cerradas++;
        } catch (e) {
            errores.push(`Cerrar "${t.title}": ${mensajeError(e)}`);
        }
    });

    const resumen = { cerradas } as Record<string, number>;
    for (const c of casos) resumen[c.fase] = (resumen[c.fase] || 0) + 1;
    return { resumen, mensajes: construirMensajes(casos, correoContabilidad, hoy), errores, avisos };
}
