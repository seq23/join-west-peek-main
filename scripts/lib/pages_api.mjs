/**
 * The Cloudflare API steps the community site's setup scripts share (give-take:setup and
 * network-os:link-preview): one client with bounded retries, finding the Pages project that serves
 * joinwestpeek.com, and redeploying one environment's newest deployment (on preview, one branch's own).
 *
 *   const api = pagesApi({ name: 'give-take:setup', env, done });
 *   const project = await api.findProject('joinwestpeek.com', arg('project'));
 *   const state = await api.redeploy(project, env, branch);   // 'done(…)' | 'FAILED(…)' | 'none_yet(…)'
 *
 * Every failure is a stop with a line naming the step and what was done so far; nothing here prints a
 * value. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID; without them it is a NAMED STOP, exit 2.
 */
export function stop(code, line) { console.log(line); console.error(line); process.exit(code); }

export function pagesApi({ name, env, done }) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) stop(2, `NAMED STOP ${name}: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are needed`);
  const API = `${process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4'}/accounts/${account}`;
  const FAST = Boolean(process.env.GIVE_TAKE_SETUP_FAST);
  const WAITS = FAST ? [10, 10, 10] : [2000, 5000, 10000, 20000, 40000];
  const POLL_MS = FAST ? 10 : 10000;
  const DEPLOY_WAIT_MS = 12 * 60000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function cf(path, init = {}, { allow404 = false, soft = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      let res; let body;
      try {
        res = await fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...init.headers } });
        body = await res.json().catch(() => ({}));
      } catch (e) { res = { ok: false, status: 0 }; body = { errors: [{ code: e.code || 'network' }] }; }
      if (allow404 && res.status === 404) return null;
      if ((res.status === 429 || res.status >= 500 || res.status === 0) && attempt < WAITS.length) {
        console.error(`${name}: ${init.method || 'GET'} ${path.split('?')[0]} answered ${res.status}; retry ${attempt + 1}/${WAITS.length}`);
        await sleep(WAITS[attempt]);
        continue;
      }
      if ((!res.ok || body.success === false) && soft) return false;
      if (!res.ok || body.success === false) stop(1, `${name} env=${env} stopped at ${init.method || 'GET'} ${path.split('?')[0]}: ${res.status} ${(body.errors || []).map((e) => e.code).join(',')}; done so far: ${done.join(', ') || 'nothing'}. Every step is safe to re-run.`);
      return body.result;
    }
  }

  /** The project serving `host`, found by its domain so a renamed project is still found. */
  async function findProject(host, override) {
    if (override) return override;
    // The Pages list API pages at 10 and refuses a bigger per_page with 400 8000024 (seen 27 Nov 2026),
    // so walk the pages until one comes back short.
    let hit = null;
    for (let page = 1; page <= 20 && !hit; page++) {
      const projects = (await cf(`/pages/projects?per_page=10&page=${page}`)) || [];
      hit = projects.find((p) => (p.domains || []).some((d) => d === host || d === `www.${host}`)) || null;
      if (projects.length < 10) break;
    }
    if (!hit) stop(2, `NAMED STOP ${name}: no Pages project serves ${host}; pass --project <name>`);
    return hit.name;
  }

  /**
   * Wait for the environment's newest deployment (on preview, `branch`'s own: other branches share the
   * preview environment) to finish, then redeploy that same commit so new variables are live.
   */
  async function redeploy(project, environment, branch) {
    const newest = async () => {
      const list = (await cf(`/pages/projects/${project}/deployments?env=${environment}`)) || [];
      return branch ? list.find((d) => d.deployment_trigger?.metadata?.branch === branch) : list[0];
    };
    const settled = async (pick) => {
      const until = Date.now() + DEPLOY_WAIT_MS;
      for (;;) {
        const d = await pick();
        const st = d?.latest_stage;
        if (!d || (st?.name === 'deploy' && ['success', 'failure', 'canceled'].includes(st.status)) || ['failure', 'canceled'].includes(st?.status)) return d;
        if (Date.now() > until) return { ...d, timedOut: true };
        await sleep(POLL_MS);
      }
    };
    const last = await settled(newest);
    if (!last) return 'none_yet(the first deployment carries them)';
    if (last.timedOut) return `FAILED(deployment ${String(last.id).slice(0, 8)} still building after 12 min)`;
    const again = await cf(`/pages/projects/${project}/deployments/${last.id}/retry`, { method: 'POST' });
    const fin = await settled(async () => (await cf(`/pages/projects/${project}/deployments/${again.id}`)));
    return fin?.latest_stage?.name === 'deploy' && fin.latest_stage.status === 'success'
      ? `done(${String(again.id).slice(0, 8)})`
      : `FAILED(${String(again.id).slice(0, 8)} ${fin?.timedOut ? 'still building after 12 min' : fin?.latest_stage?.status || 'unknown'})`;
  }

  return { cf, findProject, redeploy };
}
