import { registerConnectors } from "./connectors.js";
import { registerTenders } from "./tenders.js";
import { registerManagement } from "./management.js";
import { registerTesting } from "./testing.js";
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join } from 'node:path';
import type { Pool } from 'pg';
import { registerDevelopment } from './development.js';
import { stageWrite } from './mcp-policy.js';
import { authenticate, registerIdentity } from './identity.js';
import { registerProjects } from './projects.js';
import { registerAffairs } from './affairs.js';
import { registerQueries } from './queries.js';
import { registerNotifications } from './notifications.js';
import { registerRequirements } from './requirements.js';
import { registerWorklogs } from './worklogs.js';
import { registerDocuments } from './documents.js';
import { registerContent } from './content.js';
import { fail, HttpError } from './platform.js';

const mime:Record<string,string>={
  '.css':'text/css', '.js':'text/javascript', '.html':'text/html', '.svg':'image/svg+xml',
  '.woff2':'font/woff2', '.png':'image/png', '.ico':'image/x-icon'
};

async function serveWeb(app:FastifyInstance) {
  const web=fileURLToPath(new URL('../../web/',import.meta.url));
  // Only files in the dedicated release directory are eligible. Never resolve a user-supplied path.
  async function visit(relative:string) {
    for(const file of await readdir(join(web,relative),{withFileTypes:true})) {
      if (!/^[\w-][\w.-]*$/.test(file.name)) continue;
      const path=relative+file.name;
      if(file.isDirectory()) { await visit(path+'/'); continue; }
      const type=mime[extname(path)];
      if(!file.isFile()||!type) continue;
      const data=await readFile(join(web,path));
      for(const route of path==='index.html'?['/','/index.html']:['/'+path]) {
        app.get(route,(_,reply)=>reply.type(type).send(data));
      }
    }
  }
  await visit('');
}

export async function createApp(pool:Pool, logger=false, options?:{uploadDir?:string}) {
  const app=Fastify({ logger, logController:new LogController({disableRequestLogging:true}), bodyLimit:1024*1024, exposeHeadRoutes:false,
    requestTimeout:30000, routerOptions:{ignoreTrailingSlash:false} });
  // Pass multipart streams through untouched so auth/CSRF preHandler runs before body consumption.
  app.addContentTypeParser('multipart/form-data', (_req, payload, done) => done(null, payload));
  const origin=process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : null;
  app.decorateRequest('actor');
  app.addHook('onRequest',async(req,res)=>{
    res.header('Cache-Control','no-store');
    res.header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.header('X-Content-Type-Options','nosniff');
    res.header('Referrer-Policy','same-origin');
    if (!['GET','HEAD'].includes(req.method)) {
      const allowed=origin || req.protocol+'://'+req.host;
      if (req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin && req.headers.origin!==allowed)) fail(403,'请求来源不匹配');
    }
  });
  app.addHook('preHandler',async (req,reply)=>{
    const route=req.routeOptions.url;
    const publicAuth=(req.method==='POST' && route==='/api/v1/auth/login') ||
      (req.method==='GET' && ['/api/v1/auth/wecom/status','/api/v1/auth/wecom/start','/api/v1/auth/wecom/callback'].includes(route||''));
    if (route?.startsWith('/api/v1/') && !publicAuth) req.actor=await authenticate(pool,req);
    if(req.actor?.mcpOperation && req.actor.mcpApproval==='all'){
      return reply.send(await stageWrite(pool,req));
    }
  });
  app.setErrorHandler((error,req,reply)=>{
    const err=error as Error & {code?:string,statusCode?:number};
    let status=500, message='服务暂时不可用，请稍后重试';
    const c=err.code||'';
    if (err instanceof HttpError) {
      status=err.statusCode; message=err.message;
    } else if (err.statusCode && err.statusCode>=400 && err.statusCode<500) {
      status=err.statusCode; message=status===413 ? '提交内容过大' : '请求格式不正确';
    } else if (/^23(505|503)|^(40001|40P01|55P03)$/.test(c)) {
      status=409; message=c==='23505'?'记录已存在':'数据关联或版本已变化，请刷新后重试';
    } else if (/^(22|23502|23514)/.test(c)) {
      status=400; message='提交的数据不符合要求';
    } else if (/^(08|53|57|ECONN|EHOST|ENOTFOUND|ETIMEDOUT|ENOENT)/.test(c) || /connection|timeout/i.test(err.message)) {
      status=503; message='数据库暂时不可用，请稍后重试';
    }
    if(status>=500) req.log.error({route:req.routeOptions.url,errorCode:c,status},'请求处理失败');
    reply.code(status).send({code:status,message,data:null});
  });
  app.setNotFoundHandler((_,reply)=>reply.code(404).send({code:404,message:'未找到该资源',data:null}));
  app.get('/healthz',async()=>({ok:true}));
  app.get('/readyz',async()=>{
    try { await pool.query('SELECT 1 FROM schema_migrations LIMIT 1'); }
    catch { fail(503,'数据库未就绪'); }
    return {ok:true};
  });
  registerDevelopment(app,pool);
  await registerIdentity(app,pool);
  await registerProjects(app,pool);
  await registerAffairs(app,pool);
  await registerNotifications(app,pool);
  await registerRequirements(app,pool);
  await registerWorklogs(app,pool);
  await registerDocuments(app,pool,options?.uploadDir);
  await registerContent(app,pool);
  await registerTesting(app,pool);
  await registerManagement(app,pool);
  await registerTenders(app,pool);
  await registerConnectors(app,pool);
  await registerQueries(app,pool);
  await serveWeb(app);
  return app;
}
