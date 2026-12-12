// Ollo — local, read-only live feed of a Claude Code session and every agent under it,
// drawn as the agent orb: the session at the core, its helpers in orbit, connectors on the rim.
//
// Reads (never writes):
//   - the desktop app's session metadata: ~/Library/Application Support/Claude/claude-code-sessions
//   - each session's transcript tail:       ~/.claude/projects/<project>/<cliSessionId>.jsonl
//   - each session's subagent transcripts:  ~/.claude/projects/<project>/<cliSessionId>/subagents/agent-*.jsonl (+ .meta.json)
//
// Config (env): ORB_ROOT_ID (session at the core; default: newest live "Michael · …" session, else the
//   newest active session), ORB_HIDE (comma-separated session ids never shown), PORT (default 4848),
//   ORB_LAN=0 (this Mac only; by default it also listens on the Wi-Fi).
// Run: node server.js  → http://localhost:4848
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = +process.env.PORT || 4848;
const LAN = process.env.ORB_LAN !== '0';
const HOME = os.homedir();
const META_ROOT = process.env.ORB_META_ROOT || path.join(HOME, 'Library/Application Support/Claude/claude-code-sessions');
const PROJECTS = process.env.ORB_PROJECTS || path.join(HOME, '.claude/projects');
const HIDDEN = new Set((process.env.ORB_HIDE || '').split(',').map(s => s.trim()).filter(Boolean));
const TAIL_BYTES = 1536 * 1024;
const CALL_WINDOW = 10 * 60_000;     // calls sent to the page
const EVENT_WINDOW = 45 * 60_000;    // log lines sent to the page
const SUB_WINDOW = 2 * 3600_000;     // unfinished subagents older than this are treated as gone
const DONE_GRACE = 90_000;           // finished subagents stay this long so the page can retire them
const ROOT_LIST_WINDOW = 7 * 24 * 3600_000;

// ---------- small helpers ----------
const safeDir = d => { try { return fs.readdirSync(d); } catch { return []; } };
const statOf = f => { try { return fs.statSync(f); } catch { return null; } };
const clip = (s, n = 80) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const base = p => p ? path.basename(String(p)) : '';
const tsOf = o => Date.parse(o && o.timestamp) || 0;

// ---------- session metadata (cached by mtime) ----------
const metaCache = new Map();
function allMetas() {
  const out = [];
  for (const a of safeDir(META_ROOT)) for (const b of safeDir(path.join(META_ROOT, a))) {
    const dir = path.join(META_ROOT, a, b);
    for (const f of safeDir(dir)) {
      if (!/^local_.*\.json$/.test(f)) continue;
      const fp = path.join(dir, f), st = statOf(fp);
      if (!st) continue;
      const c = metaCache.get(fp);
      if (c && c.mtime === st.mtimeMs) { out.push(c.meta); continue; }
      try { const meta = JSON.parse(fs.readFileSync(fp, 'utf8')); metaCache.set(fp, { mtime: st.mtimeMs, meta }); out.push(meta); } catch {}
    }
  }
  return out;
}

const transcriptCache = new Map();
function findTranscript(cliId) {
  if (!cliId) return null;
  const hit = transcriptCache.get(cliId);
  if (hit && fs.existsSync(hit)) return hit;
  for (const p of safeDir(PROJECTS)) {
    const f = path.join(PROJECTS, p, cliId + '.jsonl');
    if (fs.existsSync(f)) { transcriptCache.set(cliId, f); return f; }
  }
  return null;
}

// ---------- MCP server names and read-only hints ----------
const mcpInfo = new Map(); // uuid -> { name, ro: Map(tool -> readOnlyHint) }
function learnMcp(meta) {
  for (const s of meta.remoteMcpServersConfig || []) {
    if (!s || !s.uuid) continue;
    let e = mcpInfo.get(s.uuid);
    if (!e) { e = { name: s.name || s.uuid, ro: new Map() }; mcpInfo.set(s.uuid, e); }
    for (const t of s.tools || []) if (t && t.name) e.ro.set(t.name, !!(t.annotations && t.annotations.readOnlyHint));
  }
}

// ---------- tool → connector port + reach ----------
const NOISE = /^(update_plan|wrap_up|ToolSearch|mark_chapter|show_pane|close_pane|get_layout|TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet|TaskStop|SendUserFile|Skill|EnterPlanMode|read_widget_context|read_me|set_session_title|dismiss_task|hand_off_to_session|propose_branch)$/;
const READONLY_BASH = /^\s*(ls|cat|head|tail|grep|rg|find|wc|jq|which|echo|pwd|stat|file|du|df|ps|env|printenv|date|sed\s+-n|awk|sort|uniq|diff|tree|python3?\s+-c|node\s+-e|sqlite3)\b/;
const SHIP_BASH = /\b(git\s+push|gh\s+pr\s+(create|merge|comment|review|edit|close)|gh\s+issue\s+(create|comment|edit|close)|gh\s+release|deploy|kubectl\s+apply|helm\s+(install|upgrade)|npm\s+publish)\b/;
const READ_VERB = /^(get|list|search|read|query|describe|show|find|fetch|lookup|whoami|retrieve|check|preview|inspect|view|count|resolve|batch_get|export|download|capabilities_(discover|describe)|db_(get|list|query|whoami|usage|profiles))|_(get|list|search|read|query)_|(^|_)status$/i;
const SPEAK = /(send|post|reply|forward|schedule_message|draft|notify|invite|create_event|respond_to_event|share)/i;

// Which family icon a real server's name (or raw key) belongs to, if any.
function famOf(text) {
  const t = text.toLowerCase();
  if (/claude docs|claude-artifacts|artifact/.test(t)) return 'artifacts';
  if (/jira/.test(t)) return 'jira';
  if (/slack/.test(t)) return 'slack';
  if (/gmail|\bmail\b/.test(t)) return 'gmail';
  if (/github/.test(t)) return 'github';
  if (/testrail|zephyr|xray|qase/.test(t)) return 'testing';
  if (/figma/.test(t)) return 'figma';
  if (/splunk/.test(t)) return 'splunk';
  if (/datadog/.test(t)) return 'datadog';
  if (/snowflake/.test(t)) return 'snowflake';
  if (/servicenow/.test(t)) return 'servicenow';
  if (/google|calendar|drive|sheets|slides|workspace/.test(t)) return 'google';
  if (/browser|chrome/.test(t)) return 'browser';
  if (/computer|control_your_mac|simulator|blender/.test(t)) return 'computer';
  if (/web|context7|fetch/.test(t)) return 'web';
  return null;
}

// ---------- the connector rim: one slot per family or unmatched server ----------
// Built-ins always have a slot; known families keep their icon; any other server gets its own slot.
const BUILTIN = ['files', 'web', 'browser', 'computer', 'github', 'other'];
const BUILTIN_COUNTS = { files: [4, 4], web: [2, 0], browser: [8, 12], computer: [12, 18], github: [3, 1], other: [6, 6] };
const FAMILY_ORDER = ['jira', 'slack', 'gmail', 'google', 'github', 'testing', 'figma', 'artifacts', 'browser', 'web', 'files', 'computer', 'splunk', 'datadog', 'snowflake', 'servicenow', 'other'];
const FAMILY_NAMES = { jira: 'Jira', slack: 'Slack', gmail: 'Gmail', google: 'Google Workspace', github: 'GitHub', testing: 'Test management', figma: 'Figma', artifacts: 'Artifacts and docs', browser: 'Browser', web: 'Web search and fetch', files: 'Files and shell', computer: 'Your computer', splunk: 'Splunk', datadog: 'Datadog', snowflake: 'Snowflake', servicenow: 'ServiceNow', other: 'Other tools' };
const slugOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
const serverName = key => { const info = mcpInfo.get(key); return info ? info.name : key.replace(/^plugin_[^_]+_/, '').replace(/[-_]/g, ' '); };
// A whole server maps to one slot: a known family by its name (or raw key), else its own slot.
const serverFam = (name, key) => famOf(name) || (key ? famOf(key) : null) || 'mcp:' + slugOf(name);
const portTag = fam => String(fam || '').replace(/^mcp:/, '');
const portName = (fam, sname) => FAMILY_NAMES[fam] || sname || portTag(fam);

// ---------- MCP servers from Claude Code's own config: names only ----------
// Each file is parsed, only the server names (object keys) are taken, and the parsed object is dropped
// at once. Env values, headers, args, commands, tokens and URLs are never kept, logged or sent.
const CLAUDE_JSON = path.join(HOME, '.claude.json');
const CLAUDE_DIR = path.join(HOME, '.claude');
const NAME_OK = /^[\w .@:-]{1,80}$/;
const keysOf = o => o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).filter(k => NAME_OK.test(k)) : [];
const cfgCache = new Map(); // file -> { mtime, val } where val holds names (and plugin install folders) only
function namesFrom(file, pick, fallback) {
  const st = statOf(file);
  if (!st || !st.isFile()) return fallback;
  const c = cfgCache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.val;
  let val = fallback;
  try { val = pick(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  cfgCache.set(file, { mtime: st.mtimeMs, val });
  return val;
}
const serversIn = j => j && j.mcpServers ? keysOf(j.mcpServers) : keysOf(j);
// The local and plugin MCP servers a session in `cwd` can reach: [{ name, plugin? }].
function configServers(cwd) {
  const out = [];
  const user = namesFrom(CLAUDE_JSON, j => ({
    top: keysOf(j && j.mcpServers),
    projects: Object.fromEntries(Object.entries((j && j.projects) || {}).map(([p, v]) => [p, keysOf(v && v.mcpServers)]).filter(([, v]) => v.length)),
  }), { top: [], projects: {} });
  for (const name of user.top) out.push({ name });
  if (cwd) for (const name of user.projects[cwd] || []) out.push({ name });
  if (cwd) for (const name of namesFrom(path.join(cwd, '.mcp.json'), j => keysOf(j && j.mcpServers), [])) out.push({ name });
  // Enabled plugins: user settings, then the project's settings on top.
  const enabled = new Map();
  for (const f of [path.join(CLAUDE_DIR, 'settings.json'), cwd ? path.join(cwd, '.claude', 'settings.json') : null]) if (f)
    for (const [id, on] of namesFrom(f, j => Object.entries((j && j.enabledPlugins) || {}).filter(([k]) => NAME_OK.test(k)).map(([k, v]) => [k, v === true]), [])) enabled.set(id, on);
  const installs = namesFrom(path.join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'), j => Object.fromEntries(Object.entries((j && j.plugins) || {})
    .map(([k, v]) => [k, (Array.isArray(v) ? v : [v]).map(e => e && typeof e.installPath === 'string' ? e.installPath : null).filter(Boolean)])), {});
  for (const [id, on] of enabled) if (on) for (const dir of installs[id] || []) {
    const plugin = id.split('@')[0], names = new Set(namesFrom(path.join(dir, '.mcp.json'), serversIn, []));
    const decl = namesFrom(path.join(dir, '.claude-plugin', 'plugin.json'), j => j && typeof j.mcpServers === 'string' ? { file: j.mcpServers } : { names: keysOf(j && j.mcpServers) }, { names: [] });
    for (const n of decl.names || []) names.add(n);
    if (decl.file) { const f = path.resolve(dir, decl.file); if (f.startsWith(dir + path.sep)) for (const n of namesFrom(f, serversIn, [])) names.add(n); }
    for (const name of names) out.push({ name, plugin });
  }
  return out;
}

// Returns null for noise, { spawn } for agent launches, { ask } for owner questions, else a call shape.
function classify(name, input) {
  input = input || {};
  const n = String(name || '');
  if (n === 'Agent' || n === 'Task') return { spawn: true };
  if (n === 'AskUserQuestion') return { ask: clip((input.questions && input.questions[0] && input.questions[0].question) || 'a question', 90) };
  if (n === 'ExitPlanMode') return { ask: 'approve the plan' };
  if (n === 'SendMessage' || /send_message$/.test(n) && /ccd_session/.test(n)) return { message: true, to: String(input.to || input.session_id || ''), text: clip(input.message || '', 60) };
  if (n === 'ScheduleWakeup') return { wake: +input.delaySeconds || 0, reason: clip(input.reason || 'wake up', 60) };
  if (/start_session$/.test(n)) return { hire: clip(input.title || 'a new session', 60) };
  let short = n, server = '', label = '';
  const m = /^mcp__(.+?)__(.+)$/.exec(n);
  if (m) { server = m[1]; short = m[2]; }
  if (NOISE.test(short) || /^ccd_|^ccd-/.test(server)) return null;
  if (!m) {
    if (/^(Read|Glob|Grep|LSP)$/.test(n)) return { fam: 'files', fx: 'look', tool: n, label: `${n.toLowerCase()} ${base(input.file_path || input.path || input.pattern || '')}` };
    if (/^(Write|Edit|NotebookEdit)$/.test(n)) return { fam: 'files', fx: 'make', tool: n, label: `${n.toLowerCase()} ${base(input.file_path || input.notebook_path)}` };
    if (/^(WebSearch|WebFetch)$/.test(n)) return { fam: 'web', fx: 'look', tool: n, label: clip(input.query || input.url || n, 50) };
    if (n === 'Bash') {
      const c = String(input.command || '');
      const fam = /^\s*(gh|git)\s/.test(c) || /\bgh\s/.test(c) ? 'github' : /^\s*(curl|wget)\b/.test(c) ? 'web' : 'files';
      const fx = SHIP_BASH.test(c) ? 'shared' : READONLY_BASH.test(c) || /^\s*git\s+(status|log|diff|show|branch|fetch)\b/.test(c) || /^\s*gh\s+(pr|issue|run)\s+(view|list|checks|status)\b/.test(c) ? 'look' : 'make';
      return { fam, fx, tool: 'Bash', label: clip(input.description || '$ ' + c, 60) };
    }
    if (/^(Monitor|CronCreate|CronDelete|CronList|RemoteTrigger|PushNotification|Workflow)$/.test(n)) return { fam: 'files', fx: 'make', tool: n, label: n };
    return { fam: 'other', fx: 'make', tool: n, label: n };
  }
  const info = mcpInfo.get(server);
  const sname = serverName(server);
  const fam = serverFam(sname, server);
  let fx;
  const hint = info && info.ro.has(short) ? info.ro.get(short) : null;
  if ((fam === 'slack' || fam === 'gmail') && SPEAK.test(short) && !/draft/.test(short)) fx = 'speak';
  else if (fam === 'google' && /create_event|respond_to_event|share/.test(short)) fx = 'speak';
  else if (hint === true || READ_VERB.test(short) || /^(navigate|read_page|get_page_text|find|screenshot|tabs_context|read_console|read_network)/.test(short)) fx = 'look';
  else if (fam === 'browser' || fam === 'computer') fx = 'make';
  else fx = 'shared';
  label = clip(`${sname.toLowerCase()} ${short.replace(/_/g, ' ')}`, 60);
  return { fam, fx, tool: short, label, pname: portName(fam, sname), server: sname };
}

// ---------- transcript parsing (tail, cached by size) ----------
const parseCache = new Map();
function parseTranscript(file) {
  const st = statOf(file);
  if (!st) return null;
  const c = parseCache.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.val;
  const len = Math.min(st.size, TAIL_BYTES);
  let text = '';
  try {
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return null; }
  const lines = text.split('\n');
  if (st.size > len) lines.shift();
  const uses = new Map();   // tool_use_id -> { id, name, input, ts }
  const results = new Map(); // tool_use_id -> { ts, isError, decision }
  const order = [];
  const triggers = [];
  let lastTyped = 0, lastAssistant = 0, lastRowTs = 0, lastRowKind = '', first = 0;
  let planItems = [];
  for (const l of lines) {
    if (!l) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    const ts = tsOf(o);
    if (ts) { if (!first) first = ts; lastRowTs = Math.max(lastRowTs, ts); }
    if (o.type === 'assistant' && Array.isArray(o.message && o.message.content)) {
      lastAssistant = ts; lastRowKind = 'assistant';
      for (const b of o.message.content) {
        if (b.type !== 'tool_use') continue;
        uses.set(b.id, { id: b.id, name: b.name, input: b.input || {}, ts });
        order.push(b.id);
        const short = String(b.name).replace(/^mcp__.+?__/, '');
        if (short === 'update_plan') planItems = applyPlan(planItems, b.input || {});
        if (short === 'wrap_up') planItems = planItems.map(() => 'completed');
      }
    } else if (o.type === 'user' && o.message) {
      const content = o.message.content;
      if (typeof content === 'string') {
        if (/^\s*<(task-notification|ci-monitor-event|side-sessions-event|scheduled-task|teammate-message)/.test(content)) triggers.push({ ts, kind: content.match(/^\s*<([\w-]+)/)[1] });
        else if (!/^\s*<(local-command|command-|system-reminder)/.test(content)) { lastTyped = ts; lastRowKind = 'prompt'; }
      } else if (Array.isArray(content)) {
        let typed = false;
        for (const b of content) {
          if (b.type === 'tool_result') results.set(b.tool_use_id, { ts, isError: !!b.is_error, decision: o.permissionDecision || null });
          else if (b.type === 'text' && !/^\s*<|^\[Request interrupted/.test(b.text || '')) typed = true;
        }
        if (typed) { lastTyped = ts; lastRowKind = 'prompt'; }
      }
    }
  }
  const val = { uses, results, order, triggers, lastTyped, lastAssistant, lastRowTs, lastRowKind, planItems, first, mtime: st.mtimeMs, birth: st.birthtimeMs || first };
  parseCache.set(file, { size: st.size, mtime: st.mtimeMs, val });
  return val;
}

function applyPlan(items, input) {
  items = items.slice();
  if (Array.isArray(input.items)) items = input.items.map(i => i && i.status || 'pending');
  if (input.advance) {
    const i = items.indexOf('in_progress');
    if (i >= 0) items[i] = 'completed';
    const j = items.indexOf('pending');
    if (j >= 0) items[j] = 'in_progress';
  }
  for (const d of input.done || []) if (items[d - 1]) items[d - 1] = 'completed';
  if (input.start && items[input.start - 1]) items[input.start - 1] = 'in_progress';
  return items;
}

// What a loop is waiting on the owner for, if anything: an open AskUserQuestion / ExitPlanMode,
// or a wrap_up that asked something nobody has answered since.
function pendingAsk(t) {
  if (!t) return null;
  let ask = null, askTs = 0;
  for (const id of t.order) {
    const u = t.uses.get(id), c = classify(u.name, u.input);
    if (c && c.ask && !t.results.has(id)) { ask = c.ask; askTs = u.ts; }
    const short = String(u.name).replace(/^mcp__.+?__/, '');
    if (short === 'wrap_up' && u.input && u.input.ask && u.ts > askTs) { ask = clip(u.input.ask, 90); askTs = u.ts; }
  }
  if (!ask) return null;
  if (t.lastTyped > askTs) return null;
  return { ask, ts: askTs };
}

// ---------- building one root's tree ----------
function personName(m) {
  const t = String(m.title || '').split('·')[0].trim();
  return t || m.sessionId.slice(6, 14);
}

let lastMode = new Map();
function state(rootId) {
  const now = Date.now();
  const metas = allMetas();
  metas.forEach(learnMcp);
  const byId = new Map(metas.map(m => [m.sessionId, m]));

  // Roots the page can pick: live, top-level sessions active this week.
  const roots = metas
    .filter(m => !m.isArchived && !HIDDEN.has(m.sessionId) && !m.spawnedFrom && now - (m.lastActivityAt || 0) < ROOT_LIST_WINDOW)
    .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0))
    .slice(0, 30)
    .map(m => ({ id: m.sessionId, title: m.title || personName(m), lastActivity: m.lastActivityAt || 0,
      kids: metas.filter(k => !k.isArchived && (k.spawnedFrom && k.spawnedFrom.sessionId === m.sessionId || k.startChain && k.startChain.firstSessionId === m.sessionId)).length }));

  if (!rootId || !byId.has(rootId)) {
    rootId = process.env.ORB_ROOT_ID && byId.has(process.env.ORB_ROOT_ID) ? process.env.ORB_ROOT_ID : null;
    if (!rootId) {
      const mich = roots.filter(r => /^Michael\s*·/.test(r.title) && now - r.lastActivity < 6 * 3600_000)[0];
      rootId = mich ? mich.id : roots[0] && roots[0].id;
    }
  }
  if (!rootId) return { now, root: null, roots, agents: [], calls: [], events: [], beads: [], trail: [], parentLast: 0, core: { state: 'idle', planN: 0, planDone: 0 } };
  const root = byId.get(rootId);

  // The breadcrumb: from the top-level session down to the core, by walking spawnedFrom up.
  const trail = [];
  for (let x = root, guard = 0; x && guard < 32; guard++) {
    trail.unshift({ id: x.sessionId, title: x.title || personName(x) });
    const up = x.spawnedFrom && x.spawnedFrom.sessionId;
    x = up && up !== x.sessionId && !trail.some(c => c.id === up) ? byId.get(up) : null;
  }
  // The level above, when zoomed in: the last time anything moved there (its own loop or a sibling session).
  let parentLast = 0;
  if (trail.length > 1) {
    const pm = byId.get(trail[trail.length - 2].id);
    const pf = findTranscript(pm.cliSessionId || pm.lastAssistantCliSessionId), pt = pf ? parseTranscript(pf) : null;
    parentLast = Math.max(pm.lastActivityAt || 0, pt ? pt.lastRowTs : 0);
    for (const x of metas) if (!x.isArchived && x.sessionId !== rootId && x.spawnedFrom && x.spawnedFrom.sessionId === pm.sessionId) parentLast = Math.max(parentLast, x.lastActivityAt || 0);
  }

  // Sessions in this tree: the root and every live session started from it, down the chain.
  const inTree = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const m of metas) {
      if (inTree.has(m.sessionId) || m.isArchived || HIDDEN.has(m.sessionId)) continue;
      const p = m.spawnedFrom && m.spawnedFrom.sessionId, f = m.startChain && m.startChain.firstSessionId;
      if (inTree.has(p) || f === rootId) { inTree.add(m.sessionId); grew = true; }
    }
  }

  const agents = [], calls = [], events = [], beads = [];
  const seenTools = new Map(); // `${slot}|${server}` -> { fam, server, tools, r, w } from real calls in this tree
  const owner = new Map(); // Agent tool_use_id -> node id that made it
  const nodes = [];        // { id, kind, meta?, t, subMeta? }

  for (const sid of inTree) {
    const m = byId.get(sid);
    const file = findTranscript(m.cliSessionId || m.lastAssistantCliSessionId);
    const t = file ? parseTranscript(file) : null;
    nodes.push({ id: sid, kind: 'session', meta: m, t });
    if (t) for (const id of t.order) if (/^(Agent|Task)$/.test(t.uses.get(id).name)) owner.set(id, sid);
    if (!file) continue;
    const subDir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
    for (const f of safeDir(subDir)) {
      const mm = /^agent-(.+)\.jsonl$/.exec(f);
      if (!mm) continue;
      const jf = path.join(subDir, f), st = statOf(jf);
      if (!st || now - st.mtimeMs > SUB_WINDOW) continue;
      let sm = {};
      try { sm = JSON.parse(fs.readFileSync(path.join(subDir, `agent-${mm[1]}.meta.json`), 'utf8')); } catch {}
      if (sm.finished && now - st.mtimeMs > DONE_GRACE) continue;
      const st2 = parseTranscript(jf);
      const nid = `${sid}/${mm[1]}`;
      nodes.push({ id: nid, kind: 'subagent', session: sid, subMeta: sm, t: st2, mtime: st.mtimeMs });
      if (st2) for (const id of st2.order) if (/^(Agent|Task)$/.test(st2.uses.get(id).name)) owner.set(id, nid);
    }
  }

  const nameOf = new Map();
  for (const n of nodes) nameOf.set(n.id, n.kind === 'session' ? (n.id === rootId ? 'core' : personName(n.meta)) : (n.subMeta.description || n.subMeta.agentType || 'helper'));
  const isWorking = new Map();

  for (const n of nodes) {
    const t = n.t;
    if (n.id === rootId) continue;
    let parent, st, since, label, kind = n.kind;
    if (n.kind === 'session') {
      const p = n.meta.spawnedFrom && n.meta.spawnedFrom.sessionId;
      parent = p && inTree.has(p) && p !== n.id ? p : rootId;
      const last = Math.max(n.meta.lastActivityAt || 0, t ? t.lastRowTs : 0);
      const quiet = now - last;
      const ask = pendingAsk(t);
      st = ask ? 'blocked' : quiet < 30_000 ? 'working' : quiet < 15 * 60_000 ? 'idle' : quiet < 3 * 3600_000 ? 'away' : null;
      if (!st) continue;
      since = n.meta.createdAt || 0;
      label = clip(n.meta.title || personName(n.meta), 70);
      if (ask) events.push({ id: `ask:${n.id}:${ask.ts}`, ts: ask.ts, type: 'approval', agent: n.id, text: `needs you · ${ask.ask}` });
      if (now - since < EVENT_WINDOW) events.push({ id: `sp:${n.id}`, ts: since, type: 'spawn', agent: n.id, text: `started · own session, by ${slugName(nameOf.get(parent) || 'core')}` });
    } else {
      const sm = n.subMeta;
      const toolUseId = sm.toolUseId;
      parent = owner.get(toolUseId) || n.session;
      if (parent === n.id) parent = n.session;
      since = n.t ? n.t.first || n.t.birth : n.mtime;
      const quiet = now - n.mtime;
      st = sm.finished ? 'done' : quiet < 90_000 ? 'working' : 'idle';
      label = clip(`${sm.agentType || 'agent'} · ${sm.description || ''}`, 70);
      if (now - since < EVENT_WINDOW) events.push({ id: `sp:${n.id}`, ts: since, type: 'spawn', agent: n.id, text: `started · ${sm.agentType || 'agent'}, by ${slugName(nameOf.get(parent) || 'core')}` });
      if (sm.finished) {
        // The parent's Agent result is the report time; else the transcript's last write.
        const pn = nodes.find(x => x.id === parent);
        const r = pn && pn.t && pn.t.results.get(toolUseId);
        const rts = r ? r.ts : n.mtime;
        events.push({ id: `rp:${n.id}`, ts: rts, type: 'report', agent: n.id, text: `reported back · to ${slugName(nameOf.get(parent) || 'core')}` });
      }
      beads.push({ kind: 'spawn', at: since, tip: `${sm.agentType || 'agent'} started · ${clip(sm.description || '', 40)}` });
    }
    isWorking.set(n.id, st === 'working');
    agents.push({ id: n.id, parent: parent === rootId ? 'core' : parent, name: nameOf.get(n.id), label, kind, state: st, since });
  }

  // Calls, messages, approvals, triggers and wake-ups from every loop in the tree.
  for (const n of nodes) {
    const t = n.t;
    if (!t) continue;
    const agentId = n.id === rootId ? 'core' : n.id;
    if (agentId !== 'core' && !agents.some(a => a.id === agentId)) continue;
    const quietLoop = now - Math.max(t.lastRowTs, n.mtime || 0);
    for (const id of t.order) {
      const u = t.uses.get(id);
      if (now - u.ts > EVENT_WINDOW) continue;
      const c = classify(u.name, u.input);
      if (!c) continue;
      const r = t.results.get(id);
      if (r && r.decision && /^user/.test(r.decision.source || '')) {
        events.push({ id: `ap:${id}`, ts: r.ts, type: 'approval', agent: agentId, port: c.fam || null, text: `${r.decision.decision === 'accept' ? 'approved' : 'denied'} by you · ${c.tool || u.name}` });
      }
      if (c.message) { events.push({ id: `ms:${id}`, ts: u.ts, type: 'message', agent: agentId, text: `→ ${slugName(c.to.startsWith('local_') ? (nameOf.get(c.to) || 'a session') : c.to)} · ${c.text}` }); continue; }
      if (c.wake) { if (u.ts + c.wake * 1000 > now) beads.push({ kind: 'sched', at: u.ts + c.wake * 1000, tip: `Wake-up · ${c.reason}` }); events.push({ id: `wk:${id}`, ts: u.ts, type: 'schedule', agent: agentId, text: `wake-up set · in ${Math.round(c.wake / 60)} min` }); continue; }
      if (c.hire) { events.push({ id: `hr:${id}`, ts: u.ts, type: 'spawn', agent: agentId, text: `proposed a session · ${c.hire}` }); continue; }
      if (c.spawn || c.ask) continue;
      // An open call in a loop that went quiet long ago was cut off.
      const st = r ? (r.isError ? 'err' : 'ok') : quietLoop > 10 * 60_000 ? 'cancel' : 'live';
      const t1 = r ? r.ts : st === 'cancel' ? Math.max(t.lastRowTs, u.ts) : null;
      if (c.fam) {
        const sk = `${c.fam}|${c.server || ''}`;
        let e = seenTools.get(sk);
        if (!e) { e = { fam: c.fam, server: c.server || null, tools: new Set(), r: new Set(), w: new Set() }; seenTools.set(sk, e); }
        e.tools.add(c.tool); (c.fx === 'look' ? e.r : e.w).add(c.tool);
      }
      if (now - u.ts < CALL_WINDOW || st === 'live') calls.push({ id, agent: agentId, fam: c.fam, fx: c.fx, tool: c.tool, label: c.label, t0: u.ts, t1, st });
      events.push({ id: `c:${id}`, ts: u.ts, type: 'call', agent: agentId, port: c.fam, text: `→ ${portTag(c.fam)} · ${c.label}` });
      if (r) events.push({ id: `r:${id}`, ts: r.ts, type: r.isError ? 'error' : 'result', agent: agentId, port: c.fam, text: r.isError ? `✕ ${portTag(c.fam)} · ${c.tool}` : `← ${portTag(c.fam)} · ${((r.ts - u.ts) / 1000).toFixed(1)}s` });
    }
    for (const tr of t.triggers) if (now - tr.ts < EVENT_WINDOW) {
      events.push({ id: `tg:${agentId}:${tr.ts}`, ts: tr.ts, type: 'trigger', agent: agentId, text: `woke · ${tr.kind.replace(/-/g, ' ')}` });
      beads.push({ kind: 'trigger', at: tr.ts, tip: `Trigger · ${tr.kind.replace(/-/g, ' ')}` });
    }
  }

  // The core: the root session's own loop.
  const rn = nodes.find(n => n.id === rootId), rt = rn.t;
  const rootLast = Math.max(root.lastActivityAt || 0, rt ? rt.lastRowTs : 0), rootQuiet = now - rootLast;
  const ask = pendingAsk(rt);
  const helperBusy = [...isWorking.values()].some(Boolean);
  const openOwn = rt ? rt.order.filter(id => !rt.results.has(id)).map(id => rt.uses.get(id)) : [];
  const openAgent = openOwn.some(u => /^(Agent|Task)$/.test(u.name));
  let coreState;
  if (ask) coreState = 'relaying';
  else if (rootQuiet < 30_000) {
    if (rt && rt.lastRowKind === 'prompt' && now - rt.lastTyped < 5000) coreState = 'listening';
    else if (openAgent || (helperBusy && !openOwn.some(u => classify(u.name, u.input) && !/^(Agent|Task)$/.test(u.name)))) coreState = 'waiting';
    else coreState = 'thinking';
  } else coreState = helperBusy ? 'waiting' : 'idle';
  if (ask) events.push({ id: `ask:core:${ask.ts}`, ts: ask.ts, type: 'approval', agent: 'core', text: `needs you · ${ask.ask}` });

  const items = rt ? rt.planItems : [];
  const allDone = items.length && items.every(s => s === 'completed');
  const planN = allDone && coreState === 'idle' && rootQuiet > 120_000 ? 0 : items.length;
  const planDone = items.filter(s => s === 'completed').length;

  const mode = root.permissionMode === 'plan' ? 'sandbox' : 'live';
  const prev = lastMode.get(rootId);
  if (prev && prev !== mode) events.push({ id: `md:${now}`, ts: now, type: 'mode', agent: 'core', text: mode === 'sandbox' ? 'plan mode · read only' : `${root.permissionMode} · actions are real` });
  lastMode.set(rootId, mode);

  // The rim: the built-ins, the MCP servers this session can reach (remote connectors from its metadata,
  // local and plugin servers from Claude Code's config) and any other server its tree really called.
  // Tool names come only from a remote server's own list or from real calls in transcripts.
  const portMap = new Map();
  const addPort = (id, name) => { let p = portMap.get(id); if (!p) { p = { id, name, r: 0, w: 0, sr: new Set(), sw: new Set(), servers: new Map() }; portMap.set(id, p); } return p; };
  const addServer = (p, name, partial) => { const k = slugOf(name); let e = p.servers.get(k); if (!e) { e = { name, tools: new Set(), partial }; p.servers.set(k, e); } return e; };
  for (const b of BUILTIN) addPort(b, FAMILY_NAMES[b]);
  for (const s of root.remoteMcpServersConfig || []) {
    if (!s || (!s.name && !s.uuid)) continue;
    const name = s.name || s.uuid, fam = serverFam(name, s.uuid), p = addPort(fam, portName(fam, name)), e = addServer(p, name, false);
    e.partial = false;
    for (const t of s.tools || []) { if (!t || !t.name) continue; e.tools.add(t.name); (t.annotations && t.annotations.readOnlyHint ? p.r++ : p.w++); }
  }
  for (const c of configServers(root.cwd)) {
    const fam = serverFam(c.name, c.plugin ? `plugin_${c.plugin}_${c.name}` : c.name);
    addServer(addPort(fam, portName(fam, c.name)), c.name, true);
  }
  for (const e of seenTools.values()) {
    const p = addPort(e.fam, portName(e.fam, e.server)), srv = addServer(p, e.server || 'Built-in tools', true);
    for (const t of e.tools) srv.tools.add(t);
    for (const t of e.r) p.sr.add(t); for (const t of e.w) p.sw.add(t);
  }
  for (const p of portMap.values()) {
    if (!p.r && !p.w && !BUILTIN_COUNTS[p.id]) { p.r = p.sr.size; p.w = p.sw.size; }
    if (!p.r && !p.w) { const d = BUILTIN_COUNTS[p.id] || [1, 0]; p.r = d[0]; p.w = d[1]; }
    p.r = Math.min(40, p.r); p.w = Math.min(40, p.w);
    p.servers = [...p.servers.values()].map(e => ({ name: e.name, tools: [...e.tools].sort(), partial: e.partial })).sort((a, b) => a.name.localeCompare(b.name));
    delete p.sr; delete p.sw;
  }
  const rank = id => { const i = FAMILY_ORDER.indexOf(id); return i < 0 ? FAMILY_ORDER.length : i; };
  const ports = [...portMap.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  events.sort((a, b) => a.ts - b.ts);
  calls.sort((a, b) => a.t0 - b.t0);
  return {
    now, root: rootId, trail, parentLast, title: root.title || personName(root), permissionMode: root.permissionMode || 'default', mode,
    roots, agents, calls: calls.slice(-400), events: events.slice(-400), beads: beads.filter(b => Math.abs(now - b.at) < 24 * 3600_000).slice(-60),
    core: { state: coreState, planN, planDone, ask: ask ? ask.ask : null },
    ports,
  };
}
function slugName(s) { return String(s || '').toLowerCase().replace(/\s+/g, '-').slice(0, 40); }

// ---------- http ----------
// The Mac's own addresses: the first non-internal IPv4 is the network link; all of them are accepted Host names.
function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a && !a.internal && (a.family === 'IPv4' || a.family === 4)) out.push(a.address);
  return out;
}
function allowedHost(host) {
  const m = /^(\[[^\]]+\]|[^:]+)(:\d+)?$/.exec(String(host || '').toLowerCase());
  if (!m) return false;
  const h = m[1];
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (!LAN) return false;
  const name = os.hostname().toLowerCase().replace(/\.local$/, '');
  return lanIPs().includes(h) || h === name + '.local' || h === name;
}
if (require.main === module) {
  http.createServer((req, res) => {
    // DNS-rebinding guard: answer only requests addressed to this Mac (localhost, plus its LAN IPs and .local name when on the network).
    if (!allowedHost(req.headers.host)) { res.writeHead(403); res.end('Forbidden'); return; }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/state') {
      try {
        const body = JSON.stringify(state(url.searchParams.get('root')));
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(body);
      } catch (e) {
        // Details stay in the server's console; the page only learns that the build failed.
        console.error('orb state failed:', e);
        res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Could not build the orb state; see the server console.');
      }
      return;
    }
    if (url.pathname !== '/' && url.pathname !== '/index.html') { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'));
  }).listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(`Ollo on http://localhost:${PORT}`);
    if (LAN) {
      const ip = lanIPs()[0];
      console.log(ip ? `Ollo on the network: http://${ip}:${PORT}` : 'Ollo on the network: no LAN address found');
      console.log('The network link shows session titles, tool names, file names and message text to anyone on the same Wi-Fi; use ORB_LAN=0 on shared or public networks.');
    }
  });
}

module.exports = { state, classify, applyPlan, allowedHost, lanIPs };
