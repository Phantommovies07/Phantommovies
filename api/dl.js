import { serveNodeRequest } from '../non_cloudflare_resolver/node_adapter.mjs';

export default async function handler(req, res) {
  return serveNodeRequest(req, res);
}
