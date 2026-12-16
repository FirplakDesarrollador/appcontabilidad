-- Agrega soporte de moneda (USD, EUR, COP) y cache OCR para contabilización automática de Radicados de Importación
ALTER TABLE public."Radicados_de_importacion"
ADD COLUMN IF NOT EXISTS moneda text DEFAULT 'USD',
ADD COLUMN IF NOT EXISTS datos_ocr jsonb;
