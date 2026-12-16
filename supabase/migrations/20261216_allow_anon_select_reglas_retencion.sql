-- Permite lectura (SELECT) de reglas_retencion_proveedor desde el rol anon
-- para que las aprobaciones externas en Vercel puedan leer las reglas cuando
-- supabaseAdmin usa NEXT_PUBLIC_SUPABASE_ANON_KEY.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'reglas_retencion_proveedor'
          AND policyname = 'Allow anon read reglas_retencion_proveedor'
    ) THEN
        CREATE POLICY "Allow anon read reglas_retencion_proveedor"
            ON public.reglas_retencion_proveedor
            FOR SELECT
            TO anon
            USING (true);
    END IF;
END $$;
