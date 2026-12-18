import { createBrowserGateway, readGatewayOptions } from './browser-gateway.mjs';

const settings = readGatewayOptions(process.env);
const gateway = createBrowserGateway(settings);
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  void gateway.close().catch(() => { process.exitCode = 1; });
}
for (const server of [gateway.http,gateway.control]) {
  server.on('error',() => {
    console.error('Bastion Browser gateway could not bind');
    stop(1);
  });
}
gateway.http.listen(Number(process.env.PORT ?? 3000),'0.0.0.0');
gateway.control.listen(39091,'127.0.0.1');
process.once('SIGINT',()=>stop(0));
process.once('SIGTERM',()=>stop(0));
