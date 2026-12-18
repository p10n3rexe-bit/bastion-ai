import { readWebConfig } from './config.ts';
import { createWebServer } from './server.ts';

const settings = readWebConfig();
if (settings.oauthRequested) console.warn('BASTION WEB: public OAuth remains disabled until an approved adapter is installed');
const server = createWebServer(settings);
server.on('error', () => { console.error('BASTION WEB: could not bind configured port'); process.exitCode = 1; });
const bind = process.env.BASTION_WEB_INTERNAL === 'true' ? '127.0.0.1' : '0.0.0.0';
server.listen(settings.port,bind,() => {
  const bound = server.address();
  console.log('BASTION WEB listening on ' + bind + ':' + (typeof bound === 'object' && bound ? bound.port : settings.port));
});
function stop() {
  server.close(() => { process.exitCode = 0; });
  server.closeAllConnections();
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
