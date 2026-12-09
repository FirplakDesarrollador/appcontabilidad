-- Guarda metadatos estructurados extraídos del XML UBL de Facture (fecha de emisión, IVA, tarifas, moneda, total, OC)
ALTER TABLE public."Registro_Facturas"
ADD COLUMN IF NOT EXISTS datos_xml JSONB;
