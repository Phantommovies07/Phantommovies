import { serveNodeRequest } from '../non_cloudflare_resolver/node_adapter.mjs';

const EDGE_HANDOFF_BASE = process.env.CF_EDGE_WORKER_URL || 'https://phantommovies.online/api/d1';

export default async function handler(req, res) {
  return serveNodeRequest(req, res, { handoffBase: EDGE_HANDOFF_BASE });
}
