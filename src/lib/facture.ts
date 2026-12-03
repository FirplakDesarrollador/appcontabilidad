import { createClient } from '@supabase/supabase-js';

export interface ReceiveGoodsPayload {
  motive?: string;
  sourceDelivery?: string;
  canal?: string;
  medio?: string;
  receiverDocumentType?: string;
  receiverDocumentNumber: string;
  receiverName: string;
  receiverLastName: string;
  receiverJobTitle?: string;
  receiverOrganizationDepartment?: string;
  receiveDateTime?: string;
}

export interface AcceptPayload {
  motive?: string;
  sourceDelivery?: string;
  canal?: string;
  medio?: string;
}

export interface RejectPayload {
  motive?: string;
  observation: string;
  comments?: string;
  sourceDelivery?: string;
  canal?: string;
  medio?: string;
  codigoMotivo?: string;
}

export interface FactureResponse {
  success: boolean;
  data?: any;
  error?: string;
  status?: number;
}

const INBOX_BASE_URL = "https://fone-reception-inbox-pro.azurewebsites.net";
const CONSTANT_ID = "0b409936-666f-4a61-8efd-a9c400d9fa7f";

/**
 * Obtiene el token JWT de autenticación de Facture
 */
export async function getFactureAuthToken(): Promise<string> {
  const loginUrl = "https://api.facture.co/PLColab.Identity/Auth/Login";
  const user = process.env.FACTURE_API_USER || "890927404";
  const pass = process.env.FACTURE_API_PASSWORD || "|uLuG&W@SDUdQ26";

  const res = await fetch(loginUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      u: user,
      p: pass,
      ft: "issuer|Receiver"
    })
  });

  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Error de autenticación en Facture (${res.status}): ${errorText}`);
  }

  const data = await res.json();
  const token = data.accessToken || data.token || (typeof data === 'string' ? data : data.jwt);

  if (!token) {
    throw new Error("No se obtuvo accessToken en la respuesta de Facture.");
  }

  return token;
}

/**
 * Envía el evento RECEIVEGOODS (Recibo de Bienes y Servicios) a Facture
 */
export async function sendReceiveGoods(
  documentTokenBase64: string,
  payload: ReceiveGoodsPayload,
  authToken?: string
): Promise<FactureResponse> {
  try {
    const token = authToken || (await getFactureAuthToken());
    const url = `https://reception-domain-service.facture.co/PLColab.Documents/Document/RECEIVEGOODS/${encodeURIComponent(documentTokenBase64)}`;

    const bodyData = {
      motive: payload.motive || "Otro",
      sourceDelivery: payload.sourceDelivery || "INBOX",
      canal: payload.canal || "INBOX",
      medio: payload.medio || process.env.FACTURE_MEDIO_EMAIL || "recepcionfacturas@firplak.com",
      receiverDocumentType: payload.receiverDocumentType || "CC",
      receiverDocumentNumber: payload.receiverDocumentNumber,
      receiverName: payload.receiverName,
      receiverLastName: payload.receiverLastName,
      receiverJobTitle: payload.receiverJobTitle || "",
      receiverOrganizationDepartment: payload.receiverOrganizationDepartment || "",
      receiveDateTime: payload.receiveDateTime || new Date().toISOString()
    };

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://plataforma.facture.co",
        "Referer": "https://plataforma.facture.co/",
        "reception": "true",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify(bodyData)
    });

    const responseData = await res.json().catch(() => null);

    const errDesc = (responseData?.eventItems?.[0]?.shortDescription || responseData?.message || "").toLowerCase();
    const isSuccess = (res.ok && responseData?.isSuccess !== false) || 
      responseData?.isSuccess === true || 
      errDesc.includes('recibido') ||
      errDesc.includes('aceptado') ||
      errDesc.includes('ya se encuentra');

    if (!isSuccess) {
      return {
        success: false,
        status: res.status,
        error: responseData?.eventItems?.[0]?.shortDescription || responseData?.message || `Facture API returned status ${res.status}`,
        data: responseData
      };
    }

    return {
      success: true,
      status: res.status,
      data: responseData
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Error al comunicarse con la API de Facture"
    };
  }
}

/**
 * Envía el evento ACCEPT/V2 (Aceptación del Documento) a Facture
 */
export async function sendAcceptDocument(
  documentTokenBase64: string,
  payload?: AcceptPayload,
  authToken?: string
): Promise<FactureResponse> {
  try {
    const token = authToken || (await getFactureAuthToken());
    const url = `https://reception-domain-service.facture.co/PLColab.Documents/Document/ACCEPT/V2/${encodeURIComponent(documentTokenBase64)}`;

    const bodyData = {
      motive: payload?.motive || "Aceptación",
      sourceDelivery: payload?.sourceDelivery || "INBOX",
      canal: payload?.canal || "INBOX",
      medio: payload?.medio || process.env.FACTURE_MEDIO_EMAIL || "recepcionfacturas@firplak.com"
    };

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://plataforma.facture.co",
        "Referer": "https://plataforma.facture.co/",
        "reception": "true",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify(bodyData)
    });

    const responseData = await res.json().catch(() => null);

    const errDesc = (responseData?.eventItems?.[0]?.shortDescription || responseData?.message || "").toLowerCase();
    const isSuccess = (res.ok && responseData?.isSuccess !== false) || 
      responseData?.isSuccess === true || 
      errDesc.includes('aceptado') ||
      errDesc.includes('ya se encuentra');

    if (!isSuccess) {
      return {
        success: false,
        status: res.status,
        error: responseData?.eventItems?.[0]?.shortDescription || responseData?.message || `Facture API returned status ${res.status}`,
        data: responseData
      };
    }

    return {
      success: true,
      status: res.status,
      data: responseData
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Error al comunicarse con la API de Aceptación de Facture"
    };
  }
}

/**
 * Envía el evento REJECT/V2 (Rechazo de Documento) a Facture
 */
export async function sendRejectDocument(
  documentTokenBase64: string,
  payload: RejectPayload,
  authToken?: string
): Promise<FactureResponse> {
  try {
    const token = authToken || (await getFactureAuthToken());
    const url = `https://reception-domain-service.facture.co/PLColab.Documents/Document/REJECT/V2/${encodeURIComponent(documentTokenBase64)}`;

    const obsText = payload.observation || "Documento rechazado";
    const bodyData = {
      motive: payload.motive || "Documento con inconsistencias",
      observation: obsText,
      comments: payload.comments || obsText,
      sourceDelivery: payload.sourceDelivery || "INBOX",
      canal: payload.canal || "INBOX",
      medio: payload.medio || process.env.FACTURE_MEDIO_EMAIL || "890927404@factureinbox.co",
      codigoMotivo: payload.codigoMotivo || "01"
    };

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://plataforma.facture.co",
        "Referer": "https://plataforma.facture.co/",
        "reception": "true",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify(bodyData)
    });

    const responseData = await res.json().catch(() => null);

    const isSuccess = (res.ok && responseData?.isSuccess !== false) || 
      responseData?.isSuccess === true || 
      responseData?.eventItems?.[0]?.shortDescription?.includes('rechazado') ||
      responseData?.message?.includes('rechazado');

    if (!isSuccess) {
      return {
        success: false,
        status: res.status,
        error: responseData?.eventItems?.[0]?.shortDescription || responseData?.message || `Facture API returned status ${res.status}`,
        data: responseData
      };
    }

    return {
      success: true,
      status: res.status,
      data: responseData
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Error al comunicarse con la API de Rechazo de Facture"
    };
  }
}

/**
 * Dispara automáticamente el flujo de eventos Facture:
 * - Si es 'Aprobado': ejecuta Recibo de Bienes (RECEIVEGOODS) + Aceptación Expresa (ACCEPT/V2).
 * - Si es 'Rechazado': ejecuta Rechazo de Documento (REJECT/V2) utilizando la observación dada por el usuario.
 * Exclusivo para Facturas de Proveedores (Registro_Facturas).
 */
export async function triggerFactureEventForInvoice(
  invoiceId: number | string,
  action: 'Aprobado' | 'Rechazado' | string = 'Aprobado',
  extraDetails?: { responsableName?: string; observaciones?: string; spItemData?: any }
): Promise<FactureResponse> {
  const result = await runFactureEventForInvoice(invoiceId, action, extraDetails);
  await recordFactureEventResult(invoiceId, action, result);
  return result;
}

/**
 * Guarda el resultado del evento Facture en Registro_Facturas para poder detectar y reintentar fallos.
 * Requiere las columnas de la migración 20261105110000_facture_event_status.sql; si aún no existen,
 * el error se ignora para no afectar la aprobación.
 */
async function recordFactureEventResult(
  invoiceId: number | string,
  action: string,
  result: FactureResponse
): Promise<void> {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://zohdtksgxhbheaftgmsi.supabase.co";
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseKey || isNaN(Number(invoiceId))) return;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: current } = await supabase
      .from('Registro_Facturas')
      .select('evento_facture_intentos')
      .eq('ID', Number(invoiceId))
      .maybeSingle();

    const { error } = await supabase
      .from('Registro_Facturas')
      .update({
        evento_facture_estado: result.success ? 'ok' : 'error',
        evento_facture_accion: action,
        evento_facture_error: result.success ? null : String(result.error || 'Error desconocido').slice(0, 500),
        evento_facture_intentos: ((current as any)?.evento_facture_intentos || 0) + 1,
        evento_facture_fecha: new Date().toISOString()
      })
      .eq('ID', Number(invoiceId));
    if (error) {
      console.warn(`[Facture] No se pudo registrar el resultado del evento (¿falta la migración?): ${error.message}`);
    }
  } catch (err: any) {
    console.warn('[Facture] Error registrando resultado del evento:', err?.message);
  }
}

async function runFactureEventForInvoice(
  invoiceId: number | string,
  action: 'Aprobado' | 'Rechazado' | string = 'Aprobado',
  extraDetails?: { responsableName?: string; observaciones?: string; spItemData?: any }
): Promise<FactureResponse> {
  console.log(`[Facture] Iniciando flujo automático Facture (${action}) para factura ID ${invoiceId}...`);

  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://zohdtksgxhbheaftgmsi.supabase.co";
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpvaGR0a3NneGhiaGVhZnRnbXNpIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTcyMjk2MTE1MSwiZXhwIjoyMDM4NTM3MTUxfQ.Y-OdRzGTe0llD1VRPYxyUIo1man7MCeABlMrZVuAqus";
    const supabase = createClient(supabaseUrl, supabaseKey);

    // 0. Intentar procesar a través de la Supabase Edge Function 'facture-event'
    try {
      const { data: edgeData, error: edgeErr } = await supabase.functions.invoke('facture-event', {
        body: { invoiceId, action, extraDetails }
      });
      if (!edgeErr && edgeData && edgeData.success === true) {
        console.log(`[Facture] ✅ Evento Facture procesado mediante Supabase Edge Function 'facture-event':`, edgeData);
        return { success: true, data: edgeData };
      }
      if (edgeErr || (edgeData && !edgeData.success)) {
        console.warn(`[Facture] Aviso en Edge Function (se ejecutará fallback directo):`, edgeErr?.message || edgeData?.error || 'Falló Edge Function');
      }
    } catch (invokeErr: any) {
      console.warn(`[Facture] Invocación de Edge Function fallback:`, invokeErr.message);
    }

    // 1. Obtener la factura de Registro_Facturas (Fallback)
    const { data: invoice, error: fetchErr } = await supabase
      .from('Registro_Facturas')
      .select('ID, Nro_Factura, Nit, Proveedor, Responsable_de_Autorizar, Observaciones, Creado, FechaAprobacion')
      .eq('ID', Number(invoiceId))
      .single();

    if (fetchErr || !invoice) {
      console.warn(`[Facture] No se encontró la factura con ID ${invoiceId} en Registro_Facturas:`, fetchErr?.message);
      return { success: false, error: `Factura ID ${invoiceId} no encontrada` };
    }

    const rawNroFactura = (invoice.Nro_Factura || "").trim();
    const cleanNroFactura = rawNroFactura.replace(/^(FAC|FE)[-_]?/i, '').trim();
    const nroFactura = rawNroFactura; // Conservar el número exacto como principal para el LDF
    const cleanNit = (invoice.Nit || "").split('-')[0].trim().replace(/\D/g, '');

    if (!rawNroFactura) {
      return { success: false, error: "Nro_Factura no disponible" };
    }

    // 2. Obtener Token JWT
    const token = await getFactureAuthToken();

    // 3. Verificación rápida del LDF candidato directo (resuelve en <500ms usando NIT, número y fecha de emisión)
    let ldfString = "";
    const fechaBaseObj = invoice.Creado || invoice.FechaAprobacion;
    const baseDate = fechaBaseObj ? new Date(fechaBaseObj) : new Date();
    const isNC = rawNroFactura.toUpperCase().startsWith('NC') || 
                 rawNroFactura.toUpperCase().includes('NC') ||
                 (invoice.Proveedor && invoice.Proveedor.toUpperCase().includes('NC'));
    const primaryDocType = isNC ? 'NC-UBL' : 'FACTURA-UBL';

    // Probar primero el LDF exacto con los datos del documento y offsets recientes (0 a 7 días previos)
    const numVariantsQuick = [rawNroFactura];
    if (cleanNroFactura && !numVariantsQuick.includes(cleanNroFactura)) {
      numVariantsQuick.push(cleanNroFactura);
    }
    if (isNC) {
      const sinPrefijo = rawNroFactura.replace(/^NC[-_]?/i, '');
      if (sinPrefijo && !numVariantsQuick.includes(sinPrefijo)) numVariantsQuick.push(sinPrefijo);
      if (sinPrefijo && !numVariantsQuick.includes(`NC-${sinPrefijo}`)) numVariantsQuick.push(`NC-${sinPrefijo}`);
    }

    const quickCandidates: string[] = [];
    for (let offset = 0; offset <= 7; offset++) {
      const d = new Date(baseDate);
      d.setDate(baseDate.getDate() - offset);
      const dStr = d.toISOString().split('T')[0];
      for (const num of numVariantsQuick) {
        quickCandidates.push(`${primaryDocType}(${cleanNit};${num};${dStr};PRINCIPAL;PRINCIPAL)`);
      }
    }

    for (const candLdf of quickCandidates) {
      try {
        const testToken = Buffer.from(candLdf).toString('base64');
        const testUrl = `https://reception-domain-service.facture.co/PLColab.Documents/Document/RECEIVEGOODS/${encodeURIComponent(testToken)}`;
        const testRes = await fetch(testUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "reception": "true",
            "Authorization": `Bearer ${token}`
          },
          body: JSON.stringify({
            motive: "Otro",
            sourceDelivery: "INBOX",
            canal: "INBOX",
            medio: process.env.FACTURE_MEDIO_EMAIL || "recepcionfacturas@firplak.com",
            receiverDocumentType: "CC",
            receiverDocumentNumber: "123456789",
            receiverName: "Verificación",
            receiverLastName: "Contabilidad",
            receiveDateTime: new Date().toISOString()
          })
        });
        const testJson = await testRes.json().catch(() => null);
        const isSuccess = testJson?.isSuccess === true;
        const errDesc = (testJson?.eventItems?.[0]?.shortDescription || testJson?.message || "").toLowerCase();
        if (isSuccess || testRes.ok || errDesc.includes("recibido") || errDesc.includes("aceptado") || errDesc.includes("reclamar")) {
          ldfString = candLdf;
          console.log(`[Facture] ⚡ LDF verificado instantáneamente por candidato directo: ${ldfString}`);
          break;
        }
      } catch (_eQuick) {}
    }

    // Si el candidato directo no confirmó, buscar en el Inbox de Facture (PRINCIPAL y CONTADO)
    if (!ldfString) {
      try {
        const now = new Date();
        const ninetyDaysAgo = new Date();
        ninetyDaysAgo.setDate(now.getDate() - 90);
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const formatStartDate = (d: Date) => d.toISOString().split('T')[0] + "T00:00:00.00";
        const formatEndDate = (d: Date) => d.toISOString().split('T')[0] + "T23:59:59.00";

        const folders = ['PRINCIPAL', 'CONTADO'];

        searchLoop:
        for (const folder of folders) {
          for (let page = 1; page <= 5; page++) {
            const inboxUrl = new URL(`${INBOX_BASE_URL}/PLColab.Inbox/Notification/${folder}/With/RECEIVED;ACKNOWLEDGED;RECEIVEDGOODS/WithNot/ACCEPTED;REJECTED/${CONSTANT_ID}`);
            inboxUrl.searchParams.append("receiverStartingDate", formatStartDate(ninetyDaysAgo));
            inboxUrl.searchParams.append("receiverEndingDate", formatEndDate(tomorrow));
            inboxUrl.searchParams.append("pageIndex", String(page));
            inboxUrl.searchParams.append("pageSize", "100");

            const inboxRes = await fetch(inboxUrl.toString(), {
              method: "GET",
              headers: { "Authorization": `Bearer ${token}` }
            });

            if (!inboxRes.ok) break;
            const inboxData = await inboxRes.json();
            const items: any[] = inboxData?.items || inboxData || [];
            if (!items.length) break;

            const match = items.find(i => {
              const num = (i.number || i.documentCode || i.ldf || "").toUpperCase();
              const targetClean = cleanNroFactura.toUpperCase();
              const targetRaw = rawNroFactura.toUpperCase();
              const itemNit = String(i.supplierIdentification || "").split('-')[0].trim().replace(/\D/g, '');
              if (cleanNit && itemNit && itemNit !== cleanNit) return false;
              const itemNum = String(i.number || "").trim().toUpperCase();
              const itemCode = String(i.documentCode || "").trim().toUpperCase().replace(/^(FAC|FE|NC)[-_]?/i, '');
              const itemClean = itemNum.replace(/^(FAC|FE|NC)[-_]?/i, '');
              const targetSinNC = targetRaw.replace(/^NC[-_]?/i, '');
              return itemNum === targetRaw || itemNum === targetClean || itemNum === targetSinNC || itemClean === targetClean || itemCode === targetClean;
            });

            if (match && match.ldf) {
              ldfString = match.ldf;
              console.log(`[Facture] ✅ LDF oficial encontrado en carpeta ${folder} (Página ${page}) para ${nroFactura}: ${ldfString}`);
              break searchLoop;
            }
          }
        }
      } catch (inboxErr) {
        console.warn("[Facture] Error buscando en Inbox:", inboxErr);
      }
    }

    // Fallback por verificación si no se encontró en las páginas del Inbox.
    // Se prueban FACTURA-UBL, NC-UBL (Nota Crédito) y ND-UBL (Nota Débito)
    if (!ldfString) {
      const fechaBaseObj = invoice.Creado || invoice.FechaAprobacion;
      const baseDate = fechaBaseObj ? new Date(fechaBaseObj) : new Date();

      const isNC = rawNroFactura.toUpperCase().startsWith('NC') || 
                   rawNroFactura.toUpperCase().includes('NC') ||
                   (invoice.Proveedor && invoice.Proveedor.toUpperCase().includes('NC'));

      // Generar variantes de número (número crudo, limpio de prefijos FAC/FE, y variantes de NC)
      const numVariants = [rawNroFactura];
      if (cleanNroFactura && !numVariants.includes(cleanNroFactura)) {
        numVariants.push(cleanNroFactura);
      }
      if (isNC) {
        const digitsOnly = rawNroFactura.replace(/\D/g, '');
        if (digitsOnly && !numVariants.includes(digitsOnly)) numVariants.push(digitsOnly);
        if (digitsOnly && !numVariants.includes(`NC${digitsOnly}`)) numVariants.push(`NC${digitsOnly}`);
        if (digitsOnly && !numVariants.includes(`NC-${digitsOnly}`)) numVariants.push(`NC-${digitsOnly}`);
        if (digitsOnly && !numVariants.includes(`NC-NC${digitsOnly}`)) numVariants.push(`NC-NC${digitsOnly}`);
      }

      // Tipos de documento a probar en orden de probabilidad
      const docTypes = isNC ? ["NC-UBL", "FACTURA-UBL", "ND-UBL"] : ["FACTURA-UBL", "NC-UBL", "ND-UBL"];
      let validLdf = "";

      outerLoop:
      for (const docType of docTypes) {
        for (let offset = 0; offset <= 25; offset++) {
          for (const num of numVariants) {
            const candidateDate = new Date(baseDate);
            candidateDate.setDate(baseDate.getDate() - offset);
            const dateStr = candidateDate.toISOString().split('T')[0];
            const candidateLdf = `${docType}(${cleanNit};${num};${dateStr};PRINCIPAL;PRINCIPAL)`;

            try {
              const testToken = Buffer.from(candidateLdf).toString('base64');
              const testUrl = `https://reception-domain-service.facture.co/PLColab.Documents/Document/RECEIVEGOODS/${encodeURIComponent(testToken)}`;
              const testRes = await fetch(testUrl, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "reception": "true",
                  "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                  motive: "Otro",
                  sourceDelivery: "INBOX",
                  canal: "INBOX",
                  medio: process.env.FACTURE_MEDIO_EMAIL || "recepcionfacturas@firplak.com",
                  receiverDocumentType: "CC",
                  receiverDocumentNumber: "123456789",
                  receiverName: "Verificación",
                  receiverLastName: "Contabilidad",
                  receiveDateTime: new Date().toISOString()
                })
              });

              const testJson = await testRes.json().catch(() => null);
              const isSuccess = testJson?.isSuccess === true;
              const errDesc = (testJson?.eventItems?.[0]?.shortDescription || testJson?.message || "").toLowerCase();

              if (isSuccess || testRes.ok || errDesc.includes("recibido") || errDesc.includes("aceptado") || errDesc.includes("reclamar")) {
                validLdf = candidateLdf;
                console.log(`[Facture] ✅ LDF verificado (${docType}) con número ${num} y fecha (${dateStr}): ${validLdf}`);
                break outerLoop;
              }
            } catch (tErr) {}
          }
        }
      }

      const defaultDocType = isNC ? "NC-UBL" : "FACTURA-UBL";
      ldfString = validLdf || `${defaultDocType}(${cleanNit};${rawNroFactura};${baseDate.toISOString().split('T')[0]};PRINCIPAL;PRINCIPAL)`;
      console.log(`[Facture] LDF final determinado: ${ldfString}`);
    }

    const documentTokenBase64 = Buffer.from(ldfString).toString('base64');

    const fullResponsableName = extraDetails?.responsableName || invoice.Responsable_de_Autorizar || "Responsable Autorizador";
    const nameParts = fullResponsableName.trim().split(' ');
    const firstName = nameParts[0] || "Aprobador";
    const lastName = nameParts.slice(1).join(' ') || "Contabilidad";

    // -----------------------------------------------------------------------------------------
    // REGLA DE LA DIAN: PRIMERO SE EMITE SIEMPRE EL RECIBO DE BIENES (032). NO EN SIMULTÁNEO.
    // -----------------------------------------------------------------------------------------
    console.log(`[Facture] 📦 PASO 1: Emitiendo Recibo de Bienes (RECEIVEGOODS - 032) para factura ${nroFactura} (ID ${invoiceId})...`);
    const receiveResult = await sendReceiveGoods(documentTokenBase64, {
      motive: "Otro",
      sourceDelivery: "INBOX",
      canal: "INBOX",
      medio: process.env.FACTURE_MEDIO_EMAIL || "recepcionfacturas@firplak.com",
      receiverDocumentType: "CC",
      receiverDocumentNumber: "123456789",
      receiverName: firstName,
      receiverLastName: lastName,
      receiverJobTitle: "Responsable de Autorizar",
      receiverOrganizationDepartment: "Contabilidad",
      receiveDateTime: new Date().toISOString()
    }, token);

    if (receiveResult.success) {
      console.log(`[Facture] ✅ PASO 1 Exitoso: Recibo de Bienes transmitido para ${nroFactura}`);
    } else {
      console.warn(`[Facture] ⚠️ Respuesta PASO 1 (Recibo de Bienes) para ${nroFactura}:`, receiveResult.error);
    }

    // PASO INTERMEDIO: Pausa obligatoria de 2 segundos para sincronización previa del Evento 032 en la DIAN
    console.log(`[Facture] ⏳ Pausa de 2 segundos para sincronización obligatoria del Evento 032 en la DIAN...`);
    await new Promise(resolve => setTimeout(resolve, 2000));

    const isRechazado = typeof action === 'string' && action.toLowerCase().includes('rechaz');
    if (isRechazado) {
      const obsReason = extraDetails?.observaciones || invoice.Observaciones || "Documento rechazado por el autorizador";
      console.log(`[Facture] ❌ PASO 2: Emitiendo Rechazo (REJECT/V2 - 031) para factura ${nroFactura} (ID ${invoiceId}) con motivo: "${obsReason}"...`);
      
      const rejectResult = await sendRejectDocument(documentTokenBase64, {
        motive: "Documento con inconsistencias",
        observation: obsReason,
        comments: obsReason,
        sourceDelivery: "INBOX",
        canal: "INBOX",
        medio: process.env.FACTURE_MEDIO_EMAIL || "890927404@factureinbox.co",
        codigoMotivo: "01"
      }, token);

      if (rejectResult.success) {
        console.log(`[Facture] ✅ PASO 2 Exitoso: Rechazo (REJECT/V2) transmitido con éxito para ${nroFactura}`);
      } else {
        console.warn(`[Facture] ⚠️ Respuesta PASO 2 (Rechazo) para ${nroFactura}:`, rejectResult.error);
      }

      return {
        success: receiveResult.success || rejectResult.success,
        data: { receive: receiveResult.data, reject: rejectResult.data },
        error: rejectResult.error || receiveResult.error
      };
    } else {
      console.log(`[Facture] ✔️ PASO 2: Emitiendo Aceptación Expresa (ACCEPT/V2 - 033) para factura ${nroFactura} (ID ${invoiceId})...`);
      
      const acceptResult = await sendAcceptDocument(documentTokenBase64, {
        motive: "Aceptación",
        sourceDelivery: "INBOX",
        canal: "INBOX",
        medio: process.env.FACTURE_MEDIO_EMAIL || "recepcionfacturas@firplak.com"
      }, token);

      if (acceptResult.success) {
        console.log(`[Facture] ✅ PASO 2 Exitoso: Aceptación Expresa (ACCEPT/V2) transmitida con éxito para ${nroFactura}`);
      } else {
        console.warn(`[Facture] ⚠️ Respuesta PASO 2 (Aceptación Expresa) para ${nroFactura}:`, acceptResult.error);
      }

      return {
        success: Boolean(receiveResult.success && acceptResult.success),
        data: { receive: receiveResult.data, accept: acceptResult.data },
        error: acceptResult.error || receiveResult.error
      };
    }
  } catch (error: any) {
    console.error(`[Facture] Excepción en flujo automático Facture (${invoiceId}):`, error);
    return { success: false, error: error?.message || "Error al procesar eventos en Facture" };
  }
}

/**
 * Función compatible con versiones anteriores
 */
export async function triggerReceiveGoodsForInvoice(
  invoiceId: number | string,
  extraDetails?: { responsableName?: string; observaciones?: string }
): Promise<FactureResponse> {
  return triggerFactureEventForInvoice(invoiceId, 'Aprobado', extraDetails);
}

/**
 * Invoca la Edge Function 'sincronizar-con-facture' de Supabase para obtener documentos del Inbox de Facture
 */
export async function syncWithFacture(options?: {
  days?: number;
  isRead?: boolean;
  markAsRead?: boolean;
  maxPages?: number;
  pageSize?: number;
}): Promise<FactureResponse> {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://zohdtksgxhbheaftgmsi.supabase.co";
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpvaGR0a3NneGhiaGVhZnRnbXNpIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTcyMjk2MTE1MSwiZXhwIjoyMDM4NTM3MTUxfQ.Y-OdRzGTe0llD1VRPYxyUIo1man7MCeABlMrZVuAqus";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data, error } = await supabase.functions.invoke('sincronizar-con-facture', {
      body: options || {}
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err?.message || "Error al invocar la Edge Function sincronizar-con-facture" };
  }
}

