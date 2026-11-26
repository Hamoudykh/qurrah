// Cloudflare Worker entry point. Logic lives in lib.js (also used by the Node tests).
import { handle } from './lib.js';

export default {
  fetch: (request, env) => handle(request, env),
};
