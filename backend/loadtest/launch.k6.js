/**
 * Launch-readiness load test (k6): the account and workspace flows a launch
 * audience exercises, on top of loadtest/chat.k6.js (sockets and messaging).
 * ISOLATED LOCAL DATABASE ONLY — prepared by loadtest/seed.ts and then
 * loadtest/prepare-launch.ts. See loadtest/README.md.
 *
 * Every virtual user is one person on their own network address
 * (X-Forwarded-For, honoured because production trusts one proxy hop — like
 * Render's load balancer), so the per-IP sign-in and sign-up limits apply
 * exactly as they would to real visitors; they are never disabled here.
 *
 *  - 10 % Team Leads (their own workspace): restore the session, browse and
 *    search registered people (Add members → Existing users), invite one or
 *    two of them, list the workspace's invitations;
 *  - 20 % newcomers: sign up once, then return with that session or sign in
 *    again with their password;
 *  - 70 % members (seeded accounts): restore the session, now and then sign
 *    in with a password, load their workspaces and switch through them
 *    (channels, notifications, people, projects, tasks), and accept any
 *    workspace invitation a Team Lead sent them.
 *
 * Env: BASE_URL (default http://127.0.0.1:4401), SESSIONS (seed.ts output),
 * LAUNCH (prepare-launch.ts output), STAGES (JSON, ramping-vus stages),
 * THINK_MS (pause between iterations, default 15000–25000 random),
 * LOGIN_SHARE (share of member iterations that sign in with a password,
 * default 0.15) and NO_SIGNUP=1 (newcomers act as members) — for control runs
 * without password hashing.
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || (__ENV.BASE_URLS || 'http://127.0.0.1:4401').split(',')[0];
const SESSIONS = new SharedArray('sessions', () => JSON.parse(open(__ENV.SESSIONS)));
const LAUNCH = JSON.parse(open(__ENV.LAUNCH));
const LEADS = LAUNCH.leads;
const USERS = LAUNCH.users;
const PASSWORD = LAUNCH.password;
const RUN = Math.random().toString(36).slice(2, 8);

const STAGES = __ENV.STAGES
  ? JSON.parse(__ENV.STAGES)
  : [
      { duration: '45s', target: 10 },
      { duration: '45s', target: 25 },
      { duration: '45s', target: 50 },
      { duration: '1m', target: 100 },
      { duration: '1m', target: 200 },
      { duration: '1m', target: 300 },
      { duration: '2m', target: 300 },
      { duration: '30s', target: 0 },
    ];

export const options = {
  scenarios: { launch: { executor: 'ramping-vus', startVUs: 0, stages: STAGES, gracefulRampDown: '20s', gracefulStop: '30s' } },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800'],
    login_ok: ['rate>0.99'],
    signup_ok: ['rate>0.99'],
  },
  summaryTrendStats: ['min', 'med', 'avg', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const loginOk = new Rate('login_ok');
const signupOk = new Rate('signup_ok');
const loginMs = new Trend('login_ms', true);
const signupMs = new Trend('signup_ms', true);
const invitesSent = new Counter('invitations_sent');
const invitesAccepted = new Counter('invitations_accepted');
const rateLimited = new Counter('rate_limited_429');
const serverErrors = new Counter('server_errors_5xx');

// One stable client address per virtual user.
const ip = () => `10.${20 + Math.floor(__VU / 62500)}.${Math.floor(__VU / 250) % 250}.${(__VU % 250) + 1}`;

const call = (method, path, token, body, name) => {
  const params = {
    headers: { 'X-Forwarded-For': ip(), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    tags: { name },
  };
  const res = method === 'GET' ? http.get(`${BASE}${path}`, params) : http.request(method, `${BASE}${path}`, body ? JSON.stringify(body) : null, params);
  if (res.status === 429) rateLimited.add(1);
  if (res.status >= 500) serverErrors.add(1);
  return res;
};
const json = (res) => {
  try {
    return res.json();
  } catch {
    return null;
  }
};

const LOGIN_SHARE = __ENV.LOGIN_SHARE === undefined ? 0.15 : Number(__ENV.LOGIN_SHARE);
const role = () => (__VU % 10 === 0 ? 'lead' : __VU % 10 <= 2 && __ENV.NO_SIGNUP !== '1' ? 'newcomer' : 'member');
const state = { token: null, email: null, workspaces: [] };

const login = (email) => {
  const res = call('POST', '/api/auth/login', null, { email, password: PASSWORD }, 'login');
  const ok = check(res, { 'login 200': (r) => r.status === 200 && !!json(r)?.token });
  loginOk.add(ok);
  loginMs.add(res.timings.duration);
  if (ok) state.token = json(res).token;
  return ok;
};

const restore = () => check(call('GET', '/api/auth/me', state.token, null, 'auth_me'), { 'me 200': (r) => r.status === 200 });

const loadWorkspaces = () => {
  const res = call('GET', '/api/workspaces', state.token, null, 'workspaces');
  check(res, { 'workspaces 200': (r) => r.status === 200 });
  const list = json(res);
  state.workspaces = Array.isArray(list) ? list.map((w) => w.id) : [];
};

const openWorkspace = (workspaceId) => {
  check(call('GET', `/api/channels?workspaceId=${workspaceId}`, state.token, null, 'channels'), { 'channels 200': (r) => r.status === 200 });
  check(call('GET', `/api/workspaces/${workspaceId}/notifications`, state.token, null, 'notifications'), { 'notifications 200': (r) => r.status === 200 });
};

const lead = () => {
  const me = LEADS[Math.floor(__VU / 10) % LEADS.length];
  state.token = me.token;
  restore();
  loadWorkspaces();
  openWorkspace(me.workspaceId);
  const browse = call('GET', `/api/workspaces/${me.workspaceId}/member-candidates?q=`, state.token, null, 'people_browse');
  check(browse, { 'browse 200': (r) => r.status === 200 && Array.isArray(json(r)?.users) && json(r).users.length > 0 });
  check(call('GET', `/api/workspaces/${me.workspaceId}/member-candidates?q=load_`, state.token, null, 'people_search'), { 'search 200': (r) => r.status === 200 });
  const picks = [USERS[Math.floor(Math.random() * USERS.length)].id, USERS[Math.floor(Math.random() * USERS.length)].id].filter((id) => id !== me.userId);
  const invite = call('POST', `/api/workspaces/${me.workspaceId}/members`, state.token, { userIds: [...new Set(picks)] }, 'invite_members');
  const ok = check(invite, { 'invite 2xx': (r) => r.status === 200 || r.status === 201 });
  if (ok) invitesSent.add((json(invite)?.summary?.invited) || 0);
  check(call('GET', `/api/workspaces/${me.workspaceId}/member-invitations`, state.token, null, 'workspace_invitations'), { 'invitations list 200': (r) => r.status === 200 });
};

const newcomer = () => {
  if (!state.token) {
    state.email = `launch-${RUN}-${__VU}-${Date.now()}@example.test`;
    const res = call('POST', '/api/auth/signup', null, { fullName: `Launch Guest ${__VU}`, email: state.email, password: PASSWORD, confirmPassword: PASSWORD }, 'signup');
    const ok = check(res, { 'signup 2xx': (r) => (r.status === 200 || r.status === 201) && !!json(r)?.token });
    signupOk.add(ok);
    signupMs.add(res.timings.duration);
    if (!ok) return;
    state.token = json(res).token;
  } else if (Math.random() < 0.25) {
    login(state.email);
  }
  restore();
  loadWorkspaces();
  for (const id of state.workspaces.slice(0, 2)) openWorkspace(id);
};

const member = () => {
  const me = SESSIONS[__VU % SESSIONS.length];
  if (!state.token) state.token = me.token;
  if (Math.random() < LOGIN_SHARE) login(USERS.find((u) => u.id === me.userId)?.email ?? '');
  restore();
  loadWorkspaces();
  // Workspace switching: open each of them, as the switcher does.
  for (const id of state.workspaces.slice(0, 3)) openWorkspace(id);
  check(call('GET', `/api/workspaces/${me.workspaceId}/members?limit=50`, state.token, null, 'people'), { 'people 200': (r) => r.status === 200 });
  check(call('GET', `/api/workspaces/${me.workspaceId}/projects`, state.token, null, 'projects'), { 'projects 200': (r) => r.status === 200 });
  check(call('GET', `/api/workspaces/${me.workspaceId}/my-tasks?view=assigned`, state.token, null, 'my_tasks'), { 'my tasks 200': (r) => r.status === 200 });
  check(call('GET', `/api/channels/${me.channelIds[0]}/messages?limit=50`, state.token, null, 'messages_page'), { 'messages 200': (r) => r.status === 200 });
  // Invitations: the notification list, and accept what is pending.
  check(call('GET', '/api/invitations/received?all=1', state.token, null, 'invitation_notifications'), { 'notifications list 200': (r) => r.status === 200 });
  const pending = json(call('GET', '/api/invitations/received', state.token, null, 'invitations_pending'));
  if (Array.isArray(pending) && pending.length) {
    const accept = call('POST', `/api/invitations/received/${pending[0].id}/accept`, state.token, null, 'invitation_accept');
    if (check(accept, { 'accept 2xx': (r) => r.status === 200 || r.status === 201 })) invitesAccepted.add(1);
  }
};

export default function () {
  const r = role();
  if (r === 'lead') lead();
  else if (r === 'newcomer') newcomer();
  else member();
  sleep((Number(__ENV.THINK_MS) || 15000 + Math.random() * 10000) / 1000);
}
