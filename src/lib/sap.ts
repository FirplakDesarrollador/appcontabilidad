
/**
 * SAP Service Layer Integration Utility
 * Uses Node.js native https module to bypass self-signed certificate issues
 */

import https from 'https';
import { supabase } from './supabaseClient';

export interface SapDistribution {
    centroCostos?: string;
    centroCosto?: string;
    cuenta: string;
    valor: string | number;
    porcentaje?: string | number;
}

export interface SapDraftPayload {
    nit: string;
    total: string | number;
    distribuciones: SapDistribution[];
    anticipo: string;
    observations: string;
    nroFactura: string;
    docTypeDesc?: string;
    itemId?: string | number; // SharePoint Sequence ID
    proveedorName?: string; // Provider Name from SharePoint
    seriesName?: string; // Optional Series Name for SAP auto-numbering
    consecutivo?: string | number; // Manual Consecutivo
    docCurrency?: string; // e.g. 'USD' or 'COP'
    cardCode?: string; // Optional explicit SAP CardCode
}

interface SapBusinessPartner {
    CardCode?: string;
    CardName?: string;
    FederalTaxID?: string;
    CardType?: string;
}

// Custom HTTPS agent that skips certificate validation (SAP uses self-signed certs)
const insecureAgent = new https.Agent({ rejectUnauthorized: false });

/**
 * Makes an HTTPS request using Node.js native https module.
 * This bypasses the fetch() TLS issues in Next.js Turbopack + Node v24.
 */
export function sapRequest(url: string, options: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; data: any; headers: any }> {
    return new Promise((resolve, reject) => {
        const parsedUrl = new URL(url);
        const reqOptions: https.RequestOptions = {
            hostname: parsedUrl.hostname,
            port: parsedUrl.port || 443,
            path: parsedUrl.pathname + parsedUrl.search,
            method: options.method || 'GET',
            headers: options.headers || {},
            agent: insecureAgent,
        };

        const req = https.request(reqOptions, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                let parsed: any;
                try {
                    parsed = JSON.parse(data);
                } catch {
                    parsed = data;
                }
                resolve({
                    status: res.statusCode || 500,
                    data: parsed,
                    headers: res.headers,
                });
            });
        });

        req.on('error', (err) => {
            reject(err);
        });

        // Evitar conexiones colgadas: si SAP no responde en 30s, abortar (el retry lo reintenta)
        req.setTimeout(30000, () => {
            req.destroy(new Error('SAP request timeout (30s) - el servidor SAP no respondió'));
        });

        if (options.body) {
            req.write(options.body);
        }
        req.end();
    });
}

/**
 * sapRequest with retry logic for network errors.
 */
export async function sapRequestWithRetry(url: string, options: { method?: string; headers?: Record<string, string>; body?: string }, retries = 3, backoff = 1000) {
    for (let i = 0; i < retries; i++) {
        try {
            return await sapRequest(url, options);
        } catch (err: any) {
            if (i < retries - 1) {
                const delay = backoff * Math.pow(2, i);
                console.warn(`SAP Request Attempt ${i + 1} failed (${err.message}). Retrying in ${delay}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
                continue;
            }
            throw err;
        }
    }
    throw new Error(`SAP request failed after ${retries} retries`);
}

/**
 * Calcula el dígito de verificación DIAN (Colombia) para un NIT base.
 */
export function calcularDigitoVerificacionDIAN(nitBase: string): number {
    const primes = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
    const digits = nitBase.replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < digits.length && i < primes.length; i++) {
        sum += Number(digits[digits.length - 1 - i]) * primes[i];
    }
    const rem = sum % 11;
    return rem > 1 ? 11 - rem : rem;
}

/**
 * Construye variantes de FederalTaxID / CardCode (con y sin dígito de verificación DIAN)
 * y el filtro OData correspondiente para SAP Service Layer.
 */
export function construirVariantesNit(nit: string) {
    const rawNit = String(nit || '').trim();
    const cleanNit = rawNit.replace(/[^0-9]/g, '');
    const dashParts = rawNit.split('-');
    const baseNit = dashParts[0].replace(/[^0-9]/g, '');

    const taxIdCandidates = new Set<string>();
    const codeBases = new Set<string>();
    const allowedNumericNits = new Set<string>();

    if (rawNit) taxIdCandidates.add(rawNit);
    if (cleanNit) {
        taxIdCandidates.add(cleanNit);
        codeBases.add(cleanNit);
        allowedNumericNits.add(cleanNit);
    }
    if (baseNit) {
        taxIdCandidates.add(baseNit);
        codeBases.add(baseNit);
        allowedNumericNits.add(baseNit);
    }

    if (rawNit.includes('-') && dashParts.length > 1) {
        const dvFromRaw = dashParts[1].replace(/[^0-9]/g, '');
        if (baseNit && dvFromRaw) {
            taxIdCandidates.add(`${baseNit}${dvFromRaw}`);
            taxIdCandidates.add(`${baseNit}-${dvFromRaw}`);
            codeBases.add(`${baseNit}${dvFromRaw}`);
            allowedNumericNits.add(`${baseNit}${dvFromRaw}`);
        }
    }

    if (baseNit.length >= 7 && baseNit.length <= 9) {
        const dv = calcularDigitoVerificacionDIAN(baseNit);
        taxIdCandidates.add(`${baseNit}${dv}`);
        taxIdCandidates.add(`${baseNit}-${dv}`);
        codeBases.add(`${baseNit}${dv}`);
        allowedNumericNits.add(`${baseNit}${dv}`);

        if (!rawNit.includes('-') && cleanNit.length === 9) {
            taxIdCandidates.add(`${cleanNit.substring(0, 8)}-${cleanNit.substring(8)}`);
        }
    }

    if (!rawNit.includes('-') && cleanNit.length === 10) {
        const base9 = cleanNit.substring(0, 9);
        const dv10 = cleanNit.substring(9);
        if (calcularDigitoVerificacionDIAN(base9) === Number(dv10)) {
            taxIdCandidates.add(base9);
            taxIdCandidates.add(`${base9}-${dv10}`);
            codeBases.add(base9);
            allowedNumericNits.add(base9);
        }
    }

    const filterClauses: string[] = [];
    for (const candidate of taxIdCandidates) {
        const escaped = candidate.replace(/'/g, "''");
        if (escaped) filterClauses.push(`FederalTaxID eq '${escaped}'`);
    }
    for (const codeBase of codeBases) {
        if (!codeBase) continue;
        for (const prefix of ['', 'P', 'AC', 'PN', 'PE']) {
            filterClauses.push(`CardCode eq '${prefix}${codeBase}'`);
            if (prefix) {
                filterClauses.push(`CardCode eq '${prefix}${codeBase}-01'`);
            }
        }
    }

    return {
        rawNit,
        cleanNit,
        baseNit,
        taxIdCandidates: Array.from(taxIdCandidates),
        codeBases: Array.from(codeBases),
        allowedNumericNits,
        nitFilter: `(${filterClauses.join(' or ')})`,
    };
}

/**
 * Reglas especiales de fecha de vencimiento por acuerdo de pago con proveedor:
 * - METALMECANICAS ARIAS S.A.S (NIT 811044001): acuerdo de pago semestral los 20 de junio y 20 de diciembre.
 *   Calcula el próximo corte semestral (20-jun o 20-dic) respecto a max(fechaDocumento, hoy Colombia).
 *   Ej.: entre 21-dic-2026 y 20-jun-2027 devuelve '2027-06-20'; luego pasa automáticamente a '2027-12-20'.
 */
export function obtenerFechaVencimientoEspecial(nit: string, fechaDocumento?: string | null): string | null {
    const nitBase = String(nit || '').split('-')[0].replace(/\D/g, '');
    if (nitBase !== '811044001') return null;

    const todayCol = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());

    const refIso =
        fechaDocumento && /^\d{4}-\d{2}-\d{2}$/.test(fechaDocumento) && fechaDocumento > todayCol
            ? fechaDocumento
            : todayCol;

    const year = Number(refIso.slice(0, 4));
    const jun20 = `${year}-06-20`;
    const dec20 = `${year}-12-20`;

    if (refIso <= jun20) return jun20;
    if (refIso <= dec20) return dec20;
    return `${year + 1}-06-20`;
}

export async function createSapDraft(payload: SapDraftPayload) {
    const { 
        nit, 
        total, 
        distribuciones, 
        anticipo, 
        observations, 
        nroFactura, 
        docTypeDesc = 'FACTURA',
        itemId,
        proveedorName,
        docCurrency
    } = payload;

    if (!nit || total === undefined || total === null) {
        throw new Error('Missing required SAP data (NIT or Total)');
    }

    const loginUrl = process.env.SAP_API_URL || "https://200.7.96.194:50000/b1s/v1/Login";
    const baseUrl = loginUrl.replace('/Login', '');
    
    // 1. LOGIN
    console.log(`SAP Draft [${nroFactura}]: Logging in to SAP...`);
    let password = (process.env.SAP_PASSWORD || "2023Fir#.*").trim();
    if (password === "2023Fir" || password === '"2023Fir') {
        // Workaround para Next.js dotenv parser que corta el texto después del #
        password = "2023Fir#.*";
    }

    const reqBody = JSON.stringify({
        CompanyDB: (process.env.SAP_COMPANY_DB || "Firplak_SA").trim(),
        Password: password,
        UserName: (process.env.SAP_USERNAME || "manager").trim(),
        Language: 23
    });
    console.log("SAP LOGIN ATTEMPT URL:", loginUrl);
    console.log("SAP LOGIN ATTEMPT BODY:", reqBody);
    
    const loginRes = await sapRequestWithRetry(loginUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: reqBody,
    });

    if (loginRes.status !== 200) {
        console.error('SAP Login Error:', loginRes.data);
        throw new Error(`Failed to authenticate with SAP: ${JSON.stringify(loginRes.data)}`);
    }

    const sessionId = loginRes.data.SessionId;
    // Extract B1SESSION cookie from set-cookie header
    const rawCookies = loginRes.headers['set-cookie'];
    const cookieStr = Array.isArray(rawCookies) ? rawCookies.join('; ') : (rawCookies || '');
    const authHeaders = { 'Cookie': `B1SESSION=${sessionId}; ${cookieStr}` };

    console.log(`SAP Draft [${nroFactura}]: Login successful (Session: ${sessionId})`);

    try {
        // 2. SEARCH BUSINESS PARTNER BY NIT (Búsqueda flexible: exacta, con/sin DV DIAN o por CardCode)
        console.log(`SAP Draft [${nroFactura}]: Buscando Socio de Negocio para NIT ${nit}...`);

        const { rawNit, cleanNit, baseNit, codeBases, allowedNumericNits, nitFilter } = construirVariantesNit(nit);

        // 1. Intentar buscar directamente como Proveedor (CardType eq 'cSupplier') para evitar que la paginación
        // de SAP (20 registros máx) devuelva solo clientes (cCustomer) cuando un mismo NIT tiene decenas de sucursales de venta (ej: Sodimac).
        let bpUrl = `${baseUrl}/BusinessPartners?$filter=${encodeURIComponent(`${nitFilter} and CardType eq 'cSupplier'`)}&$select=CardCode,CardName,FederalTaxID,CardType`;
        let bpRes = await sapRequestWithRetry(bpUrl, { headers: authHeaders });

        if (bpRes.status !== 200 || !bpRes.data.value || bpRes.data.value.length === 0) {
            // Fallback 1: consultar sin filtro de tipo para obtener candidatos o error descriptivo
            bpUrl = `${baseUrl}/BusinessPartners?$filter=${encodeURIComponent(nitFilter)}&$select=CardCode,CardName,FederalTaxID,CardType`;
            bpRes = await sapRequestWithRetry(bpUrl, { headers: authHeaders });
        }

        if ((bpRes.status !== 200 || !bpRes.data.value || bpRes.data.value.length === 0) && baseNit.length >= 7) {
            // Fallback 2: búsqueda por prefijo de NIT en FederalTaxID (cubre espacios, puntos o CardCodes como -02/-03)
            const prefixFilter = `startswith(FederalTaxID,'${baseNit}') and CardType eq 'cSupplier'`;
            let flexRes = await sapRequestWithRetry(
                `${baseUrl}/BusinessPartners?$filter=${encodeURIComponent(prefixFilter)}&$select=CardCode,CardName,FederalTaxID,CardType`,
                { headers: authHeaders }
            );
            if (flexRes.status !== 200 || !flexRes.data.value || flexRes.data.value.length === 0) {
                flexRes = await sapRequestWithRetry(
                    `${baseUrl}/BusinessPartners?$filter=${encodeURIComponent(`startswith(FederalTaxID,'${baseNit}')`)}&$select=CardCode,CardName,FederalTaxID,CardType`,
                    { headers: authHeaders }
                );
            }
            if (flexRes.status === 200 && Array.isArray(flexRes.data?.value)) {
                const filteredFlex = (flexRes.data.value as SapBusinessPartner[]).filter((bp) => {
                    const taxDigits = String(bp.FederalTaxID || '').replace(/[^0-9]/g, '');
                    const codeUpper = String(bp.CardCode || '').toUpperCase().replace(/\s+/g, '');
                    return allowedNumericNits.has(taxDigits) || codeBases.some((cb) => codeUpper.includes(cb));
                });
                if (filteredFlex.length > 0) {
                    bpRes = { ...flexRes, data: { ...flexRes.data, value: filteredFlex } };
                }
            }
        }

        if (bpRes.status !== 200) {
            throw new Error(`Failed to find Business Partner in SAP: ${JSON.stringify(bpRes.data)}`);
        }

        if (!bpRes.data.value || bpRes.data.value.length === 0) {
            throw new Error(`Supplier with NIT ${nit} not found in SAP. Verifique que el proveedor exista y el NIT sea correcto (buscado también con dígito de verificación DIAN).`);
        }

        // Aceptar proveedores con prefijo SAP permitido: AC o cualquier prefijo que empiece con P (P, PN, PE, etc.)
        const allBPs = bpRes.data.value as SapBusinessPartner[];
        const validVendors = allBPs.filter((v) => {
            const candidateCardCode = String(v.CardCode || '').toUpperCase().replace(/\s+/g, '');
            const isAllowedPrefix = candidateCardCode.startsWith('AC') || candidateCardCode.startsWith('P');
            const isSupplier = v.CardType === 'sSupplier' || v.CardType === 'cSupplier' || v.CardType === 'S';
            return isAllowedPrefix && isSupplier;
        });

        if (validVendors.length === 0) {
            const candidates = allBPs.map((v) => `${v.CardCode || 'N/A'} (${v.CardType || 'sin tipo'})`).join(', ');
            throw new Error(`Supplier with NIT ${nit} not found in SAP with allowed prefix AC/P. Candidates ignored: ${candidates || 'none'}`);
        }

        // Regla de cuentas: verificar si alguna distribución contiene las cuentas 22050510 o 22100510
        const requiresPN = Array.isArray(distribuciones) && distribuciones.some((d) => {
            const rawAccount = String(d.cuenta || '').trim();
            const accountCode = rawAccount.split(/[\s-]/)[0].trim();
            return accountCode === '22050510' || accountCode === '22100510' || rawAccount.includes('22050510') || rawAccount.includes('22100510');
        });

        let vendorMatch: SapBusinessPartner | undefined;

        if (requiresPN) {
            // Cuando en la aprobación de facturas escojan las cuentas 22050510 y 22100510
            // se debe buscar el código SN del proveedor que empiece por PN.
            // En caso de que no tenga PN, ahí sí se deja el AC.
            // Pero si tiene los 2, siempre que escojan estas cuentas se debe poner el que empiece por PN.
            vendorMatch = validVendors.find((v) => {
                const code = String(v.CardCode || '').toUpperCase().replace(/\s+/g, '');
                return code.startsWith('PN');
            });

            if (!vendorMatch) {
                console.log(`SAP Draft [${nroFactura}]: Cuenta 22050510/22100510 detectada pero no se encontró código con prefijo PN para NIT ${nit}. Usando código alternativo (AC)...`);
                vendorMatch = validVendors.find((v) => {
                    const code = String(v.CardCode || '').toUpperCase().replace(/\s+/g, '');
                    return code.startsWith('AC');
                }) || validVendors[0];
            } else {
                console.log(`SAP Draft [${nroFactura}]: Cuenta 22050510/22100510 detectada. Se seleccionó código SN con prefijo PN: ${vendorMatch.CardCode}`);
            }
        } else {
            // Para otras cuentas: priorizar AC si existe; si no, PN u otro permitido
            vendorMatch = validVendors.find((v) => {
                const code = String(v.CardCode || '').toUpperCase().replace(/\s+/g, '');
                return code.startsWith('AC');
            }) || validVendors.find((v) => {
                const code = String(v.CardCode || '').toUpperCase().replace(/\s+/g, '');
                return code.startsWith('PN');
            }) || validVendors[0];
        }

        const match = vendorMatch;
        const cardCode = payload.cardCode || match.CardCode;
        const cardName = match.CardName;
        const cardType = match.CardType;
        
        console.log(`SAP Draft [${nroFactura}]: Found BP ${cardCode} (${cardName}) type [${cardType}] for NIT ${nit}`);
        
        if (cardType !== 'sSupplier' && cardType !== 'cSupplier' && cardType !== 'S') {
            console.warn(`SAP Draft [${nroFactura}]: ADVERTENCIA - El Socio de Negocio encontrado no es de tipo Proveedor (Tipo: ${cardType}). SAP podría rechazar el documento.`);
        }

        // 3. BUILD DOCUMENT LINES — Look up ItemCode, Description and TaxCode from Supabase Articulos table
        const draftUrl = process.env.SAP_DRAFTS_URL || `${baseUrl}/Drafts`;
        const documentLines: any[] = [];
        
        if (Array.isArray(distribuciones) && distribuciones.length > 0) {
            // Cargar todos los artículos y cuentas para mapeo exacto y resolución inteligente de fallbacks
            let allArticulos: any[] = [];
            let allCuentas: any[] = [];
            
            try {
                const [articulosRes, cuentasRes] = await Promise.all([
                    supabase.from('Articulos').select('ItemCode, Dscription, TaxCode, AcctCode'),
                    supabase.from('cuentas').select('Título, id').not('Título', 'ilike', '0000%')
                ]);
                
                allArticulos = articulosRes.data || [];
                allCuentas = cuentasRes.data || [];
            } catch (fetchErr) {
                console.error('Error fetching articles/cuentas from Supabase:', fetchErr);
            }

            // Si las líneas vienen con valor 0 o indefinido pero se pasó un total > 0, calcular/distribuir
            const totalNumericValor = distribuciones.reduce((sum, d) => sum + (Number(d.valor) || 0), 0);
            const numericTotal = Number(String(total).replace(/[^0-9.-]/g, '')) || 0;
            if (totalNumericValor === 0 && numericTotal > 0 && distribuciones.length > 0) {
                console.warn(`SAP Draft [${nroFactura}]: Distribuciones had 0 values! Distributing total (${numericTotal}) across ${distribuciones.length} line(s).`);
                let remaining = numericTotal;
                distribuciones.forEach((d, idx) => {
                    if (distribuciones.length === 1) {
                        d.valor = numericTotal;
                    } else if (idx === distribuciones.length - 1) {
                        d.valor = remaining;
                    } else {
                        const pct = Number(d.porcentaje);
                        const lineVal = (pct > 0 && pct < 100) ? Math.round((pct / 100) * numericTotal) : Math.round(numericTotal / distribuciones.length);
                        d.valor = lineVal;
                        remaining -= lineVal;
                    }
                });
            }

            for (const dist of distribuciones) {
                const rawAccount = dist.cuenta || '';
                let accountCode = rawAccount.split(' ')[0].trim();
                
                const rawCC = String(dist.centroCostos || dist.centroCosto || '').trim();
                let costCenter = "";
                
                if (rawCC.includes(' - ')) {
                    costCenter = rawCC.split(' - ')[0].trim();
                } else {
                    costCenter = rawCC;
                }

                if (costCenter === "N / A" || costCenter === "N/A" || !costCenter || costCenter.toLowerCase().includes("no aplica")) {
                    costCenter = "";
                } else {
                    // Limpiar espacios accidentales en el código del centro de costo (ej. "IP- IRTML" -> "IP-IRTML")
                    costCenter = costCenter.replace(/\s+/g, '');
                }

                // 1. Búsqueda directa por código de cuenta
                let mappedArticulo = allArticulos.find(a => String(a.AcctCode) === String(accountCode));

                // 2. Si viene con 0000 o no se encuentra por código, resolver por descripción
                if (!mappedArticulo && (accountCode === '0000' || !accountCode || isNaN(Number(accountCode)) || accountCode.length < 6)) {
                    const descPart = rawAccount.replace(/^[\d\s-]+/, '').trim().toLowerCase();
                    
                    // Reglas específicas para servicios de materia prima (740105xx)
                    if (descPart.includes('materia prima') && descPart.includes('transporte')) {
                        accountCode = '74010515';
                    } else if (descPart.includes('materia prima') && descPart.includes('arrendamiento')) {
                        accountCode = '74010510';
                    } else if (descPart.includes('materia prima')) {
                        accountCode = '74010505';
                    } else {
                        // Buscar en catálogo de cuentas activas por coincidencia de descripción
                        const matchedCuenta = allCuentas.find(c => {
                            const cDesc = (c.Título || '').replace(/^[\d\s-]+/, '').trim().toLowerCase();
                            return cDesc === descPart || (cDesc.length > 6 && descPart.includes(cDesc));
                        });
                        
                        if (matchedCuenta) {
                            accountCode = matchedCuenta.Título.split(' ')[0].trim();
                        }
                    }

                    // Reintentar mapeo con el código resuelto
                    mappedArticulo = allArticulos.find(a => String(a.AcctCode) === String(accountCode));
                    
                    // Si aún no está por código, intentar mapeo directo por descripción en Articulos
                    if (!mappedArticulo) {
                        mappedArticulo = allArticulos.find(a => {
                            const artDesc = (a.Dscription || '').toLowerCase();
                            return artDesc === descPart || (artDesc.length > 6 && descPart.includes(artDesc));
                        });
                        if (mappedArticulo && mappedArticulo.AcctCode) {
                            accountCode = String(mappedArticulo.AcctCode);
                        }
                    }
                }

                console.log(`SAP Draft: Mapping dist account "${rawAccount}" -> Resolved Account: ${accountCode} -> found item: ${mappedArticulo?.ItemCode}`);
                
                const itemCode = mappedArticulo?.ItemCode || "";
                const itemDescription = mappedArticulo?.Dscription || `${docTypeDesc} ${nroFactura}`;
                const taxCode = mappedArticulo?.TaxCode || "IVADC3";
                const finalAccountCode = mappedArticulo?.AcctCode ? String(mappedArticulo.AcctCode) : String(accountCode);
                const numericValor = Number(dist.valor) || 0;

                documentLines.push({
                    ItemCode: itemCode ? String(itemCode).substring(0, 50) : undefined,
                    ItemDescription: String(itemDescription).substring(0, 100),
                    AccountCode: String(finalAccountCode).substring(0, 50),
                    ...(costCenter ? { 
                        CostingCode: String(costCenter).substring(0, 8),
                        U_CentroCostos: String(costCenter).substring(0, 30)
                    } : {}),
                    UnitPrice: numericValor,
                    LineTotal: numericValor,
                    TaxCode: String(taxCode).substring(0, 8),
                    ...(docCurrency ? { Currency: docCurrency } : {})
                });
            }
        }

        if (documentLines.some(l => !l.ItemCode)) {
            const missing = documentLines.filter(l => !l.ItemCode).map(l => l.AccountCode).join(', ');
            throw new Error(`Error: Las siguientes cuentas no tienen un artículo asociado en Supabase: ${missing}. Por favor regístralas en la tabla Articulos.`);
        }

        if (documentLines.length === 0) {
            throw new Error('No valid distribution lines provided for SAP Draft');
        }

        // 4. GET SERIES ID IF PROVIDED
        // A solicitud del usuario, NUNCA usar Series de SAP. Siempre usar manual con el Consecutivo.
        
        // 5. CREATE DRAFT (oPurchaseInvoices)
        const finalComments = String(observations || '').trim();
        
        const draftDocDate = new Date().toISOString().split('T')[0];
        const specialDueDate = obtenerFechaVencimientoEspecial(nit, draftDocDate);

        const draftBody: any = {
            DocObjectCode: "oPurchaseInvoices",
            DocType: "dDocument_Items",
            CardCode: String(cardCode).substring(0, 50),
            NumAtCard: String(nroFactura || '').substring(0, 100),
            DocDate: draftDocDate,
            ...(specialDueDate ? { DocDueDate: specialDueDate } : {}),
            Comments: finalComments.substring(0, 250), // SAP limit is usually 250
            DocumentLines: documentLines,
            Series: -1, // Manual
            HandWritten: "tYES",
            ...(docCurrency ? { DocCurrency: docCurrency } : {})
        };

        const consecutivoValue = payload.consecutivo ? parseInt(payload.consecutivo.toString(), 10) : (itemId ? parseInt(itemId.toString(), 10) : null);
        if (consecutivoValue && !isNaN(consecutivoValue)) {
            draftBody.DocNum = consecutivoValue;
            console.log(`SAP Draft [${nroFactura}]: Consecutivo Manual [${draftBody.DocNum}] - ${cardName}`);
        } else {
            console.log(`SAP Draft [${nroFactura}]: Sin consecutivo manual válido, se dejará en blanco para asignación automática.`);
        }

        console.log(`SAP Draft [${nroFactura}]: Creating draft with ${documentLines.length} lines...`);

        let createDraftRes = await sapRequestWithRetry(draftUrl, {
            method: 'POST',
            headers: { 
                'Content-Type': 'application/json',
                ...authHeaders
            },
            body: JSON.stringify(draftBody),
        });

        // FALLBACK PARA 502 PROXY ERROR:
        // A veces el Service Layer se cae (502) si se envía un DocNum duplicado en Series manual (-1).
        // Si recibimos 502, reintentamos la creación permitiendo que SAP asigne el DocNum automáticamente.
        if (createDraftRes.status === 502 && draftBody.Series === -1) {
            console.warn(`SAP Draft [${nroFactura}]: 502 Proxy Error detectado. Reintentando sin DocNum manual para evitar conflictos...`);
            delete draftBody.Series;
            delete draftBody.HandWritten;
            delete draftBody.DocNum;
            
            createDraftRes = await sapRequestWithRetry(draftUrl, {
                method: 'POST',
                headers: { 
                    'Content-Type': 'application/json',
                    ...authHeaders
                },
                body: JSON.stringify(draftBody),
            });
        }

        if (createDraftRes.status !== 201 && createDraftRes.status !== 200) {
            const sapError = createDraftRes.data?.error?.message?.value || JSON.stringify(createDraftRes.data);
            const firstLineInfo = documentLines.length > 0 
                ? ` (Línea 1: Cuenta ${documentLines[0].AccountCode}, Item ${documentLines[0].ItemCode}, CC ${documentLines[0].CostingCode})` 
                : "";
            throw new Error(`Failed to create SAP Draft: ${sapError}${firstLineInfo}`);
        }

        console.log(`SAP Draft [${nroFactura}]: Created successfully with DocEntry ${createDraftRes.data.DocEntry}`);

        return {
            success: true,
            draftId: createDraftRes.data.DocEntry,
            cardCode
        };

    } finally {
        // 4. SAP LOGOUT — always release the session
        try {
            const logoutUrl = `${baseUrl}/Logout`;
            await sapRequest(logoutUrl, {
                method: 'POST',
                headers: authHeaders
            });
            console.log(`SAP Draft [${nroFactura}]: Session logged out.`);
        } catch (logoutErr) {
            console.warn('SAP Logout failed (non-critical):', logoutErr);
        }
    }
}


export interface SapOpenGoodsReceipt {
    docEntry: number;
    docNum: string;
    docDate: string;
    cardCode: string;
    cardName: string;
    numAtCard: string;
    docTotal: number;
    vatSum: number;
    subtotal: number;
    docCurrency: string;
    comments: string;
}

/**
 * Consulta las Entradas de Mercancías abiertas (PurchaseDeliveryNotes / GRPO)
 * en SAP Business One para todos los CardCodes de proveedor asociados a un NIT.
 */
export async function getOpenGoodsReceiptsByNit(nit: string): Promise<{
    entradas: SapOpenGoodsReceipt[];
    cardCodes: string[];
}> {
    if (!nit || !nit.trim()) {
        return { entradas: [], cardCodes: [] };
    }

    const loginUrl = process.env.SAP_API_URL || "https://200.7.96.194:50000/b1s/v1/Login";
    const baseUrl = loginUrl.replace('/Login', '');

    let password = (process.env.SAP_PASSWORD || "2023Fir#.*").trim();
    if (password === "2023Fir" || password === '"2023Fir') {
        password = "2023Fir#.*";
    }

    const loginRes = await sapRequestWithRetry(loginUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            CompanyDB: (process.env.SAP_COMPANY_DB || "Firplak_SA").trim(),
            Password: password,
            UserName: (process.env.SAP_USERNAME || "manager").trim(),
            Language: 23,
        }),
    });

    if (loginRes.status !== 200) {
        throw new Error(`No se pudo autenticar en SAP (${loginRes.status})`);
    }

    const setCookies = loginRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookies)
        ? setCookies.map((c: string) => c.split(';')[0]).join('; ')
        : (loginRes.data?.SessionId ? `B1SESSION=${loginRes.data.SessionId}` : '');

    const authHeaders: Record<string, string> = {
        Cookie: cookieHeader,
        Prefer: 'odata.maxpagesize=100',
    };

    try {
        const { nitFilter, allowedNumericNits } = construirVariantesNit(nit);
        if (!nitFilter || nitFilter === '()') {
            return { entradas: [], cardCodes: [] };
        }

        const bpUrl = `${baseUrl}/BusinessPartners?$filter=CardType eq 'cSupplier' and ${nitFilter}&$select=CardCode,CardName,FederalTaxID,Valid`;
        const bpRes = await sapRequestWithRetry(encodeURI(bpUrl), {
            method: 'GET',
            headers: authHeaders,
        });

        if (bpRes.status !== 200) {
            throw new Error(`Error consultando proveedor en SAP (${bpRes.status})`);
        }

        const bps: SapBusinessPartner[] = bpRes.data?.value || [];
        const matchedCardCodes = Array.from(
            new Set(
                bps
                    .filter((bp) => {
                        const fedNum = String(bp.FederalTaxID || '').replace(/\D/g, '');
                        const codeNum = String(bp.CardCode || '').split('-')[0].replace(/\D/g, '');
                        return (
                            allowedNumericNits.has(fedNum) ||
                            allowedNumericNits.has(codeNum) ||
                            !fedNum
                        );
                    })
                    .map((bp) => String(bp.CardCode || '').trim())
                    .filter(Boolean)
            )
        );

        if (matchedCardCodes.length === 0) {
            return { entradas: [], cardCodes: [] };
        }

        const cardCodeFilter = matchedCardCodes
            .map((cc) => `CardCode eq '${cc.replace(/'/g, "''")}'`)
            .join(' or ');

        const pdnUrl = `${baseUrl}/PurchaseDeliveryNotes?$filter=DocumentStatus eq 'bost_Open' and (${cardCodeFilter})&$orderby=DocDate desc,DocEntry desc&$top=50&$select=DocEntry,DocNum,DocDate,CardCode,CardName,NumAtCard,DocTotal,VatSum,DocCurrency,Comments`;
        const pdnRes = await sapRequestWithRetry(encodeURI(pdnUrl), {
            method: 'GET',
            headers: authHeaders,
        });

        if (pdnRes.status !== 200) {
            throw new Error(`Error consultando entradas de mercancías en SAP (${pdnRes.status})`);
        }

        const rawList: any[] = pdnRes.data?.value || [];
        const entradas: SapOpenGoodsReceipt[] = rawList.map((d) => {
            const docTotal = Number(d.DocTotal) || 0;
            const vatSum = Number(d.VatSum) || 0;
            return {
                docEntry: Number(d.DocEntry),
                docNum: String(d.DocNum ?? d.DocEntry ?? ''),
                docDate: String(d.DocDate || '').split('T')[0],
                cardCode: String(d.CardCode || ''),
                cardName: String(d.CardName || ''),
                numAtCard: String(d.NumAtCard || ''),
                docTotal,
                vatSum,
                subtotal: Math.round((docTotal - vatSum) * 100) / 100,
                docCurrency: String(d.DocCurrency || '$'),
                comments: String(d.Comments || ''),
            };
        });

        return { entradas, cardCodes: matchedCardCodes };
    } finally {
        try {
            await sapRequest(`${baseUrl}/Logout`, {
                method: 'POST',
                headers: authHeaders,
            });
        } catch {
            // non-critical
        }
    }
}
