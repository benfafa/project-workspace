import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,existsSync,lstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';

const [action,...args]=process.argv.slice(2);
const env={...process.env};
function run(bin,params){
  const result=spawnSync(bin,params,{env,stdio:'inherit'});
  if(result.error) throw result.error;
  if(result.status!==0)process.exit(result.status||1);
}
if(env.DATABASE_URL){
  if(action==='stop')throw new Error('外部数据库请单独管理');
}else{
  for(const key in env)if(key.startsWith('PG'))delete env[key];
  const home=resolve(env.WORKSPACE_HOME||join(homedir(),'.local/share/project-workspace'));
  if(!/^[/a-zA-Z0-9_.-]+$/.test(home)||home.length>85)throw new Error('请用 WORKSPACE_HOME 指定简短的英文路径，无空格');
  mkdirSync(home,{recursive:true,mode:0o700});
  const info=lstatSync(home);
  if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077))throw new Error('数据库目录须为当前用户私有目录，权限 0700');
  const data=join(home,'pgdata');
  Object.assign(env,{PGHOST:home,PGPORT:'5432',PGDATABASE:'postgres',PGUSER:'workspace_owner'});
  if(!existsSync(join(data,'PG_VERSION'))){
    if(action!=='migrate')throw new Error('请先运行 npm run setup');
    run('initdb',['-D',data,'--locale=C','--encoding=UTF8','--auth-local=trust','--auth-host=reject','--username',env.PGUSER]);
  }
  const pg=['-D',data,'-w'];
  const running=spawnSync('pg_ctl',[...pg,'status'],{stdio:'ignore',env}).status===0;
  if(action==='stop'){
    if(running)run('pg_ctl',[...pg,'-m','fast','stop']);
    process.exit(0);
  }
  if(!running)run('pg_ctl',[...pg,'-l',join(home,'postgres.log'),'-o',"-k "+home+" -h '' -p 5432 -c timezone=Asia/Shanghai",'start']);
}
const child=spawn(process.execPath,action==='start'?['backend/dist/main.js']:['backend/dist/cli.js',action,...args],{env,stdio:'inherit'});
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>child.kill(sig));
child.on('exit',code=>{process.exitCode=code??1;});
