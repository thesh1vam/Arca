import { NextResponse } from 'next/server'

export interface HealthResponse {
  status: 'ok'
  service: 'arca'
}

export async function GET() {
  const body: HealthResponse = {
    status: 'ok',
    service: 'arca',
  }

  return NextResponse.json(body, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
    },
  })
}
