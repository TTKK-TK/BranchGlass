import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const mime = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
};
const server = createServer(async (request, response) => {
  try {
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { Allow: 'GET, HEAD' });
      return response.end();
    }
    const requestPath =
      decodeURIComponent(new URL(request.url, 'http://localhost').pathname).slice(1) || 'index.html';
    if (requestPath.split(/[\\/]/).some((part) => part.startsWith('.'))) throw Error();
    const asset = await realpath(resolve(root, requestPath));
    const rel = relative(root, asset);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !mime[extname(asset)])
      throw Error();
    const data = await readFile(asset);
    response.writeHead(200, {
      'Content-Type': mime[extname(asset)],
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch {
    response.writeHead(404);
    response.end('Not found');
  }
});
server.listen(Number(process.env.PORT || 4174), '127.0.0.1', () =>
  console.log('BranchGlass: http://127.0.0.1:' + server.address().port)
);
