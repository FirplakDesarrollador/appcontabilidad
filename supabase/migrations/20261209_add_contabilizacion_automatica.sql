-- Agrega columna de lista blanca para contabilización automática en SAP por proveedor
ALTER TABLE public.proveedores
ADD COLUMN IF NOT EXISTS contabilizacion_automatica BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_proveedores_contabilizacion_automatica
ON public.proveedores (contabilizacion_automatica)
WHERE contabilizacion_automatica = true;
