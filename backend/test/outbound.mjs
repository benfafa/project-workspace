import {channel} from 'node:diagnostics_channel';

// Playwright's APIRequestContext shares the test process. Allow only this run's
// private PostgreSQL socket and the ephemeral Fastify listener under test.
export function observeConnections(problems,dir,listener){
  const clients=channel('net.client.socket');
  let count=0;
  function allowed(address,port){
    return address===dir+'/.s.PGSQL.5432'||
      (address==='127.0.0.1'&&port!==undefined&&port===listener()?.port);
  }
  function observe({socket}){
    count++;
    socket.on('connectionAttempt',(address,port)=>{
      if(!allowed(address,port))problems.push('服务端连接尝试 '+address+' '+port);
    });
    socket.once('connect',()=>{
      if(socket.remoteAddress&&!allowed(socket.remoteAddress,socket.remotePort))problems.push('服务端网络连接 '+socket.remoteAddress);
    });
  }
  clients.subscribe(observe);
  return ()=>{
    clients.unsubscribe(observe);
    if(!count)problems.push('未捕获连接，无法确认服务端网络活动');
    return count;
  };
}
