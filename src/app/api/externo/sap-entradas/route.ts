import { NextRequest, NextResponse } from 'next/server';
import { getOpenGoodsReceiptsByNit } from '@/lib/sap';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
    try {
        const nit = req.nextUrl.searchParams.get('nit') || '';
        if (!nit.trim()) {
            return NextResponse.json(
                { success: false, error: 'El parámetro nit es requerido', entradas: [] },
                { status: 400 }
            );
        }

        const result = await getOpenGoodsReceiptsByNit(nit);
        return NextResponse.json({
            success: true,
            entradas: result.entradas,
            cardCodes: result.cardCodes,
        });
    } catch (error: any) {
        console.error('Error fetching open SAP goods receipts:', error);
        return NextResponse.json(
            {
                success: false,
                error: error?.message || 'No se pudieron consultar las entradas de mercancías en SAP',
                entradas: [],
            },
            { status: 500 }
        );
    }
}
