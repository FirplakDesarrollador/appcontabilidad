import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export async function GET(req: NextRequest) {
    try {
        const search = (req.nextUrl.searchParams.get('search') || '').trim();
        const onlyActive = req.nextUrl.searchParams.get('onlyActive') === 'true';

        let query = supabaseAdmin
            .from('proveedores')
            .select('id, razon_social, numero_identificacion, contabilizacion_automatica')
            .order('contabilizacion_automatica', { ascending: false })
            .order('razon_social', { ascending: true });

        if (search) {
            query = query.or(`razon_social.ilike.%${search}%,numero_identificacion.ilike.%${search}%`);
        }
        if (onlyActive) {
            query = query.eq('contabilizacion_automatica', true);
        }

        const { data, error } = await query.limit(500);

        if (error) {
            if (error.code === '42703' || String(error.message || '').includes('contabilizacion_automatica')) {
                return NextResponse.json(
                    {
                        error: 'La columna contabilizacion_automatica aún no existe en la tabla proveedores. Ejecuta el SQL de migración en Supabase.',
                        missingColumn: true,
                        providers: [],
                    },
                    { status: 400 }
                );
            }
            throw error;
        }

        return NextResponse.json({
            providers: data || [],
            missingColumn: false,
        });
    } catch (error: any) {
        console.error('Error fetching contabilizacion_automatica providers:', error);
        return NextResponse.json(
            { error: error?.message || 'Error consultando proveedores', providers: [] },
            { status: 500 }
        );
    }
}

export async function PATCH(req: NextRequest) {
    try {
        const body = await req.json();
        const id = body?.id;
        const contabilizacion_automatica = Boolean(body?.contabilizacion_automatica);

        if (!id) {
            return NextResponse.json({ error: 'El id del proveedor es requerido' }, { status: 400 });
        }

        const { data, error } = await supabaseAdmin
            .from('proveedores')
            .update({ contabilizacion_automatica })
            .eq('id', id)
            .select('id, razon_social, numero_identificacion, contabilizacion_automatica')
            .maybeSingle();

        if (error) {
            if (error.code === '42703' || String(error.message || '').includes('contabilizacion_automatica')) {
                return NextResponse.json(
                    {
                        error: 'La columna contabilizacion_automatica aún no existe en la tabla proveedores. Ejecuta el SQL de migración en Supabase.',
                        missingColumn: true,
                    },
                    { status: 400 }
                );
            }
            throw error;
        }

        return NextResponse.json({ success: true, provider: data });
    } catch (error: any) {
        console.error('Error updating contabilizacion_automatica:', error);
        return NextResponse.json(
            { error: error?.message || 'Error actualizando el proveedor' },
            { status: 500 }
        );
    }
}
