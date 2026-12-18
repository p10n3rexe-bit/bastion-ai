import { readWebConfig } from './config.ts';
import { createWebServer } from './server.ts';

const settings = readWebConfig();
if (settings.oauthRequested) console.warn('BASTION WEB: public OAuth remains disabled until an approved adapter is installed');
const server = createWebServer(settings);
server.on('error', () => { console.error('BASTION WEB: could not bind configured port'); process.exitCode = 1; });
server.listen(settings.port,'0.0.0.0',() => {
  const bound = server.address();
  console.log('BASTION WEB listening on 0.0.0.0:' + (typeof bound === 'object' && bound ? bound.port : settings.port));
});
function stop() {
  server.close(() => { process.exitCode = 0; });
  server.closeAllConnections();
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
