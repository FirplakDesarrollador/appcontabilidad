-- Agrega columna para contar facturas contabilizadas automáticamente cada día en el Dashboard
ALTER TABLE public."Historial_Metricas_Diarias"
ADD COLUMN IF NOT EXISTS procesadas_automatica INTEGER NOT NULL DEFAULT 0;
