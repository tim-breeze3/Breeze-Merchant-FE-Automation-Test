// app/api/run/route.ts
//
// POST /api/run
// Accepts run config, streams SSE events back to the client in real time.
// Each event is a JSON-encoded SSEEvent terminated by "\n\n".
//
// SSE format:
//   data: {"type":"log","message":"..."}\n\n

import { NextRequest } from 'next/server';
import { runTests } from '@/lib/runner';
import type { RunConfig, SSEEvent } from '@/lib/types';

export const runtime = 'nodejs';          // required — edge runtime can't run Playwright
export const maxDuration = 300;           // 5 min max on Vercel Pro

export async function POST(req: NextRequest) {
  const config: RunConfig = await req.json();

  // Basic validation
  if (!config.appUrl) {
    return new Response(JSON.stringify({ error: 'appUrl is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Set up SSE stream
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: SSEEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // Client disconnected — ignore
        }
      };

      try {
        await runTests(config, emit);
      } catch (err) {
        emit({ type: 'error', message: (err as Error).message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection':    'keep-alive',
      'X-Accel-Buffering': 'no',   // disable nginx buffering
    },
  });
}
