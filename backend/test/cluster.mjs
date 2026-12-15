import { mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { Pool } from 'pg';
const run=promisify(execFile);

// Each suite owns a short, private Unix socket path. It never connects to the user's Postgres.
export async function cluster() {
  const dir=await mkdtemp('/tmp/workspace-pg-');
  const data=join(dir,'data');
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')&&!key.startsWith('TEAMPM_')&&!['DATABASE_URL','APP_ORIGIN','ADMIN_PASSWORD'].includes(key)));
  Object.assign(env,{PGHOST:dir,PGPORT:'5432',PGUSER:'workspace_test',PGDATABASE:'postgres',
    NODE_ENV:'test',COOKIE_SECURE:'0',LC_ALL:'C',HOST:'127.0.0.1'});
  const pg=(...args)=>run('pg_ctl',['-D',data,'-w',...args],{env,timeout:30000});
  let up=false,closed=false,pool;
  const start=async()=>{
    await pg('-l',join(dir,'postgres.log'),'-o',`-k ${dir} -h '' -p 5432 -c timezone=Asia/Shanghai`,'start');
    up=true;
  };
  const stop=async()=>{if(up){await pg('-m','fast','stop');up=false;}};
  const close=async()=>{
    if(closed)return;
    if(pool)await pool.end();
    await stop();
    await rm(dir,{recursive:true,force:true});
    closed=true;
  };
  try {
    await run('initdb',['-D',data,'--no-sync','--encoding=UTF8','--locale=C','--auth-local=trust','--auth-host=reject','--username',env.PGUSER],{env,timeout:30000});
    await start();
    pool=new Pool({host:dir,port:5432,user:env.PGUSER,database:'postgres',options:'-c timezone=Asia/Shanghai -c lock_timeout=5000',connectionTimeoutMillis:2000});
    pool.on('error',()=>{}); // Shutdown is intentionally exercised by recovery tests.
    return {dir,pool,env,close,stop,start};
  } catch(e){await close();throw e;}
}
