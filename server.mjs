import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.wasm':'application/wasm','.task':'application/octet-stream','.svg':'image/svg+xml','.jpg':'image/jpeg','.png':'image/png','.webm':'video/webm','.mp4':'video/mp4'};
export function createApp({qa=false}={}) {
  return http.createServer(async (req,res) => {
    try {
      if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405); return res.end('Method not allowed'); }
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const base = qa && pathname.startsWith('/__qa/') ? path.join(root,'..','test') : root;
      const relative = base === root ? (pathname === '/' ? '/index.html' : pathname) : pathname.slice('/__qa'.length);
      const file = path.resolve(base, '.' + relative);
      if (!file.startsWith(base + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
      const data = await fs.readFile(file);
      const headers={'Content-Type':types[path.extname(file)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':'no-cache','Accept-Ranges':'bytes'};
      const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      if(range){
        const start=Number(range[1]),end=range[2]?Math.min(Number(range[2]),data.length-1):data.length-1;
        if(start>end || start>=data.length){res.writeHead(416,{'Content-Range':`bytes */${data.length}`});return res.end();}
        res.writeHead(206,{...headers,'Content-Length':end-start+1,'Content-Range':`bytes ${start}-${end}/${data.length}`});
        return res.end(req.method==='HEAD'?undefined:data.subarray(start,end+1));
      }
      res.writeHead(200,{...headers,'Content-Length':data.length});
      res.end(req.method==='HEAD'?undefined:data);
    } catch { res.writeHead(404); res.end('Not found'); }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  createApp({qa:process.argv.includes('--qa')}).listen(port, '127.0.0.1', () => console.log(`Flowmotion: http://127.0.0.1:${port}`));
}
