import { NextResponse } from 'next/server';
import { getRecentFinishes } from '@/lib/db/queries';

export async function GET() {
    return NextResponse.json({ finishes: getRecentFinishes() });
}
