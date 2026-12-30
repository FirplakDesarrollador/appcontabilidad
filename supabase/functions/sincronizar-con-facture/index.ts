import { createClient } from 'jsr:@supabase/supabase-js@2'
import { unzipSync } from 'npm:fflate@0.8.2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-api-key',
}

const INBOX_BASE_URL = "https://fone-reception-inbox-pro.azurewebsites.net"
const RECEPTION_DOMAIN_URL = "https://reception-domain-service.facture.co"
const FACTURE_AUTH_URL = "https://api.facture.co/PLColab.Identity/Auth/Login"
const CONSTANT_ID = "0b409936-666f-4a61-8efd-a9c400d9fa7f"
const POWER_AUTOMATE_WEBHOOK = "https://8c18912a4169ec67aa9b39bdfb7cc3.10.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/13/workflows/8dee7c5363ad40c9957ff2439f937723/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=TuYk4u4aCqx_kWf4Ix5vS-MeNeUnvJqK6ikrRjyxiss"

interface FactureAttachment {
  name: string
  url: string
  path: string
  type: string
  size: number
  uploadedAt: string
}

function sanitizePathPart(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w.\- ]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
}

function guessMimeTypeFromFileName(fileName: string): string {
  const lower = String(fileName || '').toLowerCase()
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  if (lower.endsWith('.xls')) return 'application/vnd.ms-excel'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (lower.endsWith('.doc')) return 'application/msword'
  if (lower.endsWith('.txt')) return 'text/plain'
  if (lower.endsWith('.xml')) return 'application/xml'
  if (lower.endsWith('.zip')) return 'application/zip'
  return 'application/octet-stream'
}

/**
 * Descarga los anexos adicionales (ícono de clip) de una factura desde Facture,
 * descomprime el ZIP en memoria, sube cada archivo al bucket adjuntos_facturas
 * y retorna el arreglo listo para guardar en Registro_Facturas.adjuntos_url.
 */
async function descargarYSubirAdjuntosFacture(
  supabase: any,
  token: string,
  ldf: string,
  docNumberToSave: string,
  cleanNit: string
): Promise<FactureAttachment[]> {
  if (!ldf || !token) return []
  try {
    const attUrl = `${RECEPTION_DOMAIN_URL}/PLColab.Documents/Document/Attachments/${encodeURIComponent(ldf)}`
    const attRes = await fetch(attUrl, {
      headers: { Authorization: `Bearer ${token}` }
    })
    if (!attRes.ok) {
      if (attRes.status !== 404 && attRes.status !== 204) {
        console.warn(`[sincronizar-con-facture] Attachments HTTP ${attRes.status} para ${ldf}`)
      }
      return []
    }

    const rawBytes = new Uint8Array(await attRes.arrayBuffer())
    if (rawBytes.length < 4) return []

    const folderName = sanitizePathPart(docNumberToSave || cleanNit || 'factura') || 'factura'
    const filesToUpload: Array<{ name: string; bytes: Uint8Array; type: string }> = []

    const isZip = rawBytes[0] === 0x50 && rawBytes[1] === 0x4b
    if (isZip) {
      const unzipped = unzipSync(rawBytes)
      for (const [entryPath, fileBytes] of Object.entries(unzipped)) {
        if (!fileBytes || fileBytes.length === 0) continue
        if (entryPath.endsWith('/') || entryPath.includes('__MACOSX/')) continue
        const baseName = entryPath.split('/').pop() || entryPath
        if (!baseName || baseName.startsWith('.')) continue
        filesToUpload.push({
          name: baseName,
          bytes: fileBytes,
          type: guessMimeTypeFromFileName(baseName)
        })
      }
    } else {
      const cd = attRes.headers.get('content-disposition') || ''
      const fnMatch = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n"]+)/i)
      const baseName = fnMatch ? decodeURIComponent(fnMatch[1].trim()) : `adjunto_${folderName}.pdf`
      const contentType = attRes.headers.get('content-type') || guessMimeTypeFromFileName(baseName)
      filesToUpload.push({ name: baseName, bytes: rawBytes, type: contentType })
    }

    const uploaded: FactureAttachment[] = []
    for (const f of filesToUpload) {
      const safeName = sanitizePathPart(f.name) || `adjunto_${Date.now()}`
      const storagePath = `${folderName}/${safeName}`
      const { error: upErr } = await supabase.storage
        .from('adjuntos_facturas')
        .upload(storagePath, f.bytes, {
          contentType: f.type,
          upsert: true
        })

      if (upErr) {
        console.warn(`[sincronizar-con-facture] Error subiendo adjunto ${storagePath}:`, upErr.message)
        continue
      }

      const { data: pubUrlData } = supabase.storage
        .from('adjuntos_facturas')
        .getPublicUrl(storagePath)

      uploaded.push({
        name: f.name,
        url: pubUrlData.publicUrl,
        path: storagePath,
        type: f.type,
        size: f.bytes.length,
        uploadedAt: new Date().toISOString()
      })
    }

    if (uploaded.length > 0) {
      console.log(`[sincronizar-con-facture] 📎 ${uploaded.length} adjunto(s) de Facture guardados para ${docNumberToSave}: ${uploaded.map((u) => u.name).join(', ')}`)
    }
    return uploaded
  } catch (err: any) {
    console.warn(`[sincronizar-con-facture] Error procesando adjuntos de Facture para ${ldf}:`, err?.message || err)
    return []
  }
}

async function obtenerDatosResponsable(supabase: any, cleanNit: string) {
  let responsable: string | null = null
  let correo: string | null = null

  if (cleanNit) {
    const { data: provData } = await supabase
      .from('Proveedores_con_Responsable')
      .select('Responsable, Autorizador, Correo')
      .or(`Nit.eq.${cleanNit},Nit.like.${cleanNit}%`)
      .limit(1)

    if (provData && provData.length > 0) {
      responsable = provData[0].Responsable || provData[0].Autorizador || null
      if (provData[0].Correo && provData[0].Correo.includes('@') && !provData[0].Correo.toLowerCase().includes('test')) {
        correo = provData[0].Correo.trim().toLowerCase()
      }
    }
  }

  // Si no se encontró correo directo pero sí responsable, buscar por nombre
  if (responsable && !correo) {
    const cleanName = responsable.trim()
    const { data: nameMatch } = await supabase
      .from('Proveedores_con_Responsable')
      .select('Correo')
      .or(`Responsable.ilike.%${cleanName}%,Autorizador.ilike.%${cleanName}%`)
      .not('Correo', 'is', null)
      .neq('Correo', 'test')
      .limit(1)

    if (nameMatch && nameMatch.length > 0 && nameMatch[0].Correo && nameMatch[0].Correo.includes('@')) {
      correo = nameMatch[0].Correo.trim().toLowerCase()
    } else {
      const { data: userMatch } = await supabase
        .from('usuarios')
        .select('correo')
        .ilike('nombre', `%${cleanName}%`)
        .limit(1)

      if (userMatch && userMatch.length > 0 && userMatch[0].correo) {
        correo = userMatch[0].correo.trim().toLowerCase()
      }
    }
  }

  return { responsable, correo }
}

async function notificarPowerAutomate(params: {
  responsableEmail: string
  facturaId: number | string
  nroFactura: string
  proveedor: string
  valorTotal: string | number
  isNC?: boolean
  isAutoApproved?: boolean
}) {
  const url = `https://appcontabilidad.vercel.app/externo/factura/${params.facturaId}`
  const numVal = typeof params.valorTotal === 'number' ? params.valorTotal : parseFloat(String(params.valorTotal).replace(/[^0-9.-]+/g, '')) || 0
  const formattedVal = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(numVal)
  const tipoDoc = params.isNC ? 'la Nota Crédito' : 'la factura'
  const tipoLabel = params.isNC ? 'Nota Crédito' : 'Factura'
  const mensaje = params.isAutoApproved
    ? `Se ha recibido ${tipoDoc} <strong>${params.nroFactura}</strong> de <strong>${params.proveedor}</strong> por valor de <strong>${formattedVal}</strong> y se <strong>aprobó automáticamente</strong>.<br><br>👉 <a href="${url}"><strong>Haga clic aquí para ver los detalles de ${tipoDoc}</strong></a><br><br>Enlace directo: ${url}`
    : `Se ha recibido ${tipoDoc} <strong>${params.nroFactura}</strong> de <strong>${params.proveedor}</strong> por valor de <strong>${formattedVal}</strong> para su aprobación.<br><br>👉 <a href="${url}"><strong>Haga clic aquí para revisar y aprobar ${tipoDoc}</strong></a><br><br>Enlace directo: ${url}`

  const payload = {
    responsable: params.responsableEmail,
    url: url,
    mensaje: mensaje,
    link: params.isAutoApproved
      ? `<a href="${url}">Haga clic aquí para ver los detalles de ${tipoDoc}</a>`
      : `<a href="${url}">Haga clic aquí para revisar y aprobar ${tipoDoc}</a>`,
    titulo: params.isAutoApproved
      ? `${tipoLabel} aprobada automáticamente - ${params.nroFactura}`
      : `${tipoLabel} pendiente por aprobar - ${params.nroFactura}`,
    contenido: mensaje
  }

  try {
    console.log(`[sincronizar-con-facture] 📤 Enviando a Power Automate (Factura ID ${params.facturaId}, Destinatario: ${params.responsableEmail})...`)
    const res = await fetch(POWER_AUTOMATE_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const resText = await res.text()
    if (!res.ok) {
      console.error(`[sincronizar-con-facture] ❌ Error en Power Automate (${res.status}): ${resText}`)
      return { success: false, status: res.status, error: resText }
    }
    console.log(`[sincronizar-con-facture] ✅ Notificación enviada exitosamente a Power Automate para ${params.nroFactura}`)
    return { success: true }
  } catch (err: any) {
    console.error(`[sincronizar-con-facture] ❌ Excepción al invocar Power Automate:`, err)
    return { success: false, error: err.message }
  }
}

async function obtenerTokenFacture(): Promise<string> {
  const user = Deno.env.get('FACTURE_API_USER') ?? '890927404'
  const pass = Deno.env.get('FACTURE_API_PASSWORD') ?? '71t!7c56g$Dyi2?'
  const loginRes = await fetch(FACTURE_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ u: user, p: pass, ft: 'issuer|Receiver' })
  })
  if (!loginRes.ok) {
    const errText = await loginRes.text()
    throw new Error(`Error de autenticación en Facture (${loginRes.status}): ${errText}`)
  }
  const loginData = await loginRes.json()
  const token = loginData.accessToken || loginData.token || (typeof loginData === 'string' ? loginData : loginData.jwt)
  if (!token) throw new Error('No se obtuvo accessToken en la respuesta de Facture.')
  return token
}

// Lee un monto del bloque <cac:LegalMonetaryTotal> del XML UBL (DIAN).
function leerMontoUbl(xml: string, tag: string): number | null {
  const block = xml.match(/<(?:\w+:)?LegalMonetaryTotal[\s\S]*?<\/(?:\w+:)?LegalMonetaryTotal>/i)?.[0] ?? xml
  const m = block.match(new RegExp(`<(?:\\w+:)?${tag}[^>]*>\\s*([-0-9.,]+)\\s*</(?:\\w+:)?${tag}>`, 'i'))
  if (!m) return null
  const n = parseFloat(m[1].replace(/,/g, ''))
  return isNaN(n) ? null : n
}

interface DatosXmlFactura {
  fecha_emision: string | null
  subtotal: number | null
  iva: number | null
  tarifas_iva: number[]
  total_xml: number | null
  moneda: string | null
  orden_compra: string | null
}

function extraerFechaDeLdf(ldf?: string | null): string | null {
  if (!ldf) return null
  const m = String(ldf).match(/;(d{4}-d{2}-d{2});/)
  return m ? m[1] : null
}

// Extrae fecha de emisión, subtotal, IVA, tarifas IVA, moneda, total y OC directamente del XML UBL (DIAN)
async function extraerDatosDeXml(
  ublUrl: string | null | undefined,
  docData: any,
  item: any,
  ldf?: string | null
): Promise<DatosXmlFactura> {
  const fallbackFecha =
    (item?.issueDate ? String(item.issueDate).slice(0, 10) : null) ||
    (docData?.issueDate ? String(docData.issueDate).slice(0, 10) : null) ||
    extraerFechaDeLdf(ldf)

  const fallbackMoneda =
    (item?.currency || docData?.currency || null) ? String(item?.currency || docData?.currency).trim().toUpperCase() : null

  const base: DatosXmlFactura = {
    fecha_emision: fallbackFecha,
    subtotal: null,
    iva: null,
    tarifas_iva: [],
    total_xml: null,
    moneda: fallbackMoneda,
    orden_compra: null,
  }

  if (!ublUrl) return base
  try {
    const res = await fetch(ublUrl)
    if (!res.ok) return base
    const xml = await res.text()

    const issueMatch = xml.match(/<(?:\w+:)?IssueDate[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/(?:\w+:)?IssueDate>/i)
    if (issueMatch) base.fecha_emision = issueMatch[1]

    const currMatch = xml.match(/<(?:\w+:)?DocumentCurrencyCode[^>]*>\s*([A-Z]{3})\s*<\/(?:\w+:)?DocumentCurrencyCode>/i)
    if (currMatch) base.moneda = currMatch[1].toUpperCase()

    const ocBlock = xml.match(/<(?:\w+:)?OrderReference[\s\S]*?<\/(?:\w+:)?OrderReference>/i)?.[0]
    if (ocBlock) {
      const ocId = ocBlock.match(/<(?:\w+:)?ID[^>]*>\s*([^<]+?)\s*<\/(?:\w+:)?ID>/i)
      if (ocId) base.orden_compra = ocId[1].trim()
    }

    const sub = leerMontoUbl(xml, 'TaxExclusiveAmount') ?? leerMontoUbl(xml, 'LineExtensionAmount')
    if (sub != null && sub > 0) base.subtotal = sub

    const tot = leerMontoUbl(xml, 'PayableAmount') ?? leerMontoUbl(xml, 'TaxInclusiveAmount')
    if (tot != null && tot > 0) base.total_xml = tot

    // Extraer IVA (TaxScheme ID = 01 en DIAN UBL 2.1) desde bloques <cac:TaxTotal> de nivel documento
    // Eliminamos <cac:InvoiceLine> / <cac:CreditNoteLine> para leer solo los TaxTotal globales del documento
    const docLevelXml = xml
      .replace(/<(?:\w+:)?InvoiceLine[\s\S]*?<\/(?:\w+:)?InvoiceLine>/gi, '')
      .replace(/<(?:\w+:)?CreditNoteLine[\s\S]*?<\/(?:\w+:)?CreditNoteLine>/gi, '')

    const taxTotalBlocks = docLevelXml.match(/<(?:\w+:)?TaxTotal[\s\S]*?<\/(?:\w+:)?TaxTotal>/gi) || []
    let ivaSum = 0
    let foundIva = false
    const tarifasSet = new Set<number>()

    for (const block of taxTotalBlocks) {
      const subtotals = block.match(/<(?:\w+:)?TaxSubtotal[\s\S]*?<\/(?:\w+:)?TaxSubtotal>/gi) || []
      for (const st of subtotals) {
        const schemeId = st.match(/<(?:\w+:)?TaxScheme[\s\S]*?<(?:\w+:)?ID[^>]*>\s*([^<\s]+)\s*<\/(?:\w+:)?ID>/i)?.[1]
        if (schemeId === '01') {
          foundIva = true
          const amtStr = st.match(/<(?:\w+:)?TaxAmount[^>]*>\s*([-0-9.,]+)\s*<\/(?:\w+:)?TaxAmount>/i)?.[1]
          const pctStr = st.match(/<(?:\w+:)?Percent[^>]*>\s*([-0-9.,]+)\s*<\/(?:\w+:)?Percent>/i)?.[1]
          if (amtStr) {
            const v = parseFloat(amtStr.replace(/,/g, ''))
            if (!isNaN(v)) ivaSum += v
          }
          if (pctStr) {
            const p = parseFloat(pctStr.replace(/,/g, ''))
            if (!isNaN(p)) tarifasSet.add(p)
          }
        }
      }
    }

    if (foundIva) {
      base.iva = Math.round(ivaSum * 100) / 100
      base.tarifas_iva = Array.from(tarifasSet).sort((a, b) => a - b)
    } else if (base.subtotal != null && base.total_xml != null && Math.abs(base.total_xml - base.subtotal) < 1) {
      base.iva = 0
      base.tarifas_iva = [0]
    }

    return base
  } catch (e) {
    console.warn('[sincronizar-con-facture] No se pudo leer el XML UBL:', e)
    return base
  }
}

async function insertarFacturaSegura(supabase: any, record: Record<string, any>) {
  const { error } = await supabase.from('Registro_Facturas').insert(record)
  if (error && (error.code === '42703' || String(error.message || '').includes('datos_xml'))) {
    const { datos_xml: _omit, ...fallbackRecord } = record
    return await supabase.from('Registro_Facturas').insert(fallbackRecord)
  }
  return { error }
}

function extraerSubtotal(docData: any, item: any): number {
  if (docData?.subTotal != null && !isNaN(Number(docData.subTotal)) && Number(docData.subTotal) > 0) {
    return Number(docData.subTotal)
  }
  if (item?.subTotal != null && !isNaN(Number(item.subTotal)) && Number(item.subTotal) > 0) {
    return Number(item.subTotal)
  }
  if (item?.subtotal != null && !isNaN(Number(item.subtotal)) && Number(item.subtotal) > 0) {
    return Number(item.subtotal)
  }
  if (item?.SubTotal != null && !isNaN(Number(item.SubTotal)) && Number(item.SubTotal) > 0) {
    return Number(item.SubTotal)
  }
  if (item?.lineExtensionAmount != null && !isNaN(Number(item.lineExtensionAmount)) && Number(item.lineExtensionAmount) > 0) {
    return Number(item.lineExtensionAmount)
  }
  if (item?.taxExclusiveAmount != null && !isNaN(Number(item.taxExclusiveAmount)) && Number(item.taxExclusiveAmount) > 0) {
    return Number(item.taxExclusiveAmount)
  }
  if (docData?.amount != null && docData?.taxTotal != null) {
    const calc = Number(docData.amount) - Number(docData.taxTotal)
    if (!isNaN(calc) && calc > 0) return calc
  }
  if (item?.amount != null && item?.taxTotal != null) {
    const calc = Number(item.amount) - Number(item.taxTotal)
    if (!isNaN(calc) && calc > 0) return calc
  }
  const fallback = item?.payableAmount ?? item?.totalAmount ?? item?.amount ?? docData?.amount ?? 0
  return Number(fallback) || 0
}

async function emitirEventoAutoAprobacion(
  supabase: any,
  facturaId: number,
  responsableName?: string | null
) {
  try {
    console.log(`[sincronizar-con-facture] 🚀 Factura ${facturaId} auto-aprobada: disparando eventos Facture (032 + 033)...`)
    const { data, error } = await supabase.functions.invoke('facture-event', {
      body: {
        invoiceId: facturaId,
        action: 'Aprobado',
        extraDetails: {
          responsableName: responsableName || 'Aprobación Automática'
        }
      }
    })
    const ok = !error && data?.success === true
    const errMsg = ok
      ? null
      : String(error?.message || data?.error || 'Error invocando facture-event en auto-aprobación').slice(0, 500)

    await supabase
      .from('Registro_Facturas')
      .update({
        evento_facture_estado: ok ? 'ok' : 'error',
        evento_facture_accion: 'Aprobado',
        evento_facture_error: errMsg,
        evento_facture_intentos: 1,
        evento_facture_fecha: new Date().toISOString()
      })
      .eq('ID', facturaId)

    if (ok) {
      console.log(`[sincronizar-con-facture] ✅ Eventos Facture emitidos para auto-aprobada ${facturaId}`)
    } else {
      console.warn(`[sincronizar-con-facture] ⚠️ Falló evento Facture para auto-aprobada ${facturaId}: ${errMsg}`)
    }
  } catch (err: any) {
    console.error(`[sincronizar-con-facture] Error emitiendo evento auto-aprobación para ${facturaId}:`, err)
    try {
      await supabase
        .from('Registro_Facturas')
        .update({
          evento_facture_estado: 'error',
          evento_facture_accion: 'Aprobado',
          evento_facture_error: String(err?.message || 'Excepción invocando facture-event').slice(0, 500),
          evento_facture_intentos: 1,
          evento_facture_fecha: new Date().toISOString()
        })
        .eq('ID', facturaId)
    } catch (_uErr) {}
  }
}

async function dispararSapAutoAprobacion(facturaId: number) {
  const appBaseUrl = (Deno.env.get('APP_BASE_URL') || 'https://appcontabilidad.vercel.app').replace(/\/$/, '')
  try {
    console.log(`[sincronizar-con-facture] 🏦 Disparando SAP (Contabilización Automática / Preliminar) para factura auto-aprobada ID ${facturaId}...`)
    const res = await fetch(`${appBaseUrl}/api/sap/manual-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoiceId: String(facturaId), source: 'Registro_de_Facturas' })
    })
    const txt = await res.text()
    console.log(`[sincronizar-con-facture] Respuesta SAP auto-aprobación ID ${facturaId} (HTTP ${res.status}): ${txt.slice(0, 300)}`)
  } catch (err: any) {
    console.warn(`[sincronizar-con-facture] ⚠️ Error disparando SAP para auto-aprobación ID ${facturaId}:`, err?.message || err)
  }
}

async function buscarFacturaExistenteMismoProveedor(
  supabase: any,
  candidateNumbers: string[],
  cleanNit: string
): Promise<{ ID: number; Nro_Factura?: string; Nit?: string } | null> {
  const { data: rows, error } = await supabase
    .from('Registro_Facturas')
    .select('ID, Nro_Factura, Nit')
    .in('Nro_Factura', candidateNumbers)
    .limit(50)

  if (error) {
    throw new Error(`Error verificando duplicado (${candidateNumbers.join(', ')}): ${error.message}`)
  }
  if (!rows || rows.length === 0) return null

  const targetNitDigits = String(cleanNit || '').split('-')[0].replace(/\D/g, '')
  if (!targetNitDigits) return rows[0]

  const sameProvider = rows.find((r: any) => {
    const rowNitDigits = String(r.Nit || '').split('-')[0].replace(/\D/g, '')
    return rowNitDigits === targetNitDigits
  })
  return sameProvider || null
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    console.log(`[sincronizar-con-facture] 🚀 Solicitud recibida en la Edge Function...`)

    let reqBody: any = {}
    if (req.method === 'POST') {
      try {
        reqBody = await req.json()
      } catch (_e) {
        // reqBody vacío si no hay JSON
      }
    }

    const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? Deno.env.get('NEXT_PUBLIC_SUPABASE_URL') ?? 'https://zohdtksgxhbheaftgmsi.supabase.co'
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpvaGR0a3NneGhiaGVhZnRnbXNpIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTcyMjk2MTE1MSwiZXhwIjoyMDM4NTM3MTUxfQ.Y-OdRzGTe0llD1VRPYxyUIo1man7MCeABlMrZVuAqus'

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // Extraer lista de ítems según la estructura enviada por Power Automate o API
    let itemsList: any[] = []

    if (Array.isArray(reqBody.items)) {
      itemsList = reqBody.items
    } else if (reqBody.body && Array.isArray(reqBody.body.items)) {
      itemsList = reqBody.body.items
    } else if (reqBody.item) {
      itemsList = Array.isArray(reqBody.item) ? reqBody.item : [reqBody.item]
    } else if (reqBody.ldf || reqBody.number || reqBody.documentCode || reqBody.supplierIdentification) {
      itemsList = [reqBody]
    }

    // SI VIENEN ÍTEMS DIRECTOS EN EL CUERPO DE LA SOLICITUD
    if (itemsList.length > 0) {
      console.log(`[sincronizar-con-facture] 📦 Procesando ${itemsList.length} ítems recibidos...`)

      let lazyToken: string | null = null

      const summary = {
        totalReceived: itemsList.length,
        processed: 0,
        skipped: 0,
        errors: 0,
        details: [] as any[]
      }

      for (const item of itemsList) {
        const ldf = item.ldf || item.documentCode || ''
        const rawNumber = item.number || item.documentCode || ldf
        const docType = (item.documentTypeCode || ldf.split('-')[0] || '').toUpperCase()
        const isFacturaDocType = docType.includes('FACTURA') || ldf.toUpperCase().startsWith('FACTURA-')
        const isNC = !isFacturaDocType && (docType.includes('NC') || ldf.toUpperCase().startsWith('NC') || (rawNumber && /^NC(?:-|\d)/i.test(String(rawNumber).trim())))
        const docNumberToSave = (isNC && item.documentCode && !item.documentCode.includes('('))
          ? item.documentCode
          : (isNC && !String(rawNumber).toUpperCase().startsWith('NC')
              ? (rawNumber ? `NC-${rawNumber}` : (ldf.startsWith('NC') && !ldf.includes('(') ? ldf : rawNumber))
              : (rawNumber || ldf))

        try {
          const nit = item.supplierIdentification || item.issuerNit || item.nit || ''
          const cleanNit = nit.split('-')[0].trim()
          const cleanNroFactura = rawNumber.replace(/^(FAC|FE)[-_]?/i, '').trim()

          // Verificar si ya existe en Registro_Facturas para el MISMO proveedor (Nro_Factura + Nit)
          const candidateNumbers = Array.from(new Set([ldf, rawNumber, cleanNroFactura, docNumberToSave].filter(Boolean)))
          const existing = await buscarFacturaExistenteMismoProveedor(supabase, candidateNumbers, cleanNit)

          if (existing) {
            console.log(`[sincronizar-con-facture] Documento ${docNumberToSave} (NIT ${cleanNit}) ya existe en Registro_Facturas (ID ${existing.ID}). Omitiendo.`)
            summary.skipped++
            summary.details.push({ ldf, status: 'already_exists', id: existing.ID })
            continue
          }

          const provider = item.supplierName || item.issuerName || item.provider || 'Proveedor Desconocido'
          const cufe = item.cufe || item.uuid || ''
          const createdDate = item.receptionDate || item.issueDate || new Date().toISOString()

          // Obtener detalle de Facture (necesario para la URL del XML UBL y la URI del PDF)
          let docData: any = null
          let factureAttachments: FactureAttachment[] = []
          if (ldf && ldf.includes('(')) {
            try {
              if (!lazyToken) {
                lazyToken = await obtenerTokenFacture()
              }
              const docRes = await fetch(`${INBOX_BASE_URL}/PLColab.Documents/Document/Get/${encodeURIComponent(ldf)}`, {
                headers: { Authorization: `Bearer ${lazyToken}` }
              })
              if (docRes.ok) {
                docData = await docRes.json()
              }
              if (item.hasAttachments === true) {
                factureAttachments = await descargarYSubirAdjuntosFacture(supabase, lazyToken, ldf, docNumberToSave, cleanNit)
              }
            } catch (dErr) {
              console.warn(`[sincronizar-con-facture] No se pudo obtener detalle de Facture para ${ldf}:`, dErr)
            }
          }

          const datosXml = await extraerDatosDeXml(docData?.UBL, docData, item, ldf)
          const subtotalNum = datosXml.subtotal ?? extraerSubtotal(docData, item)
          const amountValue = subtotalNum

          // Buscar responsable y su correo
          const { responsable, correo: responsableEmail } = await obtenerDatosResponsable(supabase, cleanNit)

          const observaciones = responsable
            ? (isNC ? 'Nota Crédito sincronizada vía Power Automate (Responsable asignado)' : 'Sincronizada vía Power Automate (Responsable asignado)')
            : (isNC ? 'Nota Crédito sincronizada vía Power Automate' : 'Sincronizada vía Power Automate')

          // Obtener siguiente consecutivo si es necesario
          let nextConsecutivoNum: number | null = null
          try {
            const { data: lastRows } = await supabase
              .from('Registro_Facturas')
              .select('Consecutivo')
              .not('Consecutivo', 'is', null)
              .order('ID', { ascending: false })
              .limit(30)
            if (lastRows && lastRows.length > 0) {
              let maxNum = 103000
              for (const row of lastRows) {
                if (row.Consecutivo) {
                  const num = parseInt(String(row.Consecutivo).replace(/\D/g, ''), 10)
                  if (!isNaN(num) && num > maxNum) maxNum = num
                }
              }
              nextConsecutivoNum = maxNum + 1
            }
          } catch (_cErr) {}

          const generatedId = Number(BigInt(Date.now()) * BigInt(1000) + BigInt(Math.floor(Math.random() * 1000)))

          const recordToInsert = {
            ID: generatedId,
            Consecutivo: nextConsecutivoNum ? String(nextConsecutivoNum) : null,
            Nit: cleanNit || nit,
            Proveedor: provider,
            Nro_Factura: docNumberToSave,
            Valor_total: String(Math.round(amountValue * 100) / 100),
            Responsable_de_Autorizar: responsable,
            Observaciones: observaciones,
            Creado: createdDate,
            CUFE: cufe || docData?.UUID || '',
            Gestion_Contabilidad: 'Por Aprobar',
            Aprobacion_Doliente: 'Por Aprobar',
            Procesado: 'false',
            fp: docData?.URI || null,
            documentos: docData?.URI || null,
            adjuntos_url: factureAttachments.length > 0 ? factureAttachments : null,
            datos_xml: datosXml,
            updated_at: new Date().toISOString()
          }

          const { error: insertErr } = await insertarFacturaSegura(supabase, recordToInsert)

          if (insertErr) {
            console.error(`[sincronizar-con-facture] Error insertando documento ${docNumberToSave}:`, insertErr.message)
            summary.errors++
            summary.details.push({ ldf, error: insertErr.message })
            continue
          }

          // Verificar si fue auto-aprobada por el trigger de Supabase
          let isAutoApproved = false
          try {
            const { data: checkData } = await supabase
              .from('Registro_Facturas')
              .select('Aprobacion_Doliente')
              .eq('ID', generatedId)
              .single()
            if (checkData?.Aprobacion_Doliente === 'Aprobado') {
              isAutoApproved = true
              await emitirEventoAutoAprobacion(supabase, generatedId, responsable)
              if (!isNC) {
                await dispararSapAutoAprobacion(generatedId)
              }
            }
          } catch (_cErr) {}

          console.log(`[sincronizar-con-facture] ✅ ${isNC ? 'Nota Crédito' : 'Factura'} ${docNumberToSave} (${provider}) guardada con ID ${generatedId} por subtotal: ${amountValue}. Auto-aprobada: ${isAutoApproved}`)

          // Enviar notificación a Power Automate si tenemos correo del responsable
          if (responsableEmail) {
            await notificarPowerAutomate({
              responsableEmail,
              facturaId: generatedId,
              nroFactura: docNumberToSave,
              proveedor: provider,
              valorTotal: amountValue,
              isNC,
              isAutoApproved
            })
          }

          summary.processed++
          summary.details.push({ ldf, status: 'inserted', id: generatedId, provider, amount: amountValue, notifiedTo: responsableEmail })

        } catch (itemErr: any) {
          console.error(`[sincronizar-con-facture] Error procesando ${ldf}:`, itemErr)
          summary.errors++
          summary.details.push({ ldf, error: itemErr.message || 'Error desconocido' })
        }
      }

      return new Response(
        JSON.stringify({
          success: true,
          summary
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // MODO AUTÓNOMO BATCH (Consulta Facture periódicamente vía pg_cron)
    const daysBack = reqBody.days ?? 60
    const filterIsRead = reqBody.isRead !== undefined ? (reqBody.isRead === null || reqBody.isRead === 'all' ? null : String(reqBody.isRead)) : null
    const markAsRead = reqBody.markAsRead !== false
    const maxPages = reqBody.maxPages ?? 5
    const pageSize = reqBody.pageSize ?? 100

    const user = Deno.env.get('FACTURE_API_USER') ?? '890927404'
    const pass = Deno.env.get('FACTURE_API_PASSWORD') ?? '71t!7c56g$Dyi2?'

    console.log(`[sincronizar-con-facture] Modo Autónomo: Autenticando en Facture (${user})...`)
    const token = await obtenerTokenFacture()

    const now = new Date()
    const startDate = new Date()
    startDate.setDate(now.getDate() - daysBack)
    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const formatStartDate = (d: Date) => d.toISOString().split('T')[0] + 'T00:00:00.00'
    const formatEndDate = (d: Date) => d.toISOString().split('T')[0] + 'T23:59:59.00'

    const fetchedItems: any[] = []

    for (let page = 1; page <= maxPages; page++) {
      const inboxUrl = new URL(`${INBOX_BASE_URL}/PLColab.Inbox/Notification/PRINCIPAL/With/RECEIVED;ACKNOWLEDGED;RECEIVEDGOODS/WithNot/ACCEPTED;REJECTED/${CONSTANT_ID}`)
      inboxUrl.searchParams.append('receiverStartingDate', formatStartDate(startDate))
      inboxUrl.searchParams.append('receiverEndingDate', formatEndDate(tomorrow))
      if (filterIsRead !== null) {
        inboxUrl.searchParams.append('isRead', filterIsRead)
      }
      inboxUrl.searchParams.append('pageIndex', String(page))
      inboxUrl.searchParams.append('pageSize', String(pageSize))

      const inboxRes = await fetch(inboxUrl.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      })

      if (!inboxRes.ok) break

      const inboxData = await inboxRes.json()
      const items: any[] = inboxData?.items || (Array.isArray(inboxData) ? inboxData : [])
      
      if (!items.length) break
      fetchedItems.push(...items)
    }

    const summary = {
      totalFound: fetchedItems.length,
      processed: 0,
      skipped: 0,
      errors: 0,
      details: [] as any[]
    }

    let runningConsecutivo = 103077
    try {
      const { data: lastRows } = await supabase
        .from('Registro_Facturas')
        .select('Consecutivo')
        .not('Consecutivo', 'is', null)
        .order('ID', { ascending: false })
        .limit(30)
      if (lastRows && lastRows.length > 0) {
        for (const row of lastRows) {
          if (row.Consecutivo) {
            const num = parseInt(String(row.Consecutivo).replace(/\D/g, ''), 10)
            if (!isNaN(num) && num > runningConsecutivo) runningConsecutivo = num
          }
        }
      }
    } catch (_cErr) {}

    for (const item of fetchedItems) {
      const ldf = item.ldf || item.documentCode || ''
      const notificationId = item.id
      const rawNumber = item.number || item.documentCode || item.documentNumber || ldf
      const docType = (item.documentTypeCode || ldf.split('-')[0] || '').toUpperCase()
      const isFacturaDocType = docType.includes('FACTURA') || ldf.toUpperCase().startsWith('FACTURA-')
      const isNC = !isFacturaDocType && (docType.includes('NC') || ldf.toUpperCase().startsWith('NC') || (rawNumber && /^NC(?:-|\d)/i.test(String(rawNumber).trim())))
      const docNumberToSave = (isNC && item.documentCode && !item.documentCode.includes('('))
        ? item.documentCode
        : (isNC && !String(rawNumber).toUpperCase().startsWith('NC')
            ? (rawNumber ? `NC-${rawNumber}` : (ldf.startsWith('NC') && !ldf.includes('(') ? ldf : rawNumber))
            : (rawNumber || ldf))

      try {
        const nit = item.supplierIdentification || item.issuerNit || item.nit || ''
        const cleanNit = nit.split('-')[0].trim()
        const cleanNroFactura = rawNumber.replace(/^(FAC|FE)[-_]?/i, '').trim()

        const candidateNumbers = Array.from(new Set([ldf, rawNumber, cleanNroFactura, docNumberToSave].filter(Boolean)))
        const existing = await buscarFacturaExistenteMismoProveedor(supabase, candidateNumbers, cleanNit)

        if (existing) {
          summary.skipped++
          continue
        }

        const provider = item.supplierName || item.issuerName || item.provider || 'Proveedor Desconocido'
        const cufe = item.cufe || item.uuid || ''
        const createdDate = item.receptionDate || item.issueDate || new Date().toISOString()

        // Buscar responsable y su correo
        const { responsable, correo: responsableEmail } = await obtenerDatosResponsable(supabase, cleanNit)

        const observaciones = responsable
          ? (isNC ? 'Nota Crédito sincronizada automáticamente desde Facture (Responsable asignado)' : 'Sincronizada automáticamente desde Facture (Responsable asignado)')
          : (isNC ? 'Nota Crédito sincronizada automáticamente desde Facture' : 'Sincronizada automáticamente desde Facture')

        // Obtener y subir PDF (y anexos adicionales si hasAttachments === true) si existe LDF
        let pdfPublicUrl: string | null = null
        let docData: any = null
        let factureAttachments: FactureAttachment[] = []
        if (ldf) {
          try {
            const docRes = await fetch(`${INBOX_BASE_URL}/PLColab.Documents/Document/Get/${encodeURIComponent(ldf)}`, {
              headers: { Authorization: `Bearer ${token}` }
            })
            if (docRes.ok) {
              docData = await docRes.json()
              if (docData.URI) {
                const pdfRes = await fetch(docData.URI)
                if (pdfRes.ok) {
                  const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
                  if (pdfBytes.length > 100) {
                    const originalFileName = docData.fileName || `face_f${cleanNit}_${cleanNroFactura}.pdf`
                    const safeFileName = originalFileName.replace(/[^a-zA-Z0-9.-]/g, '_')
                    const uniqueFileName = `${cleanNit}_${cleanNroFactura}_${Date.now()}_0_${safeFileName}`

                    const { error: uploadErr } = await supabase.storage
                      .from('adjuntos_facturas')
                      .upload(uniqueFileName, pdfBytes, {
                        contentType: 'application/pdf',
                        upsert: true
                      })

                    if (!uploadErr) {
                      const { data: pubUrlData } = supabase.storage
                        .from('adjuntos_facturas')
                        .getPublicUrl(uniqueFileName)
                      pdfPublicUrl = pubUrlData.publicUrl
                    }
                  }
                }
              }
            }
          } catch (pdfErr) {
            console.warn(`[sincronizar-con-facture] No se pudo adjuntar PDF para ${ldf}:`, pdfErr)
          }

          if (item.hasAttachments === true) {
            factureAttachments = await descargarYSubirAdjuntosFacture(supabase, token, ldf, docNumberToSave, cleanNit)
          }
        }

        const datosXml = await extraerDatosDeXml(docData?.UBL, docData, item, ldf)
        const subtotalNum = datosXml.subtotal ?? extraerSubtotal(docData, item)
        const amountValue = subtotalNum

        // Re-verificar justo antes de insertar para evitar duplicados por ejecuciones simultáneas mientras se descargaba el PDF/XML
        const existingAfterDownload = await buscarFacturaExistenteMismoProveedor(supabase, candidateNumbers, cleanNit)
        if (existingAfterDownload) {
          summary.skipped++
          continue
        }

        runningConsecutivo++
        const generatedId = Number(BigInt(Date.now()) * BigInt(1000) + BigInt(Math.floor(Math.random() * 1000)))

        const recordToInsert = {
          ID: generatedId,
          Consecutivo: String(runningConsecutivo),
          Nit: cleanNit || nit,
          Proveedor: provider,
          Nro_Factura: docNumberToSave,
          Valor_total: String(Math.round(amountValue * 100) / 100),
          Responsable_de_Autorizar: responsable,
          Observaciones: observaciones,
          Creado: createdDate,
          CUFE: cufe || docData?.UUID || '',
          Gestion_Contabilidad: 'Por Aprobar',
          Aprobacion_Doliente: 'Por Aprobar',
          Procesado: 'false',
          fp: pdfPublicUrl || docData?.URI || null,
          documentos: pdfPublicUrl || docData?.URI || null,
          adjuntos_url: factureAttachments.length > 0 ? factureAttachments : null,
          datos_xml: datosXml,
          updated_at: new Date().toISOString()
        }

        const { error: insertErr } = await insertarFacturaSegura(supabase, recordToInsert)

        if (insertErr) {
          summary.errors++
          summary.details.push({ ldf, error: insertErr.message })
          continue
        }

        // Verificar si fue auto-aprobada por el trigger de Supabase
        let isAutoApproved = false
        try {
          const { data: checkData } = await supabase
            .from('Registro_Facturas')
            .select('Aprobacion_Doliente')
            .eq('ID', generatedId)
            .single()
          if (checkData?.Aprobacion_Doliente === 'Aprobado') {
            isAutoApproved = true
            await emitirEventoAutoAprobacion(supabase, generatedId, responsable)
            if (!isNC) {
              await dispararSapAutoAprobacion(generatedId)
            }
          }
        } catch (_cErr) {}

        console.log(`[sincronizar-con-facture] ✅ ${isNC ? 'Nota Crédito' : 'Factura'} ${docNumberToSave} (${provider}) guardada con ID ${generatedId} por subtotal: ${amountValue}. Auto-aprobada: ${isAutoApproved}`)

        // Enviar notificación a Power Automate si tenemos correo del responsable
        if (responsableEmail) {
          await notificarPowerAutomate({
            responsableEmail,
            facturaId: generatedId,
            nroFactura: docNumberToSave,
            proveedor: provider,
            valorTotal: amountValue,
            isNC,
            isAutoApproved
          })
        }

        summary.processed++
        summary.details.push({ ldf, status: 'inserted', id: generatedId, provider, amount: amountValue, notifiedTo: responsableEmail })

        if (markAsRead && notificationId) {
          try {
            const markReadUrl = `${INBOX_BASE_URL}/PLColab.Inbox/Notification/PRINCIPAL/MarkAsRead/${notificationId}/${CONSTANT_ID}/true`
            await fetch(markReadUrl, {
              method: 'PATCH',
              headers: { Authorization: `Bearer ${token}` }
            })
          } catch (_readErr) {}
        }

      } catch (itemErr: any) {
        summary.errors++
        summary.details.push({ ldf, error: itemErr.message || 'Error desconocido' })
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        summary
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (error: any) {
    console.error('[sincronizar-con-facture] Error fatal en la Edge Function:', error)
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
