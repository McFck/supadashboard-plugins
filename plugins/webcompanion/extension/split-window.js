import { isHex } from './protocol.js';

const session = location.hash.slice(1);
if (isHex(session, 32)) {
  document.title = `SupaDashboard split ${session}`;
}
