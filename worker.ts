/**
 * Arca Production Cloudflare Worker Entrypoint
 *
 * Delegates HTTP requests to OpenNext's generated worker bundle and
 * dispatches Cloudflare Cron Triggers to POST /api/cron/cleanup.
 */

import openNextWorker from './.open-next/worker.js'
import { createWorkerHandler } from './worker-handler.ts'

export { createWorkerHandler }
export default createWorkerHandler(openNextWorker)
