-- Tabla de reglas de retención por (NIT + Cuenta Contable) para contabilización automática en SAP.
-- Permite soportar proveedores con múltiples retenciones (ej. compras vs servicios) e incluso
-- 2 o más retenciones en la fuente simultáneas con bases parciales en una misma factura.

CREATE TABLE IF NOT EXISTS public.reglas_retencion_proveedor (
    id BIGSERIAL PRIMARY KEY,
    nit TEXT NOT NULL,
    proveedor TEXT,
    cuenta_contable TEXT NOT NULL,
    wt_codes TEXT[] NOT NULL DEFAULT '{}',
    activo BOOLEAN NOT NULL DEFAULT true,
    notas TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT reglas_retencion_proveedor_nit_cuenta_unique UNIQUE (nit, cuenta_contable)
);

CREATE INDEX IF NOT EXISTS idx_reglas_retencion_proveedor_nit
    ON public.reglas_retencion_proveedor (nit)
    WHERE activo = true;

ALTER TABLE public.reglas_retencion_proveedor ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'reglas_retencion_proveedor'
          AND policyname = 'Allow authenticated read reglas_retencion_proveedor'
    ) THEN
        CREATE POLICY "Allow authenticated read reglas_retencion_proveedor"
            ON public.reglas_retencion_proveedor
            FOR SELECT
            TO authenticated
            USING (true);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'reglas_retencion_proveedor'
          AND policyname = 'Allow authenticated write reglas_retencion_proveedor'
    ) THEN
        CREATE POLICY "Allow authenticated write reglas_retencion_proveedor"
            ON public.reglas_retencion_proveedor
            FOR ALL
            TO authenticated
            USING (true)
            WITH CHECK (true);
    END IF;
END $$;
