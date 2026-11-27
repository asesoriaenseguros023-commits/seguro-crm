-- Descuentos en los pagos de Arriendos (hasta 3 por pago, cada uno con monto y concepto).
-- Se guarda como una lista JSON: [{"monto": 50000, "concepto": "Reparación de la llave"}, ...]
-- Correr en el SQL Editor de Supabase. Es solo agregar una columna: no toca los pagos existentes.

ALTER TABLE pagos ADD COLUMN IF NOT EXISTS descuentos jsonb NOT NULL DEFAULT '[]'::jsonb;
