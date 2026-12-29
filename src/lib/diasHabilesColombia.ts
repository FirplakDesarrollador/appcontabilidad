/** Días hábiles en Colombia (lunes a viernes, sin festivos). Las fechas son 'YYYY-MM-DD'. */

const DIA_MS = 24 * 60 * 60 * 1000;

const aUtc = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
const aTexto = (d: Date) => d.toISOString().slice(0, 10);
const sumarDias = (d: Date, dias: number) => new Date(d.getTime() + dias * DIA_MS);

/** Fecha calendario en Bogotá de un instante dado. */
export function fechaBogota(instante: Date): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(instante);
}

/** Domingo de Pascua (algoritmo gregoriano de Meeus/Jones/Butcher). */
function domingoDePascua(anio: number): Date {
    const a = anio % 19;
    const b = Math.floor(anio / 100);
    const c = anio % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const mes = Math.floor((h + l - 7 * m + 114) / 31);
    const dia = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(anio, mes - 1, dia));
}

export function festivosColombia(anio: number): Set<string> {
    const fijos = ['01-01', '05-01', '07-20', '08-07', '12-08', '12-25'];
    // Ley 51 de 1983: si no caen en lunes, se trasladan al lunes siguiente.
    const trasladables = ['01-06', '03-19', '06-29', '08-15', '10-12', '11-01', '11-11'];
    // Jueves y Viernes Santo; Ascensión, Corpus Christi y Sagrado Corazón ya trasladados a lunes.
    const desdePascua = [-3, -2, 43, 64, 71];

    const festivos = new Set(fijos.map(md => `${anio}-${md}`));
    for (const md of trasladables) {
        const d = aUtc(`${anio}-${md}`);
        festivos.add(aTexto(sumarDias(d, (8 - d.getUTCDay()) % 7)));
    }
    const pascua = domingoDePascua(anio);
    for (const dias of desdePascua) festivos.add(aTexto(sumarDias(pascua, dias)));
    return festivos;
}

export function esDiaHabil(fecha: string): boolean {
    const d = aUtc(fecha);
    const diaSemana = d.getUTCDay();
    return diaSemana !== 0 && diaSemana !== 6 && !festivosColombia(d.getUTCFullYear()).has(fecha);
}

/** Días hábiles transcurridos después de `desde` y hasta `hasta` inclusive. */
export function diasHabilesTranscurridos(desde: string, hasta: string): number {
    let total = 0;
    for (let d = sumarDias(aUtc(desde), 1); aTexto(d) <= hasta; d = sumarDias(d, 1)) {
        if (esDiaHabil(aTexto(d))) total++;
    }
    return total;
}

/** Último día calendario del mes de `fecha`. */
export function ultimoDiaDelMes(fecha: string): string {
    const d = aUtc(fecha);
    return aTexto(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}

/** True si `fecha` es uno de los últimos `cantidad` días hábiles de su mes. */
export function esCierreDeMes(fecha: string, cantidad: number): boolean {
    return esDiaHabil(fecha) && diasHabilesTranscurridos(fecha, ultimoDiaDelMes(fecha)) < cantidad;
}

/** True si es el lunes, o el siguiente día hábil cuando el lunes es festivo. */
export function esPrimerDiaHabilDeLaSemana(fecha: string): boolean {
    const d = aUtc(fecha);
    const domingo = aTexto(sumarDias(d, -d.getUTCDay()));
    return esDiaHabil(fecha) && diasHabilesTranscurridos(domingo, fecha) === 1;
}

/** Fecha que queda `cantidad` días hábiles después de `desde`. */
export function sumarDiasHabiles(desde: string, cantidad: number): string {
    let d = aUtc(desde);
    for (let n = 0; n < cantidad;) {
        d = sumarDias(d, 1);
        if (esDiaHabil(aTexto(d))) n++;
    }
    return aTexto(d);
}

export function diasCalendarioTranscurridos(desde: string, hasta: string): number {
    return Math.round((aUtc(hasta).getTime() - aUtc(desde).getTime()) / DIA_MS);
}
