import http from 'node:http';
import { serveNodeRequest } from './node_adapter.mjs';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';

const server = http.createServer((req, res) => {
  serveNodeRequest(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`[Phantom Gateway Resolver] Listening on http://${HOST}:${PORT}`);
});
