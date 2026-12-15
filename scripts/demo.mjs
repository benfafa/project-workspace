import {demo} from '../backend/test/demo.mjs';

const ready=demo();
let stopping=false;
async function stop(){
  if(stopping)return;
  stopping=true;
  const session=await ready;
  await session.close();
  console.log('演示数据库和临时附件已清理');
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
const session=await ready;
if(!stopping)console.log('本机临时演示',session.url,'\n管理员 demo · 协作成员 partner\n临时密码',session.password,'\n按 Ctrl+C 停止并清理，演示数据不会保留。');
