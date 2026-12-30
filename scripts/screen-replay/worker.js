// Local only: runs the real spam read (functions/_lib/lead-screen.mjs) for scripts/screen-replay/run.mjs. Never deployed.
import { readEntry } from '../../functions/_lib/lead-screen.mjs';
export default {
  async fetch(request, env) {
    try {
      const r = await readEntry(env.AI, await request.json(), { timeoutMs: 20000 });
      return Response.json({ verdict: r.verdict, confidence: r.confidence, reason: r.reason });
    } catch (e) { return Response.json({ verdict: 'ERR', confidence: 0, reason: String(e).slice(0, 150) }); }
  }
};
