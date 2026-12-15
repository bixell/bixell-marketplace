// Ollo: a standalone, read-only local web app that draws Claude Code sessions as an agent orb.
// The session sits at the core, its helpers orbit it, connectors sit on two rings: this Mac inside, the world outside.
//
// Reads (never writes):
//   - the desktop app's session metadata: ~/Library/Application Support/Claude/claude-code-sessions
//   - each session's transcript tail:       ~/.claude/projects/<project>/<cliSessionId>.jsonl
//   - each session's subagent transcripts:  ~/.claude/projects/<project>/<cliSessionId>/subagents/agent-*.jsonl (+ .meta.json)
//   - MCP server NAMES only from Claude Code's config (~/.claude.json, .mcp.json, enabled plugins)
//   - image files a session explicitly showed (ollo_show, or an image it sent the person), served to this Mac only unless ORB_IMAGES_LAN=1
// Never reads api-request / api-request-blob / api-request-shape / data-flow-* rows: they hold full prompts.
//
// Config (env): PORT (default 4848), ORB_LAN=0 (this Mac only), ORB_ROOT_ID (session at the core),
//   ORB_HIDE (comma-separated session ids never shown), ORB_IMAGES_LAN=1 (shown images also on the network link).
// Run: node server.js  → http://localhost:4848
'use strict';
const crypto = require('crypto');
const STALE_TASK_MS = 3 * 3600_000;
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ring = require('./ring.js');

// ---------- context windows: model family → tokens ----------
// A "[1m]" suffix (or "context-1m") on the model or a hint, or usage already past the family window, means 1M.
const CONTEXT_WINDOWS = { haiku: 200_000, sonnet: 200_000, opus: 200_000, fable: 200_000 };
const WINDOW_DEFAULT = 200_000, WINDOW_1M = 1_000_000;
const MODEL_TIER = { haiku: 1, sonnet: 2, opus: 3, fable: 4 };
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

const PORT = +process.env.PORT || 4848;
const LAN = process.env.ORB_LAN !== '0';
const HOME = os.homedir();
const CFG_HOME = process.env.ORB_HOME || HOME;   // where Claude Code's own config lives (tests point it at a fixture)
const META_ROOT = process.env.ORB_META_ROOT || path.join(HOME, 'Library/Application Support/Claude/claude-code-sessions');
const PROJECTS = process.env.ORB_PROJECTS || path.join(HOME, '.claude/projects');
const PUBLIC = path.join(__dirname, 'public');
const ROOT_ID = process.env.ORB_ROOT_ID || '';
const HIDDEN = new Set((process.env.ORB_HIDE || '').split(',').map(s => s.trim()).filter(Boolean));
const TAIL_BYTES = 2 * 1024 * 1024;  // first read of a transcript: at least this much of its end
const FIRST_MAX = 32 * 1024 * 1024;  // ... and as much more as it takes to reach back over the call window, but never more than this
const CATCHUP_MAX = 32 * 1024 * 1024; // growth between two reads up to this is read in full; more than that starts again from the end
const CHUNK = 4 * 1024 * 1024;       // a transcript is read and parsed in pieces of this size
const PROBE_BYTES = 512 * 1024;      // a look at one place in a transcript: enough to find one row with a time
const HEAD_BYTES = 128 * 1024;       // derived-from and the first row's time sit at the top of a transcript
const CALL_WINDOW = 15 * 60_000;     // calls sent to the page (plus all still live)
const EVENT_WINDOW = 60 * 60_000;    // log lines sent to the page
const BUSY_CALL = 12 * 60_000;       // an open call keeps its agent busy this long (Bash may run 10 min); after that, unknown
const BUSY_THINK = 3 * 60_000;       // between calls the model is generating; with no row for this long, unknown
const ORPHAN_CALL = 30 * 60_000;     // an open call in a loop quiet this long is dropped (unknown)
const SUB_WINDOW = 2 * 3600_000;     // unfinished subagents older than this are treated as gone
const GONE_KEEP = 3000;              // finished subagents stay this long after reporting back
const ROOT_LIST_WINDOW = 7 * 24 * 3600_000;
const DAY = 24 * 3600_000;
const MAX_ORDER = 4000;              // tool calls kept per transcript

// ---------- small helpers ----------
const safeDir = d => { try { return fs.readdirSync(d); } catch { return []; } };
const statOf = f => { try { return fs.statSync(f); } catch { return null; } };
// Everything that leaves the server as text goes through redact(): clip() does it for every label the server builds, and a last
// pass over the answer does it for the rest (titles, paths, URLs, PR labels). Shapes it knows: user:pass in URLs and after -u,
// secret-looking names (token, key, secret, password, authorization, signature, credential) followed by = : or a space and a value,
// JSON bodies with such keys, flags that take a secret, well-known token prefixes, private-key blocks and long random-looking tokens.
// Ordinary words, paths, commit hashes and snake_case names are left alone.
const BULLET = '•••';
const KEYWORD = '(?:[Tt]oken|TOKEN|[Kk]ey|KEY|[Ss]ecret|SECRET|[Pp]ass(?:word|wd|phrase|code)?|PASS(?:WORD|WD|PHRASE|CODE)?|[Aa]uthorization|AUTHORIZATION|[Cc]ookie|COOKIE|[Cc]redentials?|CREDENTIALS?|[Ss]ignature|SIGNATURE|[Bb]earer|BEARER)';
const NAME_CORE = `(?:(?<![A-Za-z0-9])${KEYWORD}|(?<=[a-z0-9])(?:Token|Key|Secret|Pass(?:word|wd|phrase|code)?|Authorization|Credentials?|Signature))s?`;
const NAME = `${NAME_CORE}[\\w-]*`;
const VALUE = `(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s'"&,;}\\])]+)`;
const TOKENISH = `(?=[^\\s'"]*\\d)(?=[^\\s'"]*[A-Za-z])[^\\s'"]{6,}`;
// A name followed by a value is a secret when the name is clearly one (password, token, secret, authorization, ...), or is compound
// (api_key, X-Api-Key, clientSecret), or when the value looks like a token. A plain "Key: some words" is just text.
const STRONG = /password|passwd|passphrase|passcode|secret|token|authorization|cookie|credential|bearer/i;
function isSecretName(name, sep, val) {
  if (STRONG.test(name) || /[_-]|[a-z][A-Z]/.test(name)) return true;
  return new RegExp(`^["']?${TOKENISH}`).test(val);
}
const REDACTIONS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, BULLET],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s\/@'"]*@/gi, `$1${BULLET}@`],                                                    // scheme://user:pass@host
  [/(\s(?:-u|--user|--proxy-user|-U)[\s=]*)(["']?)[^\s'"]*:[^\s'"]*\2/g, `$1${BULLET}`],                              // curl -u user:pass
  [/(\b(?:mysql\w*|mariadb\w*)\b[^|;&\n]*?\s-p)(?=\S)\S+/g, `$1${BULLET}`],                                         // mysql -pSECRET
  [/(\bsshpass\s+-p\s*)(?:"[^"]*"|'[^']*'|\S+)/g, `$1${BULLET}`],
  [/(\bpass(?:in|out)?:)[^\s'"]+/g, `$1${BULLET}`],                                                                  // openssl pass:SECRET
  [/(\becho\s+)(?:"[^"]*"|'[^']*'|[^\s|;&]+)(\s*\|\s*\S+\s+login\b)/g, `$1${BULLET}$2`],                           // echo SECRET | docker login
  [/(\bsecret\s+set\s+\S+\s+(?:--body|-b)[\s=]+)(?:"[^"]*"|'[^']*'|\S+)/g, `$1${BULLET}`],                         // gh secret set X --body SECRET
  [/\b([Bb]earer|BEARER)\s+(?=[^\s'"]*(?:\d|[A-Z]))[^\s'"]{5,}/g, `$1 ${BULLET}`],
  [/\b([Bb]asic|BASIC)\s+(?=[^\s'"]*(?:\d|=|[A-Z][a-z]|[a-z][A-Z]))[A-Za-z0-9+\/=._-]{8,}/g, `$1 ${BULLET}`],
  [new RegExp(`(--[\\w-]*(?:password|passwd|passphrase|token|secret|api-?key|apikey|credentials?|auth(?:orization)?)(?![\\w-])\\s+)(?!-)${VALUE}`, 'gi'), `$1${BULLET}`], // --token VALUE
  [new RegExp(`(${NAME})(["']?\\s*[=:]\\s*)(${VALUE})`, 'g'), (m, name, sep, val) => isSecretName(name, sep, val) ? name + sep + BULLET : m],   // name=value, name: value, "name":"value"
  [new RegExp(`(${NAME_CORE}\\b\\s+)(?:is\\s+)?(["']?)${TOKENISH}\\2`, 'g'), `$1${BULLET}`],                               // password hunter2, key a1B2c3
  [/\b(?:sk|pk|rk)[-_](?:live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{12,}/g, BULLET],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abeoprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9._-]{20,}|npm_[A-Za-z0-9]{30,}|whsec_[A-Za-z0-9]{8,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|sh(?:pat|pss|pca)_[A-Fa-f0-9]{16,}|hf_[A-Za-z0-9]{20,}|dop_v1_[a-f0-9]{30,})/g, BULLET],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, BULLET],                                       // JWT
  [/[A-Za-z0-9_\-+\/]{24,}={0,2}/g, m => isRandomLike(m) ? BULLET : m],                                              // long random-looking runs
];
// A long run counts as a token when its longest unbroken piece (between - _ / + =) mixes upper case, lower case and digits (24+),
// or has a digit and a letter (32+). Paths, kebab-case names, uuids and git or sha256 hashes are not tokens.
function isRandomLike(m) {
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(m)) return false;
  const piece = m.split(/[-_\/+=]/).reduce((a, b) => b.length > a.length ? b : a, '');
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(piece)) return false;
  const digit = /\d/.test(piece), lower = /[a-z]/.test(piece), upper = /[A-Z]/.test(piece);
  return (piece.length >= 24 && digit && lower && upper) || (piece.length >= 32 && digit && (lower || upper));
}
const redact = v => { let s = String(v || ''); for (const [re, to] of REDACTIONS) s = s.replace(re, to); return s; };
const clip = (s, n = 80) => { s = redact(String(s ?? '').replace(/\s+/g, ' ').trim()); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const base = p => p ? path.basename(String(p)) : '';
const tsOf = o => Date.parse(o && o.timestamp) || 0;
const num = v => typeof v === 'number' && isFinite(v) ? v : 0;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

function familyOf(model) { const m = /(haiku|sonnet|opus|fable)/i.exec(String(model || '')); return m ? m[1].toLowerCase() : null; }
function contextWindow(model, hints = [], used = 0) {
  if ([model, ...hints].some(h => /\[1m\]|context-1m/i.test(String(h || '')))) return WINDOW_1M;
  const w = CONTEXT_WINDOWS[familyOf(model)] || WINDOW_DEFAULT;
  return used > w ? WINDOW_1M : w;
}
const modelTier = model => MODEL_TIER[familyOf(model)] || null;
const effortOf = v => EFFORTS.has(v) ? v : null;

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
      if (c && c.mtime === st.mtimeMs) { if (c.meta) out.push(c.meta); continue; }
      let meta = null;
      try { meta = JSON.parse(fs.readFileSync(fp, 'utf8')); if (!isObj(meta) || typeof meta.sessionId !== 'string') meta = null; } catch {}
      metaCache.set(fp, { mtime: st.mtimeMs, meta });
      if (meta) out.push(meta);
    }
  }
  return out;
}

// Sessions started by the Agent SDK (for example from Even Realities glasses through even-terminal) have a transcript and no desktop
// metadata. Top-level transcripts whose head says entrypoint "sdk-ts" become synthetic roots. Only the head is read, through decodable().
const sdkCache = new Map(); // file -> { mtime, info }
let sdkList = { at: 0, metas: [] };
const SDK_LIST_TTL = 5000;
function sdkHead(file) {
  try {
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(HEAD_BYTES);
    let n; try { n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0); } finally { fs.closeSync(fd); }
    let from = 0, first = 0, cwd = null, entry = null;
    for (;;) {
      const nl = buf.indexOf(10, from);
      if (nl < 0 || nl >= n) break;
      if (nl - from > 1 && decodable(buf, from, nl)) {
        try {
          const o = JSON.parse(buf.toString('utf8', from, nl));
          if (isObj(o)) {
            if (!entry && typeof o.entrypoint === 'string') entry = o.entrypoint;
            if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
            if (!first) first = tsOf(o) || 0;
          }
        } catch {}
      }
      if (entry && cwd && first) break;
      from = nl + 1;
    }
    return entry === 'sdk-ts' && cwd ? { cwd, first } : null;
  } catch { return null; }
}
function sdkMetas(known, now) {
  if (Date.now() - sdkList.at < SDK_LIST_TTL) return sdkList.metas.filter(m => !known.has(m.cliSessionId));
  const metas = [];
  for (const p of safeDir(PROJECTS)) {
    const dir = path.join(PROJECTS, p);
    for (const f of safeDir(dir)) {
      const m = /^([\w-]+)\.jsonl$/.exec(f);
      if (!m) continue;
      const fp = path.join(dir, f), st = statOf(fp);
      if (!st || !st.isFile() || now - st.mtimeMs >= ROOT_LIST_WINDOW) continue;
      let c = sdkCache.get(fp);
      if (!c || c.mtime !== st.mtimeMs) { c = { mtime: st.mtimeMs, info: sdkHead(fp) }; sdkCache.set(fp, c); }
      if (!c.info) continue;
      transcriptCache.set(m[1], fp);
      metas.push({ sessionId: 'sdk_' + m[1], cliSessionId: m[1], title: 'Glasses · ' + (path.basename(c.info.cwd) || c.info.cwd), cwd: c.info.cwd,
        createdAt: c.info.first || st.mtimeMs, lastActivityAt: st.mtimeMs });
    }
  }
  sdkList = { at: Date.now(), metas };
  return metas.filter(m => !known.has(m.cliSessionId));
}

const transcriptCache = new Map();
function findTranscript(cliId) {
  if (!cliId || !/^[\w-]+$/.test(cliId)) return null;
  const hit = transcriptCache.get(cliId);
  if (hit && fs.existsSync(hit)) return hit;
  for (const p of safeDir(PROJECTS)) {
    const f = path.join(PROJECTS, p, cliId + '.jsonl');
    if (fs.existsSync(f)) { transcriptCache.set(cliId, f); return f; }
  }
  return null;
}

// ---------- MCP servers: names and read-only hints from session metadata ----------
const mcpInfo = new Map(); // uuid -> { name, tools: Map(tool -> write) }
function learnMcp(meta) {
  for (const s of Array.isArray(meta.remoteMcpServersConfig) ? meta.remoteMcpServersConfig : []) {
    if (!isObj(s) || !s.uuid) continue;
    let e = mcpInfo.get(s.uuid);
    if (!e) { e = { name: String(s.name || s.uuid), tools: new Map() }; mcpInfo.set(s.uuid, e); }
    for (const t of Array.isArray(s.tools) ? s.tools : []) if (isObj(t) && t.name) e.tools.set(String(t.name), !(t.annotations && t.annotations.readOnlyHint));
  }
}

// ---------- MCP servers from Claude Code's own config: names only ----------
// Each file is parsed, only server names (object keys) are taken, and the parsed object is dropped at once.
// Env values, headers, args, commands, tokens and URLs are never kept, logged or sent.
const NAME_OK = /^[\w .@:-]{1,80}$/;
const keysOf = o => isObj(o) ? Object.keys(o).filter(k => NAME_OK.test(k)) : [];
const cfgCache = new Map();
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
function configServers(cwd) {
  const out = [];
  const claudeJson = path.join(CFG_HOME, '.claude.json'), claudeDir = path.join(CFG_HOME, '.claude');
  const user = namesFrom(claudeJson, j => ({
    top: keysOf(j && j.mcpServers),
    projects: Object.fromEntries(Object.entries((j && j.projects) || {}).map(([p, v]) => [p, keysOf(v && v.mcpServers)]).filter(([, v]) => v.length)),
  }), { top: [], projects: {} });
  for (const name of user.top) out.push({ name });
  if (cwd) for (const name of user.projects[cwd] || []) out.push({ name });
  if (cwd) for (const name of namesFrom(path.join(cwd, '.mcp.json'), j => keysOf(j && j.mcpServers), [])) out.push({ name });
  const enabled = new Map();
  for (const f of [path.join(claudeDir, 'settings.json'), cwd ? path.join(cwd, '.claude', 'settings.json') : null]) if (f)
    for (const [id, on] of namesFrom(f, j => Object.entries((j && j.enabledPlugins) || {}).filter(([k]) => NAME_OK.test(k)).map(([k, v]) => [k, v === true]), [])) enabled.set(id, on);
  const installs = namesFrom(path.join(claudeDir, 'plugins', 'installed_plugins.json'), j => Object.fromEntries(Object.entries((j && j.plugins) || {})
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

// ---------- connectors: names, places and icons come from ring.js ----------
const serverName = key => { const info = mcpInfo.get(key); return info ? info.name : String(key).replace(/^plugin_[^_]+_/, ''); };
const isUuid = k => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(k);

// ---------- tool → port + reach ----------
const NOISE = /^(update_plan|wrap_up|ToolSearch|mark_chapter|show_pane|close_pane|get_layout|TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet|TaskStop|TaskOutput|SendUserFile|Skill|EnterPlanMode|read_widget_context|read_me|set_session_title|dismiss_task|hand_off_to_session|propose_branch|SubagentHandback|ReadNotifications|ListAgents|McpTaskCheck|ListSkills|SearchSkills|SuggestSkills|ListPlugins|SearchPlugins|SuggestPluginInstall|ReportFindings|FetchInboxMessage|SendToProject\w*|EnterWorktree|ExitWorktree|PushNotification)$/;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const IMAGE_MAX = 15 * 1024 * 1024;
const DIRECT_WINDOW = 10 * 60_000;   // a view or show request older than this is not sent to the page
const VIEW_DO = new Set(['2d', '3d', 'dive', 'up', 'top', 'layers', 'log']);
const LAYER_KEYS = new Set(['calls', 'helpers', 'detail', 'health', 'think', 'plan', 'outputs', 'time', 'rim', 'cues']);
const SHOWN = new Map();             // image id -> absolute path, filled only from requests in sessions Ollo is drawing
const NOISE_SERVER = /^(ccd_|ccd-|claude-code-remote$|mcp-registry$)/;
const READ_VERB = /^(get|list|search|read|query|describe|show|find|fetch|lookup|whoami|retrieve|check|preview|inspect|view|count|resolve|batch_get|export|download|capabilities_(discover|describe)|db_(get|list|query|whoami|usage|profiles))|_(get|list|search|read|query)_|(^|_)status$/i;
const LOOK_MCP = /^(navigate|read_page|get_page_text|find|screenshot|tabs_context|read_console|read_network|zoom|app_screenshot|list_)/;

// Returns null for noise, { spawn } for agent launches, { ask } for owner questions, else a call shape:
// { fam, server, tool, fx, write, label }.
const BUILTIN_CASE = new Map([...Object.keys(ring.BUILTIN), 'Bash'].map(n => [n.toLowerCase(), n]));
function classify(name, input) {
  input = isObj(input) ? input : {};
  const n = BUILTIN_CASE.get(String(name || '').toLowerCase()) || String(name || ''); // a call to 'bash' means Bash
  if (n === 'Agent' || n === 'Task') return { spawn: true };
  if (n === 'AskUserQuestion') return { ask: clip((Array.isArray(input.questions) && input.questions[0] && input.questions[0].question) || 'a question', 90) };
  if (n === 'ExitPlanMode') return { ask: 'approve the plan' };
  if (n === 'SendMessage' || /send_message$/.test(n) && /ccd_session|claude-code-remote/.test(n)) return { message: true, to: String(input.to || input.recipient || input.session_id || ''), text: clip(typeof input.message === 'string' ? input.message : '', 60) };
  if (n === 'ScheduleWakeup') return input.stop ? null : { wake: num(input.delaySeconds), reason: clip(input.reason || 'wake up', 60) };
  if (/start_session$/.test(n)) return { hire: clip(input.title || 'a new session', 60) };
  let short = n, server = '';
  const m = /^mcp__(.+?)__(.+)$/.exec(n);
  if (m) { server = m[1]; short = m[2]; }
  // Ollo's own two tools: a session asks the orb to move its view, or to show something. The call itself is the request; Ollo only reads it.
  if (m && /ollo/i.test(server) && /^ollo_(view|show)$/.test(short)) return { direct: short.slice(5), input };
  // An image a session sends the person is already judged worth showing: it gets the same entrance.
  if (n === 'SendUserFile') {
    const imgs = (Array.isArray(input.files) ? input.files : []).filter(f => typeof f === 'string' && IMAGE_EXT.test(f)).slice(0, 4);
    return imgs.length ? { direct: 'show', input: { kind: 'image', paths: imgs, title: typeof input.caption === 'string' ? input.caption : '' }, sent: true } : null;
  }
  if (NOISE.test(short) || NOISE_SERVER.test(server)) return null;
  if (!m) {
    if (/^(Read|Glob|Grep|LSP)$/.test(n)) return { fam: 'files', fx: 'look', write: false, tool: n, label: clip(`${n.toLowerCase()} ${base(input.file_path || input.path || input.pattern || '')}`, 80) };
    if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(n)) return { fam: 'files', fx: 'make', write: true, tool: n, label: clip(`${n.toLowerCase()} ${base(input.file_path || input.notebook_path || input.path)}`, 80) };
    if (/^(WebSearch|WebFetch)$/.test(n)) return { fam: 'web', fx: 'look', write: false, tool: n, label: clip(input.query || input.url || n, 80) };
    if (n === 'Bash') {
      const c = String(input.command || ''), u = ring.shellUse(c);
      return { fam: u.fam, fx: u.fx, write: u.write, tool: u.tool, label: clip(input.description || redact('$ ' + c), 80), bg: !!input.run_in_background };
    }
    if (n === 'Monitor') return { fam: 'shell', fx: 'look', write: false, tool: n, label: clip(input.description || 'monitor', 80), bg: true };
    const known = ring.BUILTIN[n];
    if (known) return { fam: known[0], fx: known[1] ? (known[0] === 'artifacts' ? 'shared' : 'make') : 'look', write: known[1], tool: n, label: clip(input.description || n, 80) };
    return { fam: 'tool-' + ring.slug(n), fx: 'make', write: true, tool: n, label: n, server: ring.pretty(n.replace(/([a-z])([A-Z])/g, '$1 $2')) }; // a built-in we have not met: its own arc, under its own name
  }
  const info = mcpInfo.get(server);
  const conn = ring.connectorOf(serverName(server)), sname = conn.name, fam = conn.id;
  const hint = info && info.tools.has(short) ? !info.tools.get(short) : null; // true = read-only
  const write = hint === null ? !(READ_VERB.test(short) || LOOK_MCP.test(short)) : !hint;
  const fx = ring.TO_PEOPLE.test(short) && !/draft/.test(short) ? 'speak' : !write ? 'look' : /^(browser|chrome|devtools|computer|ios|files|shell)$/.test(fam) ? 'make' : 'shared';
  return { fam, fx, write, tool: short, label: clip(`${sname.toLowerCase()} ${short.replace(/_/g, ' ')}`, 80), server: sname };
}

// ---------- transcript parsing: tail first, then append-only, cached by size and mtime ----------
const SKIP_PREFIX = /^\{"type":"(api-request|data-flow-)/;
// A row whose type is one of these is dropped before any deeper parse: they hold full prompts.
const isSkippedType = t => /^(api-request|api-request-blob|api-request-shape)$|^data-flow-/.test(String(t || ''));
// A row is decoded only if it is a kind of row this app reads. Rows that open with their type are checked against the list of
// kinds below (api-request and its kin, last-prompt, summaries and whatever comes next are passed over as bytes, however
// the spacing goes). Conversation rows open with parentUuid and carry their type further in; those are decoded unless the
// row also holds an api-request or data-flow type key. A row that opens any other way is never decoded.
const FEED_TYPES = new Set(['assistant', 'user', 'system', 'attachment', 'queue-operation', 'pr-link', 'frame-link', 'cost-state', 'bridge-session', 'derived-from', 'file-history-delta']);
const TYPE_HEAD = /^\{\s*"type"\s*:\s*"([A-Za-z_-]{1,40})"/;
const PARENT_HEAD = /^\{\s*"parentUuid"\s*:/;
const DANGER = ['"type":"api-request', '"type": "api-request', '"type":"data-flow', '"type": "data-flow'].map(x => Buffer.from(x));
const headType = (buf, a, b) => { const m = TYPE_HEAD.exec(buf.toString('latin1', a, Math.min(b, a + 80))); return m ? m[1] : null; };
function decodable(buf, a, b) {
  const head = buf.toString('latin1', a, Math.min(b, a + 80)), m = TYPE_HEAD.exec(head);
  if (m) return FEED_TYPES.has(m[1]);
  if (!PARENT_HEAD.test(head)) return false;
  const row = buf.subarray(a, b);
  return !DANGER.some(d => row.indexOf(d) >= 0);
}
const TASK_NOTICE = /^\s*<task-notification>/;
const TRIGGER_TAG = /^\s*<(task-notification|ci-monitor-event|side-sessions-event|scheduled-task|teammate-message)\b/;
const cap = (arr, n) => { if (arr.length > n) arr.splice(0, arr.length - n); };

function newParse() {
  return {
    uses: new Map(), results: new Map(), order: [],
    triggers: [], turns: [], modes: [],
    lastTyped: 0, lastAssistant: 0, lastRowTs: 0, lastRowKind: '', turnOpen: false, first: 0,
    planItems: [], model: null, effort: null, hints: [],
    turnStart: 0, thinkMs: 0, lastThinkTs: 0, replyAt: null,
    usage: null, peakCtx: null, compactAt: null, highSinceCompact: 0, compacts: [],
    retry: null, retries: [], apiErrorAt: null, cutAt: null, refusedAt: null,
    hooks: { count: 0, errors: 0, stopAt: null }, hookRows: [],
    standing: new Map(), queue: [], queuedRows: [], tasks: new Map(),
    pins: new Map(), files: new Map(), outside: [], bridgeAt: 0, cost: null, fork: null, permissionMode: null,
    lastResultErr: false, mtime: 0, birth: 0,
  };
}

function feed(p, o) {
  if (!isObj(o) || isSkippedType(o.type)) return;
  const ts = tsOf(o);
  if (ts) { if (!p.first) p.first = ts; p.lastRowTs = Math.max(p.lastRowTs, ts); }
  const t = o.type;
  try {
    if (t === 'assistant') feedAssistant(p, o, ts);
    else if (t === 'user') feedUser(p, o, ts);
    else if (t === 'system') feedSystem(p, o, ts);
    else if (t === 'attachment') feedAttachment(p, o, ts);
    else if (t === 'queue-operation') {
      if (o.operation === 'enqueue' && typeof o.content === 'string' && TASK_NOTICE.test(o.content)) endTask(p, o.content, ts); // a task finished while the turn was busy
      if (o.operation === 'enqueue') { const mine = typeof o.content !== 'string' || !/^\s*</.test(o.content); p.queue.push({ at: ts, mine }); if (mine) { p.queuedRows.push(ts); cap(p.queuedRows, 100); } }
      else if (o.operation === 'dequeue' || o.operation === 'remove') p.queue.shift();
      cap(p.queue, 50);
    } else if (t === 'pr-link') {
      if (typeof o.prUrl === 'string') p.pins.set(o.prUrl, { port: 'github', kind: 'pr', label: clip(`#${num(o.prNumber) || ''} ${o.prRepository || ''}`, 60), url: o.prUrl, ts: ts || (p.pins.get(o.prUrl) || {}).ts || 0 });
    } else if (t === 'frame-link') {
      if (typeof o.frameUrl === 'string') p.pins.set(o.frameUrl, { port: 'artifacts', kind: 'artifact', label: clip(o.title || base(o.path) || 'artifact', 60), url: o.frameUrl, ts });
    } else if (t === 'cost-state') {
      p.cost = { costUSD: num(o.totalCostUSD), linesAdded: num(o.totalLinesAdded), linesRemoved: num(o.totalLinesRemoved), toolMs: num(o.totalToolDuration), apiMs: num(o.totalAPIDuration) };
    } else if (t === 'bridge-session') {
      // a row with an id turns Remote Control on, a row without one turns it off
      if (o.bridgeSessionId) p.bridgeAt = Math.max(p.bridgeAt, ts || p.lastRowTs || Date.now());
      else p.bridgeAt = 0;
    } else if (t === 'derived-from') {
      for (const s of Array.isArray(o.sessions) ? o.sessions : []) {
        if (!isObj(s) || typeof s.id !== 'string' || s.via === 'compact') continue;
        p.fork = { cliId: s.id, via: String(s.via || ''), at: Date.parse(s.started) || null };
      }
    } else if (t === 'file-history-delta') {
      if (typeof o.trackingPath === 'string') touchFile(p, o.trackingPath, ts || Date.parse(o.backup && o.backup.backupTime) || 0);
    }
  } catch { /* a row in an unexpected shape is ignored */ }
}

function touchFile(p, fp, ts) {
  let f = p.files.get(fp);
  if (!f) { f = { path: fp, firstAt: ts, changedAt: ts, add: 0, rem: 0, diag: 0, outsideAt: null }; p.files.set(fp, f); }
  else f.changedAt = Math.max(f.changedAt || 0, ts);
  return f;
}

function startTurn(p, ts) {
  p.turnStart = ts; p.turnOpen = true; p.thinkMs = 0; p.hooks = { count: 0, errors: 0, stopAt: null };
}

function feedAssistant(p, o, ts) {
  const msg = o.message;
  if (!isObj(msg)) return;
  p.lastAssistant = ts; p.lastRowKind = 'assistant'; p.lastResultErr = false;
  // stop_reason says whether the turn goes on: tool_use continues it, anything else ends it
  if (o.isApiErrorMessage) p.turnOpen = false;
  else if (typeof msg.stop_reason === 'string') p.turnOpen = msg.stop_reason === 'tool_use' || msg.stop_reason === 'pause_turn';
  if (typeof msg.model === 'string' && !/synthetic/.test(msg.model)) p.model = msg.model;
  const eff = effortOf(o.perTurnEffort) || effortOf(o.effort);
  if (eff) p.effort = eff;
  if (typeof o.requestedModel === 'string') p.hints[0] = o.requestedModel;
  if (num(o.thinkingDurationMs)) { p.thinkMs += o.thinkingDurationMs; }
  if (o.isAbortedMidStream || o.streamCutCause) p.cutAt = ts;
  else if (!o.isApiErrorMessage) { p.apiErrorAt = null; if (p.retry) p.retry = null; }
  const u = msg.usage;
  if (isObj(u) && !o.isApiErrorMessage) {
    const used = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens);
    if (used > 0) { p.usage = { used, ts }; p.highSinceCompact = Math.max(p.highSinceCompact, used); }
  }
  const skill = typeof o.attributionSkill === 'string' ? o.attributionSkill : typeof o.attributionPlugin === 'string' ? o.attributionPlugin : null;
  for (const b of Array.isArray(msg.content) ? msg.content : []) {
    if (!isObj(b)) continue;
    if (b.type === 'thinking') p.lastThinkTs = ts;
    else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) p.replyAt = ts;
    else if (b.type === 'tool_use' && typeof b.id === 'string') {
      const u2 = { id: b.id, name: String(b.name || ''), input: isObj(b.input) ? b.input : {}, ts, skill };
      p.uses.set(b.id, u2); p.order.push(b.id);
      const short = u2.name.replace(/^mcp__.+?__/, '');
      if (short === 'update_plan') p.planItems = applyPlan(p.planItems, u2.input);
      if (short === 'wrap_up') p.planItems = p.planItems.map(() => 'completed');
      const c = classify(u2.name, u2.input); u2.c = c;
      if (c && c.bg) p.tasks.set(b.id, { label: c.label, from: ts, to: null, failed: false });
    }
  }
  if (p.order.length > MAX_ORDER) for (const id of p.order.splice(0, p.order.length - MAX_ORDER)) { p.uses.delete(id); p.results.delete(id); }
}

function denyKindOf(kind, decision) {
  if (kind) return /^(user-rejected|interrupted|cancelled)$/.test(kind) ? 'person' : 'auto';
  if (isObj(decision) && decision.decision === 'reject') return /^user/.test(String(decision.source || '')) ? 'person' : 'auto';
  return null;
}

function patchCount(patch) {
  let add = 0, rem = 0;
  for (const h of Array.isArray(patch) ? patch : []) for (const l of Array.isArray(h && h.lines) ? h.lines : []) {
    if (typeof l !== 'string') continue;
    if (l[0] === '+') add++; else if (l[0] === '-') rem++;
  }
  return { add, rem };
}

function feedUser(p, o, ts) {
  const msg = o.message;
  if (typeof o.permissionMode === 'string') {
    if (p.permissionMode !== o.permissionMode) p.modes.push({ at: ts, mode: o.permissionMode });
    p.permissionMode = o.permissionMode; cap(p.modes, 200);
  }
  if (o.refusedMessageId) p.refusedAt = ts;
  if (o.isCompactSummary) return;
  const content = msg && msg.content;
  if (/^\[Request interrupted/.test(typeof content === 'string' ? content : Array.isArray(content) && isObj(content[0]) && typeof content[0].text === 'string' ? content[0].text : '')) { p.turnOpen = false; return; }
  // A turn starts on a row with turnOrigin (newer versions), or on a typed or tagged prompt (older ones).
  let turn = null;
  if (typeof o.turnOrigin === 'string') turn = turnMark(o, ts);
  else if (typeof content === 'string' && !/^\s*<(local-command|command-|system-reminder)/.test(content)) {
    const tg = TRIGGER_TAG.exec(content);
    turn = tg ? { at: ts, origin: tg[1] === 'teammate-message' ? 'session' : 'trigger', label: tg[1] } : { at: ts, origin: 'you', label: 'you' };
  }
  if (turn) {
    startTurn(p, ts);
    p.turns.push(turn); cap(p.turns, 300);
    if (turn.origin === 'you') { p.lastTyped = ts; p.lastRowKind = 'prompt'; }
    if (turn.origin === 'trigger') { p.triggers.push({ ts, kind: turn.label }); cap(p.triggers, 100); }
    if (typeof content === 'string' && TASK_NOTICE.test(content)) endTask(p, content, ts);
  }
  if (!Array.isArray(content)) return;
  for (const b of content) {
    if (!isObj(b)) continue;
    if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      const r = { ts, isError: !!b.is_error, decision: isObj(o.permissionDecision) ? o.permissionDecision : null, denyKind: null, denyText: null, diff: null, exit: null };
      r.denyKind = denyKindOf(typeof o.toolDenialKind === 'string' ? o.toolDenialKind : null, r.decision);
      if (r.denyKind) r.denyText = String(o.toolDenialKind || (r.decision && r.decision.source) || 'denied');
      if (o.toolDenialBeforeRun) r.denyKind = r.denyKind || 'person';
      const tur = o.toolUseResult, u = p.uses.get(b.tool_use_id);
      if (isObj(tur)) {
        if (Array.isArray(tur.structuredPatch)) {
          const d = patchCount(tur.structuredPatch);
          if (tur.type === 'create' && typeof tur.content === 'string' && !d.add) d.add = tur.content.split('\n').length;
          r.diff = d;
          if (typeof tur.filePath === 'string') { const f = touchFile(p, tur.filePath, ts); f.add += d.add; f.rem += d.rem; }
        }
        if (tur.backgroundTaskId && p.tasks.has(b.tool_use_id)) p.tasks.get(b.tool_use_id).bgId = String(tur.backgroundTaskId);
      }
      if (u && u.name === 'Bash' && !r.denyKind) {
        if (r.isError) {
          const txt = typeof b.content === 'string' ? b.content : Array.isArray(b.content) && b.content[0] && typeof b.content[0].text === 'string' ? b.content[0].text : '';
          const m = /^Exit code (\d+)/.exec(txt.slice(0, 24));
          r.exit = m ? +m[1] : null;
        } else r.exit = 0;
      }
      if (r.denyKind && p.tasks.has(b.tool_use_id)) p.tasks.delete(b.tool_use_id);
      p.results.set(b.tool_use_id, r);
      p.lastResultErr = r.isError && !r.denyKind;
    } else if (b.type === 'text' && typeof b.text === 'string' && !/^\s*<|^\[Request interrupted/.test(b.text) && typeof o.turnOrigin !== 'string' && !o.isMeta) {
      if (!turn) { startTurn(p, ts); p.turns.push({ at: ts, origin: 'you', label: 'you' }); cap(p.turns, 300); }
      p.lastTyped = ts; p.lastRowKind = 'prompt';
    }
  }
}

function turnMark(o, ts) {
  const t = o.turnOrigin, origin = isObj(o.origin) ? o.origin : {};
  if (t === 'human') return { at: ts, origin: 'you', label: 'you' };
  if (t === 'peer') return { at: ts, origin: 'session', label: clip(typeof origin.name === 'string' ? origin.name : typeof origin.from === 'string' ? origin.from : 'session', 40) };
  if (t === 'scheduled' && typeof o.wakeupSource === 'string') return { at: ts, origin: 'wakeup', label: o.wakeupSource };
  if (t === 'scheduled' || t === 'task_notification') return { at: ts, origin: 'trigger', label: t === 'scheduled' ? 'scheduled-task' : 'task-notification' };
  if (typeof o.wakeupSource === 'string') return { at: ts, origin: 'wakeup', label: o.wakeupSource };
  return { at: ts, origin: 'host', label: clip(t, 40) };
}

// A <task-notification> closes a background task; only its short identifier tags are read.
function endTask(p, content, ts) {
  const id = /<tool-use-id>([\w-]{1,80})<\/tool-use-id>/.exec(content), status = /<status>([\w-]{1,20})<\/status>/.exec(content);
  const tid = /<task-id>([\w-]{1,80})<\/task-id>/.exec(content);
  let task = id && p.tasks.get(id[1]);
  if (!task && tid) for (const t of p.tasks.values()) if (t.bgId === tid[1]) task = t;
  if (!task) return;
  if (!status || /^(running|pending)$/.test(status[1])) return; // no status: a progress line from a Monitor, not an end
  if (task.to != null) return; // the same notice can arrive twice (queued, then as the turn's own row): the first one is when it ended
  task.to = ts; task.failed = !!(status && /fail|error|killed/.test(status[1]));
}

function feedSystem(p, o, ts) {
  const st = o.subtype;
  if (st === 'api_error') {
    const attempt = num(o.retryAttempt), max = num(o.maxRetries), inMs = num(o.retryInMs);
    p.retries.push({ ts, attempt, max, inMs }); cap(p.retries, 100);
    if (max && attempt >= max) { p.apiErrorAt = ts; p.retry = null; }
    else p.retry = { attempt, max: max || null, until: ts + inMs };
  } else if (st === 'compact_boundary') {
    const md = isObj(o.compactMetadata) ? o.compactMetadata : {};
    const pre = num(md.preTokens) || p.highSinceCompact || null;
    p.peakCtx = pre; p.compactAt = ts; p.highSinceCompact = 0; p.standing.clear();
    p.compacts.push({ ts, pre, post: num(md.postTokens) || null, trigger: typeof md.trigger === 'string' ? md.trigger : '' }); cap(p.compacts, 50);
  } else if (st === 'stop_hook_summary') {
    const errs = Array.isArray(o.hookErrors) ? o.hookErrors.length : 0;
    p.hooks.count += num(o.hookCount); p.hooks.errors += errs;
    if (o.preventedContinuation) p.hooks.stopAt = ts;
    if (errs || o.preventedContinuation) { p.hookRows.push({ ts, count: num(o.hookCount), errors: errs, stop: !!o.preventedContinuation }); cap(p.hookRows, 50); }
  }
}

function feedAttachment(p, o, ts) {
  const a = o.attachment;
  if (!isObj(a)) return;
  if (a.type === 'edited_text_file' && typeof a.filename === 'string') {
    const f = p.files.get(a.filename); if (f) f.outsideAt = ts;
    p.outside.push({ ts, path: a.filename }); cap(p.outside, 100);
  } else if (a.type === 'diagnostics') {
    for (const f of Array.isArray(a.files) ? a.files : []) {
      if (!isObj(f) || typeof f.uri !== 'string') continue;
      const fp = f.uri.replace(/^file:\/\//, '');
      const e = p.files.get(fp), n = Array.isArray(f.diagnostics) ? f.diagnostics.length : 0;
      if (e) e.diag = n; else p.files.set(fp, { path: fp, firstAt: null, changedAt: null, add: 0, rem: 0, diag: n, outsideAt: null });
    }
  } else if (a.type === 'task_status') {
    const id = a.shell && typeof a.shell.toolUseId === 'string' ? a.shell.toolUseId : typeof a.taskId === 'string' ? a.taskId : null;
    if (!id) return;
    let t = p.tasks.get(id);
    if (!t) { t = { label: clip(a.description || 'task', 80), from: ts, to: null, failed: false }; p.tasks.set(id, t); }
    if (typeof a.taskId === 'string') t.bgId = a.taskId;
    if (typeof a.status === 'string' && !/^(running|pending)$/.test(a.status)) { t.to = ts; t.failed = /fail|error|killed/.test(a.status); }
  } else if (a.type === 'invoked_skills') {
    for (const s of Array.isArray(a.skills) ? a.skills : []) if (isObj(s) && typeof s.name === 'string') p.standing.set('skill:' + s.name, { kind: 'skill', name: clip(s.name, 60) });
  } else if (a.type === 'nested_memory') {
    const fp = a.displayPath || a.path;
    if (typeof fp === 'string') p.standing.set('memory:' + fp, { kind: 'memory', name: clip(fp, 80) });
  } else if (a.type === 'instructions') {
    for (const f of Array.isArray(a.files) ? a.files : []) if (isObj(f) && typeof f.path === 'string') p.standing.set('instructions:' + f.path, { kind: 'instructions', name: clip(f.path, 80) });
  } else if (a.type === 'queued_command') {
    // The prompt is read only if it opens with a <task-notification> tag (a task that finished mid-turn); a person's own text is never read.
    if (typeof a.prompt === 'string' && TASK_NOTICE.test(a.prompt)) endTask(p, a.prompt, ts);
  }
  if (p.tasks.size > 200) { const keys = [...p.tasks.keys()]; for (const k of keys.slice(0, keys.length - 200)) p.tasks.delete(k); }
}

const parseCache = new Map(); // file -> { size, mtime, ino, pos, rest, skipFirst, p }
// The time of the first row at or after `at`, or 0 if none can be read there (rows with prompts are passed over unread).
function probeTs(fd, at, size) {
  try {
    const len = Math.min(PROBE_BYTES, size - at), buf = Buffer.alloc(len), n = fs.readSync(fd, buf, 0, len, at);
    let from = at > 0 ? buf.indexOf(10) + 1 : 0;
    if (at > 0 && from === 0) return 0;
    for (;;) {
      const nl = buf.indexOf(10, from);
      if (nl < 0 || nl >= n) return 0;
      if (nl - from > 1 && decodable(buf, from, nl)) {
        let o; try { o = JSON.parse(buf.toString('utf8', from, nl)); } catch { o = null; }
        const ts = o && !isSkippedType(o.type) ? tsOf(o) : 0;
        if (ts) return ts;
      }
      from = nl + 1;
    }
  } catch { return 0; }
}
// Where a first read starts: the last 2 MB at least, and further back until the first row there is older than the call window
// (measured from the file's last write), but never further than FIRST_MAX. Rows can be huge (images), so bytes are a poor guide.
function firstStart(file, st) {
  let want = TAIL_BYTES;
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return Math.max(0, st.size - TAIL_BYTES); }
  try {
    for (;;) {
      const start = Math.max(0, st.size - want);
      if (start === 0 || want >= FIRST_MAX) return start;
      const ts = probeTs(fd, start, st.size);
      if (ts && ts <= st.mtimeMs - CALL_WINDOW) return start;
      want = Math.min(FIRST_MAX, want * 2);
    }
  } finally { fs.closeSync(fd); }
}
function takeChunk(c, buf) {
  if (c.rest) { buf = Buffer.concat([c.rest, buf]); c.rest = null; }
  let from = 0;
  if (c.skipFirst) { const nl = buf.indexOf(10); if (nl < 0) return; from = nl + 1; c.skipFirst = false; } // the row cut by the start offset
  for (;;) {
    const nl = buf.indexOf(10, from);
    if (nl < 0) break;
    feedLine(c.p, buf, from, nl);
    from = nl + 1;
  }
  if (from < buf.length) c.rest = Buffer.from(buf.subarray(from)); // an unfinished last row waits for the next read
  if (c.rest && c.rest.length > 64 * 1024 * 1024) c.rest = null;   // a runaway line is dropped
}
function parseTranscript(file) {
  const st = statOf(file);
  if (!st || !st.isFile()) return null;
  let c = parseCache.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.p;
  // New, rewritten, shrunk, or grown by more than a catch-up can take: start again from the end.
  if (!c || st.ino !== c.ino || st.size < c.pos || st.size - c.pos > CATCHUP_MAX) {
    const start = firstStart(file, st);
    c = { size: 0, mtime: 0, ino: st.ino, pos: start, rest: null, skipFirst: start > 0, p: newParse() };
    if (start > 0) headScan(file, c.p);
    parseCache.set(file, c);
  }
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return c.p; }
  try {
    while (c.pos < st.size) {
      const len = Math.min(CHUNK, st.size - c.pos), buf = Buffer.alloc(len), n = fs.readSync(fd, buf, 0, len, c.pos);
      if (n <= 0) break;
      c.pos += n;
      takeChunk(c, n < len ? buf.subarray(0, n) : buf);
    }
  } catch { /* what was read stays */ } finally { fs.closeSync(fd); }
  c.size = st.size; c.mtime = st.mtimeMs;
  c.p.mtime = st.mtimeMs; c.p.birth = st.birthtimeMs || c.p.first;
  return c.p;
}
// The tools a session was really given. Claude Code writes them to the transcript as deferred_tools_delta attachments (names added
// and removed, servers still connecting or failed). They can sit anywhere in a long file, so the file is searched once for that
// marker, then only what was appended. A row is decoded only if it is such an attachment; prompt rows are passed over unread.
const toolsCache = new Map();
const DELTA = Buffer.from('"deferred_tools_delta"');
function toolsOf(file) {
  const st = statOf(file);
  if (!st || !st.isFile()) return null;
  let c = toolsCache.get(file);
  if (!c || c.ino !== st.ino || st.size < c.pos) { c = { ino: st.ino, pos: 0, seen: false, names: new Set(), pending: [], failed: [], auth: [] }; toolsCache.set(file, c); }
  if (c.pos === st.size) return c;
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return c; }
  try {
    const CH = 8 * 1024 * 1024; let carry = Buffer.alloc(0);
    while (c.pos < st.size) {
      const buf = Buffer.alloc(Math.min(CH, st.size - c.pos)), n = fs.readSync(fd, buf, 0, buf.length, c.pos);
      if (!n) break;
      const b = Buffer.concat([carry, buf.subarray(0, n)]); c.pos += n;
      const end = b.lastIndexOf(10);
      if (end < 0) { carry = b.length < 64 * 1024 * 1024 ? b : Buffer.alloc(0); continue; }
      for (let at = b.indexOf(DELTA); at >= 0 && at < end;) {
        const from = b.lastIndexOf(10, at) + 1, to = b.indexOf(10, at);
        if (decodable(b, from, to)) takeDelta(c, b.toString('utf8', from, to)); // the row's own type is checked after decoding
        at = b.indexOf(DELTA, to);
      }
      carry = Buffer.from(b.subarray(end + 1));
    }
    c.pos -= carry.length; // an unfinished last row is read again next time
  } catch {} finally { fs.closeSync(fd); }
  return c;
}
function takeDelta(c, line) {
  let o; try { o = JSON.parse(line); } catch { return; }
  const a = isObj(o) && o.type === 'attachment' ? o.attachment : null;
  if (!isObj(a) || a.type !== 'deferred_tools_delta') return;
  const strs = v => Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  c.seen = true;
  for (const n of strs(a.addedNames)) c.names.add(n);
  for (const n of strs(a.removedNames)) c.names.delete(n);
  c.pending = strs(a.pendingMcpServers); c.failed = strs(a.failedMcpServers); c.auth = strs(a.needsAuthMcpServers);
}

function feedLine(p, buf, a, b) {
  if (b - a < 2) return;
  if (!decodable(buf, a, b)) return; // prompt-bearing and unknown rows are never decoded
  let o; try { o = JSON.parse(buf.toString('utf8', a, b)); } catch { return; }
  feed(p, o);
}
// derived-from sits at the top of a transcript, and so does the real start: read only that row type, and the time of the first row.
function headScan(file, p) {
  try {
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(HEAD_BYTES);
    let n; try { n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0); } finally { fs.closeSync(fd); }
    let from = 0, first = 0;
    for (;;) {
      const nl = buf.indexOf(10, from);
      if (nl < 0 || nl >= n) break;
      if (headType(buf, from, nl) === 'derived-from') feedLine(p, buf, from, nl);
      else if (!first && nl - from > 1 && decodable(buf, from, nl)) { try { const o = JSON.parse(buf.toString('utf8', from, nl)); if (!isSkippedType(o && o.type)) first = tsOf(o); } catch {} }
      from = nl + 1;
    }
    if (first) p.first = first; // when the session really began, not where the tail starts
  } catch {}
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
  for (const d of Array.isArray(input.done) ? input.done : []) if (items[d - 1]) items[d - 1] = 'completed';
  if (input.start && items[input.start - 1]) items[input.start - 1] = 'in_progress';
  return items;
}

// What a loop is waiting on the person for, if anything: an open AskUserQuestion / ExitPlanMode,
// or a wrap_up that asked something nobody has answered since.
function pendingAsk(t) {
  if (!t) return null;
  let ask = null, askTs = 0;
  for (const id of t.order) {
    const u = t.uses.get(id); if (!u) continue;
    const c = u.c;
    if (c && c.ask && !t.results.has(id)) { ask = c.ask; askTs = u.ts; }
    const short = u.name.replace(/^mcp__.+?__/, '');
    if (short === 'wrap_up' && typeof u.input.ask === 'string' && u.input.ask && u.ts > askTs) { ask = clip(u.input.ask, 90); askTs = u.ts; }
  }
  if (!ask || t.lastTyped > askTs) return null;
  return { text: ask, ts: askTs };
}

// What an agent is doing while its turn is open: 'call' (one of its own calls runs), 'think' (between calls, the model is
// generating), or null (turn ended, waiting on the person, only waiting for its helpers, or quiet too long to know).
function busyOf(t, now) {
  if (!t || !t.turnOpen) return null;
  const ask = pendingAsk(t);
  if (ask && ask.ts >= t.turnStart) return null; // a question from this turn is waiting; an older, unanswered one does not stop the work
  const quiet = now - t.lastRowTs;
  let open = false;
  for (const id of t.order.slice(-60)) {
    const u = t.uses.get(id);
    if (!u || u.ts < t.turnStart || t.results.has(id)) continue;
    open = true;
    if (!(u.c && u.c.spawn)) return quiet < BUSY_CALL ? 'call' : null;
  }
  return !open && quiet < BUSY_THINK ? 'think' : null;
}

// ---------- names ----------
const CALLSIGNS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike', 'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];
function personName(m) { const t = String(m.title || '').split('·')[0].trim(); return t || String(m.sessionId).slice(6, 14); }
function callsignOf(name) { const i = CALLSIGNS.findIndex(c => c.toLowerCase() === String(name).toLowerCase()); return i < 0 ? '' : CALLSIGNS[i][0]; }
// a helper started as an Ollo agent has agentType `ollo:<name>` in its .meta.json; other plugins' types (branch-manager:oscar) and words in a description never count
function callsignOfType(type) { const m = /^ollo:([a-z-]+)$/i.exec(typeof type === 'string' ? type : ''); return m ? callsignOf(m[1]) : ''; }

// ---------- the ring: every connector, laid out by ring.js ----------
// conns: id -> { id, name, tools: Map(name -> write), status }. Returns the laid-out ring, clockwise from the top.
function assignPorts(conns) {
  const list = [...conns.values()].map(c => {
    const tools = [...c.tools].map(([name, write]) => ({ name, write: !!write }))
      .sort((a, b) => (a.write - b.write) || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
    const p = { id: c.id, name: c.name, status: c.status || 'ready', tools, index: new Map(tools.map((t, i) => [t.name, i])) };
    p.remote = !!c.remote; p.sector = ring.sectorOf(p); p.ring = ring.ringOf(p); p.gate = p.sector === 'people' && tools.some(t => t.write);
    return p;
  });
  ring.giveIcons(list); ring.layout(list);
  return new Map(list.map(p => [p.id, p]));
}

// ---------- one root's state ----------
let lastPrimary = null;
function state(rootId, now = Date.now()) { return cleanOut(buildState(rootId, now)); }
// The last pass: every free-text field in the answer (titles, names, labels, text, dim, tips, URLs, paths) goes through redact().
// Ids, kinds, states, tool and connector names are left as they are.
const TEXT_KEYS = new Set(['title', 'name', 'label', 'text', 'dim', 'tip', 'url', 'path', 'fromTitle']);
function cleanOut(o, key) {
  if (typeof o === 'string') return TEXT_KEYS.has(key) ? redact(o) : o;
  if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) o[i] = cleanOut(o[i], key); return o; }
  if (isObj(o)) { for (const k of Object.keys(o)) if (k !== 'tools') o[k] = cleanOut(o[k], k); return o; }
  return o;
}
function buildState(rootId, now) {
  const desk = allMetas();
  desk.forEach(learnMcp);
  const known = new Set(); for (const m of desk) { if (m.cliSessionId) known.add(m.cliSessionId); if (m.lastAssistantCliSessionId) known.add(m.lastAssistantCliSessionId); }
  const metas = desk.concat(sdkMetas(known, now));
  const byId = new Map(metas.map(m => [m.sessionId, m]));
  const byCli = new Map(); for (const m of metas) { if (m.cliSessionId) byCli.set(m.cliSessionId, m); if (m.lastAssistantCliSessionId && !byCli.has(m.lastAssistantCliSessionId)) byCli.set(m.lastAssistantCliSessionId, m); }
  const hidden = HIDDEN;
  const kidsOf = id => metas.filter(k => !k.isArchived && !hidden.has(k.sessionId) && k.sessionId !== id && ((k.spawnedFrom && k.spawnedFrom.sessionId === id) || (k.startChain && k.startChain.firstSessionId === id))).length;

  const roots = metas
    .filter(m => !m.isArchived && !hidden.has(m.sessionId) && !m.spawnedFrom && now - num(m.lastActivityAt) < ROOT_LIST_WINDOW)
    .sort((a, b) => num(b.lastActivityAt) - num(a.lastActivityAt))
    .slice(0, 30)
    .map(m => ({ id: m.sessionId, title: m.title || personName(m), lastActivity: num(m.lastActivityAt), kids: kidsOf(m.sessionId) }));

  // The core can also be a helper inside a session: "<session id>/<helper key>". The key is only ever compared with the files that exist.
  const slash = typeof rootId === 'string' ? rootId.indexOf('/') : -1;
  let subId = slash > 0 ? rootId : null;
  if (subId) rootId = rootId.slice(0, slash);
  if (!rootId || !byId.has(rootId) || hidden.has(rootId)) {
    subId = null;
    const env = ROOT_ID;
    rootId = env && byId.has(env) ? env : null;
    if (!rootId) {
      const lead = roots.filter(r => /^(Michael|Alpha)\s*·/.test(r.title) && now - r.lastActivity < 6 * 3600_000)[0];
      rootId = lead ? lead.id : roots[0] && roots[0].id;
    }
  }
  const emptyTime = { marks: [], beads: [], modeSpans: [], tasks: [], queued: [] };
  if (!rootId) return { v: 1, now, root: null, title: '', trail: [], roots, mode: 'live', permissionMode: null, watched: false, fork: null, header: null, core: null, agents: [], ports: [], calls: [], time: emptyTime, events: [], requests: [] };
  const root = byId.get(rootId);

  // The breadcrumb: from the top-level session down to the core.
  const trail = [];
  for (let x = root, guard = 0; x && guard < 32; guard++) {
    trail.unshift({ id: x.sessionId, title: x.title || personName(x) });
    const up = x.spawnedFrom && x.spawnedFrom.sessionId;
    x = up && up !== x.sessionId && !hidden.has(up) && !trail.some(c => c.id === up) ? byId.get(up) : null; // a hidden session is not named, even as a parent
  }

  // Sessions in this tree: the root and every live session started from it, down the chain.
  const inTree = new Set([rootId]);
  for (let grew = !subId; grew;) {
    grew = false;
    for (const m of metas) {
      if (inTree.has(m.sessionId) || m.isArchived || hidden.has(m.sessionId)) continue;
      const p = m.spawnedFrom && m.spawnedFrom.sessionId, f = m.startChain && m.startChain.firstSessionId;
      if (inTree.has(p) || f === rootId) { inTree.add(m.sessionId); grew = true; }
    }
  }

  const nodes = [];
  const owner = new Map(); // Agent tool_use_id -> node id that made it
  for (const sid of inTree) {
    const m = byId.get(sid);
    const file = findTranscript(m.cliSessionId || m.lastAssistantCliSessionId);
    const t = file ? parseTranscript(file) : null;
    nodes.push({ id: sid, kind: 'session', meta: m, t });
    if (t) for (const id of t.order) { const u = t.uses.get(id); if (u && u.c && u.c.spawn) owner.set(id, sid); }
    if (!file) continue;
    const subDir = path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents');
    for (const f of safeDir(subDir)) {
      const mm = /^agent-(.+)\.jsonl$/.exec(f);
      if (!mm) continue;
      const jf = path.join(subDir, f), st = statOf(jf);
      const nid = `${sid}/${mm[1]}`, opened = nid === subId;
      if (!st || (now - st.mtimeMs > SUB_WINDOW && !opened)) continue;
      let sm = {};
      try { const j = JSON.parse(fs.readFileSync(path.join(subDir, `agent-${mm[1]}.meta.json`), 'utf8')); if (isObj(j)) sm = j; } catch {}
      if (sm.finished && now - st.mtimeMs > EVENT_WINDOW && !opened) continue;
      const t2 = parseTranscript(jf);
      nodes.push({ id: nid, kind: 'subagent', session: sid, subMeta: sm, t: t2, mtime: st.mtimeMs, agentKey: mm[1] });
      if (t2) for (const id of t2.order) { const u = t2.uses.get(id); if (u && u.c && u.c.spawn) owner.set(id, nid); }
    }
  }
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  if (subId && nodeById.has(subId)) rootId = subId; else subId = null; // a helper that is not there shows its session instead
  const topId = root.sessionId;
  const aid = id => id === rootId ? 'core' : id;

  // ---------- agents ----------
  const agents = [], events = [], beads = [];
  const nameOf = new Map();
  for (const n of nodes) nameOf.set(n.id, n.kind === 'session' ? personName(n.meta) : clip(n.subMeta.description || n.subMeta.agentType || 'helper', 60));
  const parentOf = new Map();
  for (const n of nodes) {
    if (n.id === topId) continue;
    let parent;
    if (n.kind === 'session') { const p = n.meta.spawnedFrom && n.meta.spawnedFrom.sessionId; parent = p && inTree.has(p) && p !== n.id ? p : topId; }
    else {
      parent = owner.get(n.subMeta.toolUseId) || (n.subMeta.parentAgentId && nodeById.has(`${n.session}/${n.subMeta.parentAgentId}`) ? `${n.session}/${n.subMeta.parentAgentId}` : n.session);
      if (parent === n.id) parent = n.session;
    }
    parentOf.set(n.id, parent);
  }
  if (subId) { // only this helper and the ones it started; the trail names every helper above it
    const under = id => { for (let x = id, g = 0; x && g < 32; g++) { if (x === subId) return true; x = parentOf.get(x); } return false; };
    for (let i = nodes.length - 1; i >= 0; i--) if (!under(nodes[i].id)) nodes.splice(i, 1);
    const up = [];
    for (let x = subId, g = 0; x && x !== topId && g < 32; g++) { up.unshift({ id: x, title: nameOf.get(x) }); x = parentOf.get(x); }
    trail.push(...up);
  }
  const levelOf = id => { let l = 0, x = id; for (let g = 0; x !== rootId && g < 32; g++) { x = parentOf.get(x); l++; if (!x) break; } return l; };

  const agentOf = (n, st, extra) => {
    const t = n.t, meta = n.meta || {}, sm = n.subMeta || {};
    const model = (t && t.model) || meta.model || sm.model || null;
    const used = t && t.usage ? t.usage.used : 0;
    const ask = pendingAsk(t);
    const lastReport = t ? Math.max(t.lastAssistant, ...[...t.results.values()].slice(-1).map(r => r.ts), 0) : 0;
    let lastPort = null;
    if (t) for (let i = t.order.length - 1; i >= 0; i--) { const u = t.uses.get(t.order[i]); if (u && u.c && u.c.fam) { lastPort = u.c.fam; break; } }
    const retry = t && t.retry && t.retry.until > now ? { attempt: t.retry.attempt, max: t.retry.max, until: t.retry.until } : null;
    return Object.assign({
      id: aid(n.id), parent: n.id === rootId ? undefined : aid(parentOf.get(n.id)), level: n.id === rootId ? 0 : levelOf(n.id),
      kind: n.id === rootId ? 'core' : n.kind,
      name: n.kind === 'session' ? personName(meta) : nameOf.get(n.id),
      callsign: n.kind === 'session' ? callsignOf(personName(meta)) : callsignOfType(sm.agentType),
      title: n.kind === 'session' ? clip(meta.title || personName(meta), 90) : clip(`${sm.agentType || 'agent'} · ${sm.description || ''}`, 90),
      state: st, ask,
      born: n.kind === 'session' ? num(meta.createdAt) || (t && t.first) || null : (t && (t.first || t.birth)) || n.mtime || null,
      lastReport: lastReport || null, gone: null,
      lastPort,
      model, modelTier: modelTier(model),
      effort: (t && t.effort) || effortOf(meta.effort) || null,
      thinking: { live: !!(t && t.lastRowKind === 'assistant' && now - Math.max(t.lastRowTs, t.mtime || 0) < 4000) || busyOf(t, now) === 'think', turnMs: t ? t.thinkMs : 0 },
      replyAt: t ? t.replyAt : null,
      ctx: used ? { used, window: contextWindow(model, [meta.model, sm.model, t && t.hints[0]], Math.max(used, (t && t.peakCtx) || 0)) } : null,
      peakCtx: t ? t.peakCtx : null, compactAt: t ? t.compactAt : null,
      health: { retry, cutAt: t ? t.cutAt : null, refusedAt: t ? t.refusedAt : null, apiErrorAt: t ? t.apiErrorAt : null },
      hooks: t ? { count: t.hooks.count, errors: t.hooks.errors, stopAt: t.hooks.stopAt } : { count: 0, errors: 0, stopAt: null },
    }, extra || {});
  };

  const isWorking = new Map();
  for (const n of nodes) {
    if (n.id === rootId) continue;
    const t = n.t;
    let st, gone = null;
    if (n.kind === 'session') {
      const last = Math.max(num(n.meta.lastActivityAt), t ? t.lastRowTs : 0);
      const quiet = now - last;
      st = quiet < 30_000 || busyOf(t, now) ? 'working' : quiet < 15 * 60_000 ? 'idle' : quiet < 3 * 3600_000 ? 'away' : null;
      if (!st) continue;
      const born = num(n.meta.createdAt);
      if (born && now - born < EVENT_WINDOW) events.push({ id: `sp:${n.id}`, ts: born, type: 'spawn', agent: n.id, text: `started · ${nameOf.get(n.id)}`, dim: `own session, by ${nameOf.get(parentOf.get(n.id)) || 'core'}`, target: { kind: 'agent', id: n.id } });
    } else {
      const sm = n.subMeta, quiet = now - n.mtime;
      const born = t ? t.first || t.birth : n.mtime;
      if (born && now - born < EVENT_WINDOW) {
        events.push({ id: `sp:${n.id}`, ts: born, type: 'spawn', agent: n.id, text: `started · ${clip(sm.description || sm.agentType || 'helper', 60)}`, dim: `${sm.agentType || 'agent'}, by ${nameOf.get(parentOf.get(n.id)) || 'core'}`, target: { kind: 'agent', id: n.id } });
        beads.push({ kind: 'spawn', at: born, tip: clip(`${sm.agentType || 'agent'} · ${sm.description || ''}`, 60) });
      }
      if (sm.finished) {
        const pn = nodeById.get(parentOf.get(n.id));
        const r = pn && pn.t && pn.t.results.get(sm.toolUseId);
        // A helper launched in the background gets its result at once, so the result is the launch. It finished at its own last row.
        const rts = Math.max(r ? r.ts : 0, t && t.lastRowTs ? t.lastRowTs : 0) || n.mtime;
        events.push({ id: `rp:${n.id}`, ts: rts, type: 'report', agent: n.id, text: `reported back · ${clip(sm.description || 'helper', 60)}`, dim: `to ${nameOf.get(parentOf.get(n.id)) || 'core'}`, target: { kind: 'agent', id: n.id } });
        n.finished = true;
        if (now - rts > GONE_KEEP) continue;
        gone = rts; st = 'idle';
      } else st = quiet < 90_000 || busyOf(t, now) ? 'working' : quiet < 15 * 60_000 ? 'idle' : 'away';
    }
    if (t && (t.apiErrorAt || (st !== 'working' && t.lastResultErr))) st = 'failed';
    isWorking.set(n.id, st === 'working');
    const a = agentOf(n, st, { gone, standing: [], plan: [] });
    agents.push(a);
    if (a.ask) events.push({ id: `ask:${n.id}:${a.ask.ts}`, ts: a.ask.ts, type: 'state', agent: n.id, text: `needs you · ${a.ask.text}`, dim: a.name, target: { kind: 'agent', id: n.id } });
  }
  const shown = new Set(['core', ...agents.map(a => a.id)]);

  // ---------- the connectors this session has, and any it called ----------
  const conns = new Map();
  const addConn = (id, name) => { let c = conns.get(id); if (!c) { c = { id, name: ring.HOME[id] ? ring.HOME[id].name : name || ring.pretty(id), tools: new Map(), status: 'ready' }; conns.set(id, c); } return c; };
  const addTool = (c, n, w) => c.tools.set(n, c.tools.get(n) || !!w);
  const addMcp = (key, status) => { const k = ring.connectorOf(serverName(key)), c = addConn(k.id, k.name); if (status && !c.tools.size) c.status = status; return c; };
  for (const n of ring.ALWAYS) addTool(addConn(ring.BUILTIN[n][0]), n, ring.BUILTIN[n][1]);
  addConn('shell');
  const rootFile = findTranscript(root.cliSessionId || root.lastAssistantCliSessionId), given = rootFile ? toolsOf(rootFile) : null, off = isObj(root.enabledMcpTools) ? root.enabledMcpTools : {};
  for (const s of Array.isArray(root.remoteMcpServersConfig) ? root.remoteMcpServersConfig : []) {
    if (!isObj(s) || (!s.name && !s.uuid)) continue;
    const k = ring.connectorOf(String(s.name || s.uuid)), list = (Array.isArray(s.tools) ? s.tools : []).filter(t => isObj(t) && t.name && off[`${s.uuid}:${t.name}`] !== false);
    if (Array.isArray(s.tools) && s.tools.length && !list.length) continue; // every tool of it is switched off
    const c = addConn(k.id, k.name); c.remote = true;
    for (const t of list) addTool(c, String(t.name), !(t.annotations && t.annotations.readOnlyHint));
  }
  if (given && given.seen) {
    for (const full of given.names) {
      const m = /^mcp__(.+?)__(.+)$/.exec(full);
      if (!m) { const b = ring.BUILTIN[full]; if (b) addTool(addConn(b[0]), full, b[1]); continue; }
      if (NOISE_SERVER.test(m[1]) || (isUuid(m[1]) && !mcpInfo.has(m[1]))) continue;
      const info = mcpInfo.get(m[1]);
      if (info && off[`${m[1]}:${m[2]}`] === false) continue;
      addTool(addMcp(m[1]), m[2], info && info.tools.has(m[2]) ? info.tools.get(m[2]) : !(READ_VERB.test(m[2]) || LOOK_MCP.test(m[2])));
    }
    for (const [names, status] of [[given.pending, 'connecting'], [given.failed, 'failed'], [given.auth, 'sign-in']]) for (const n of names) if (!NOISE_SERVER.test(n)) addMcp(n, status);
  } else for (const c of configServers(typeof root.cwd === 'string' ? root.cwd : null)) if (!NOISE_SERVER.test(c.name)) addMcp(c.name);
  for (const n of nodes) if (n.t) for (const id of n.t.order) {
    const u = n.t.uses.get(id), c = u && u.c;
    if (!c || !c.fam) continue;
    const k = addConn(c.fam, c.server); k.status = 'ready';
    addTool(k, c.tool, c.write);
  }
  for (const n of nodes) if (n.t) for (const pin of n.t.pins.values()) addConn(pin.port);
  const ports = assignPorts(conns);

  // ---------- calls and events from every loop ----------
  const calls = [];
  const portUse = new Map(); // port id -> { lastAt, errAt }
  const markPort = (pid, ts, err) => { let u = portUse.get(pid); if (!u) portUse.set(pid, u = { lastAt: 0, errAt: null }); u.lastAt = Math.max(u.lastAt, ts); if (err) u.errAt = Math.max(u.errAt || 0, ts); };
  const pins = new Map(), files = new Map(), tasks = [], marks = [], queued = [], requests = [];
  for (const n of nodes) {
    const t = n.t;
    if (!t) continue;
    const agentId = aid(n.id), visible = shown.has(agentId);
    const quietLoop = now - Math.max(t.lastRowTs, n.mtime || 0);
    for (const id of t.order) {
      const u = t.uses.get(id), c = u && u.c;
      if (!c) continue;
      const r = t.results.get(id);
      const recent = now - u.ts < EVENT_WINDOW;
      if (c.fam) { markPort(c.fam, r ? r.ts : u.ts, r && r.isError && !r.denyKind); }
      if (!recent && !(c.fam && !r)) continue;
      if (r && r.decision && /^user/.test(String(r.decision.source || '')) && recent) {
        const ok = r.decision.decision === 'accept';
        events.push({ id: `ap:${id}`, ts: r.ts, type: 'you', agent: agentId, text: `${ok ? 'approved' : 'denied'} · ${c.tool || u.name}`, dim: String(r.decision.source), target: { kind: 'call', id } });
      } else if (r && r.denyKind === 'person' && recent && !r.decision) {
        events.push({ id: `ap:${id}`, ts: r.ts, type: 'you', agent: agentId, text: `denied · ${c.tool || u.name}`, dim: r.denyText || '', target: { kind: 'call', id } });
      }
      if (c.message) { if (recent) events.push({ id: `ms:${id}`, ts: u.ts, type: 'msg', agent: agentId, text: `→ ${c.to.startsWith('local_') ? (nameOf.get(c.to) || 'a session') : clip(c.to, 40)}`, dim: c.text, target: c.to.startsWith('local_') && shown.has(c.to) ? { kind: 'agent', id: c.to } : null }); continue; }
      if (c.wake) {
        if (u.ts + c.wake * 1000 > now - DAY) beads.push({ kind: 'wake', at: u.ts + c.wake * 1000, tip: `wake-up · ${c.reason}` });
        if (recent) events.push({ id: `wk:${id}`, ts: u.ts, type: 'sched', agent: agentId, text: 'wake-up set', dim: `in ${Math.round(c.wake / 60)} min · ${c.reason}` });
        continue;
      }
      if (c.direct) {
        if (now - u.ts < DIRECT_WINDOW && r && !r.isError && !r.denyKind) {
          const cwd = (n.meta || byId.get(n.session) || {}).cwd;
          const q = requestOf(c, id, u.ts, agentId, cwd);
          // anyone in the tree may move the view or show something; the person's touch still wins in the page
          if (q) requests.push(q);
        }
        continue;
      }
      if (c.hire) { if (recent) events.push({ id: `hr:${id}`, ts: u.ts, type: 'spawn', agent: agentId, text: `proposed a session · ${c.hire}`, dim: '' }); continue; }
      if (c.spawn || c.ask) continue;
      const pid = c.fam, port = ports.get(pid), pname = port ? port.name : pid;
      const st = r ? (r.denyKind ? 'denied' : r.isError ? 'err' : 'ok') : 'live';
      if (st === 'live' && quietLoop > ORPHAN_CALL) continue; // an open call in a long-quiet loop: unknown
      if (visible && (now - u.ts < CALL_WINDOW || st === 'live')) {
        calls.push({ id, agent: agentId, port: pid, tool: c.tool, toolIndex: port && port.index.has(c.tool) ? port.index.get(c.tool) : null, fx: c.fx,
          t0: u.ts, t1: r ? r.ts : null, st, denyKind: r ? r.denyKind : null, label: c.label, diff: r ? r.diff : null, exit: r ? r.exit : null, skill: u.skill || null });
      }
      if (!recent) continue;
      events.push({ id: `c:${id}`, ts: u.ts, type: 'call', agent: agentId, text: `${pname} · ${c.tool}`, dim: c.label, target: { kind: 'call', id } });
      if (r) {
        const secs = `${((r.ts - u.ts) / 1000).toFixed(1)}s`;
        if (r.denyKind) events.push({ id: `r:${id}`, ts: r.ts, type: 'denied', agent: agentId, text: `${pname} · ${c.tool}`, dim: r.denyText || r.denyKind, target: { kind: 'call', id } });
        else events.push({ id: `r:${id}`, ts: r.ts, type: r.isError ? 'error' : 'result', agent: agentId, text: `${pname} · ${c.tool}`,
          dim: [secs, r.diff ? `+${r.diff.add} −${r.diff.rem}` : '', r.exit !== null ? `exit ${r.exit}` : ''].filter(Boolean).join(' · '), target: { kind: 'call', id } });
      }
    }
    for (const tr of t.triggers) if (now - tr.ts < EVENT_WINDOW) {
      events.push({ id: `tg:${agentId}:${tr.ts}`, ts: tr.ts, type: 'trigger', agent: agentId, text: `woke · ${tr.kind.replace(/[-_]/g, ' ')}`, dim: '' });
      if (n.id === rootId) beads.push({ kind: 'trigger', at: tr.ts, tip: `trigger · ${tr.kind.replace(/[-_]/g, ' ')}` });
    }
    for (const x of t.retries) if (now - x.ts < EVENT_WINDOW) {
      const out = x.max && x.attempt >= x.max;
      events.push({ id: `rt:${agentId}:${x.ts}`, ts: x.ts, type: out ? 'error' : 'retry', agent: agentId, text: out ? 'API error · retries out' : `retry ${x.attempt}${x.max ? '/' + x.max : ''}`, dim: out ? '' : `in ${Math.round(x.inMs / 1000)}s`, target: { kind: 'agent', id: agentId } });
    }
    for (const x of t.compacts) if (now - x.ts < EVENT_WINDOW) events.push({ id: `cp:${agentId}:${x.ts}`, ts: x.ts, type: 'compact', agent: agentId, text: 'compacted', dim: [x.pre && x.post ? `${x.pre} → ${x.post} tokens` : '', x.trigger].filter(Boolean).join(' · '), target: { kind: 'agent', id: agentId } });
    for (const x of t.hookRows) if (now - x.ts < EVENT_WINDOW) events.push({ id: `hk:${agentId}:${x.ts}`, ts: x.ts, type: 'hook', agent: agentId, text: x.stop ? 'stop hook · stopped the turn' : `stop hook · ${x.errors} error${x.errors === 1 ? '' : 's'}`, dim: `${x.count} hook${x.count === 1 ? '' : 's'}`, target: { kind: 'agent', id: agentId } });
    for (const x of t.outside) if (now - x.ts < EVENT_WINDOW) events.push({ id: `eo:${agentId}:${x.ts}:${base(x.path)}`, ts: x.ts, type: 'edit-outside', agent: agentId, text: `changed outside · ${base(x.path)}`, dim: x.path, target: { kind: 'file', id: x.path } });
    for (const pin of t.pins.values()) { const k = pin.url, prev = pins.get(k); if (!prev || pin.ts > prev.ts) pins.set(k, pin); }
    for (const f of t.files.values()) {
      const prev = files.get(f.path);
      if (!prev) files.set(f.path, { ...f });
      else { prev.firstAt = Math.min(prev.firstAt || Infinity, f.firstAt || Infinity); if (prev.firstAt === Infinity) prev.firstAt = null; prev.changedAt = Math.max(prev.changedAt || 0, f.changedAt || 0) || null; prev.add += f.add; prev.rem += f.rem; prev.diag = Math.max(prev.diag, f.diag); prev.outsideAt = Math.max(prev.outsideAt || 0, f.outsideAt || 0) || null; }
    }
    // an open task with no end notice for longer than the 3 h away cutoff is unknown (its session likely ended without reporting it): draw nothing
    if (visible) for (const x of t.tasks.values()) { if (x.to == null && now - x.from > STALE_TASK_MS) continue; if (Math.max(x.to || now, x.from) > now - DAY) tasks.push({ label: x.label, from: x.from, to: x.to, failed: x.failed }); }
    if (n.id === rootId) {
      for (const m of t.turns) if (now - m.at < DAY) marks.push({ kind: 'turn', origin: m.origin, at: m.at, label: m.label });
      for (const q of t.queue) if (q.mine && now - q.at < 30 * 60_000) queued.push({ at: q.at });
      for (const at of t.queuedRows) if (now - at < EVENT_WINDOW) events.push({ id: `qu:${at}`, ts: at, type: 'queued', agent: 'core', text: 'message queued', dim: '' });
    }
  }
  for (const pin of pins.values()) {
    if (now - pin.ts < EVENT_WINDOW) events.push(pin.kind === 'pr'
      ? { id: `pr:${pin.url}`, ts: pin.ts, type: 'pr', agent: 'core', text: `PR ${pin.label}`, dim: pin.url, target: { kind: 'port', id: 'github' } }
      : { id: `pb:${pin.url}`, ts: pin.ts, type: 'publish', agent: 'core', text: `published · ${pin.label}`, dim: pin.url, target: { kind: 'port', id: 'artifacts' } });
  }

  // ---------- the core ----------
  const rn = nodeById.get(rootId), rt = rn.t;
  const rootLast = Math.max(subId ? 0 : num(root.lastActivityAt), rt ? rt.lastRowTs : 0, rt ? rt.mtime : 0);
  const helperBusy = [...isWorking.values()].some(Boolean);
  const busy = subId && rn.subMeta.finished ? null : busyOf(rt, now);
  let coreState;
  if (rt && rt.apiErrorAt) coreState = 'failed';
  else if (rt && rt.lastRowKind === 'prompt' && now - rt.lastTyped < 5000) coreState = 'listening';
  else if (busy === 'call') coreState = 'working';
  else if (busy === 'think' || (rt && rt.lastRowKind === 'assistant' && now - rootLast < 4000)) coreState = 'thinking';
  else if (helperBusy && now - rootLast >= 4000) coreState = 'waiting';
  else coreState = 'idle';
  const items = rt ? rt.planItems : [];
  const allDone = items.length && items.every(s => s === 'completed');
  const core = agentOf(rn, coreState, {
    standing: rt ? [...rt.standing.values()] : [],
    plan: allDone && coreState === 'idle' && now - rootLast > 120_000 ? [] : items.slice(),
  });
  delete core.parent;
  if (core.ask) events.push({ id: `ask:core:${core.ask.ts}`, ts: core.ask.ts, type: 'state', agent: 'core', text: `needs you · ${core.ask.text}`, dim: core.name, target: { kind: 'agent', id: 'core' } });

  // ---------- mode ----------
  const permissionMode = (rt && rt.permissionMode) || root.permissionMode || null;
  const mode = permissionMode === 'plan' ? 'plan' : 'live';
  const modeSpans = [];
  for (const m of rt ? rt.modes : []) {
    const md = m.mode === 'plan' ? 'plan' : 'live', last = modeSpans[modeSpans.length - 1];
    if (last && last.mode === md) continue;
    if (last) last.to = m.at;
    modeSpans.push({ mode: md, from: m.at, to: null });
    if (last && now - m.at < EVENT_WINDOW) events.push({ id: `md:${m.at}`, ts: m.at, type: 'mode', agent: 'core', text: md === 'plan' ? 'plan mode' : 'live', dim: m.mode });
  }

  // ---------- view requests from the sessions above this orb ----------
  for (const c of trail.slice(0, -1)) {
    const m = byId.get(c.id), file = m && findTranscript(m.cliSessionId || m.lastAssistantCliSessionId), t = file ? parseTranscript(file) : null;
    if (!t) continue;
    for (const id of t.order.slice(-300)) {
      const u = t.uses.get(id), cc = u && u.c, r = t.results.get(id);
      if (!cc || cc.direct !== 'view' || now - u.ts > DIRECT_WINDOW || !r || r.isError || r.denyKind) continue;
      const q = requestOf(cc, id, u.ts, 'above', m.cwd);
      if (q) requests.push(q);
    }
  }

  // ---------- shown images settle at the tool that made them (else Files), as a pin that can be tapped to show again ----------
  for (const q of requests) {
    if (q.kind !== 'show') continue;
    q.port = q.from && ports.has(q.from) ? q.from : ports.has('files') ? 'files' : null;
    const url = '/api/shown/' + q.images[0];
    if (q.port) pins.set(url, { port: q.port, kind: 'image', label: q.title, url, ts: q.ts });
  }

  // ---------- fork ----------
  let fork = null;
  if (rt && rt.fork) {
    const fm = byCli.get(rt.fork.cliId);
    if (fm && fm.sessionId !== rootId && !hidden.has(fm.sessionId)) fork = { from: fm.sessionId, fromTitle: fm.title || personName(fm), at: rt.fork.at, via: rt.fork.via };
  }

  // ---------- ports out ----------
  const portList = [...ports.values()].map(p => {
    const u = portUse.get(p.id);
    const out = { id: p.id, name: p.name, sector: p.sector, ring: p.ring, angle: p.angle, half: p.half, icon: p.icon, status: p.status, gate: p.gate, tools: p.tools,
      used: !!u, lastAt: u ? u.lastAt : null, errAt: u ? u.errAt : null,
      pins: [...pins.values()].filter(x => x.port === p.id).sort((a, b) => a.ts - b.ts).map(x => ({ kind: x.kind, label: x.label, url: x.url, ts: x.ts })), files: [] };
    if (p.id === 'files') out.files = [...files.values()].filter(f => f.changedAt).sort((a, b) => (a.firstAt || a.changedAt) - (b.firstAt || b.changedAt)).slice(-30)
      .map(f => ({ path: relPath(f.path, root.cwd), changedAt: f.changedAt, add: f.add, rem: f.rem, diag: f.diag, outsideAt: f.outsideAt }));
    return out;
  });

  events.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
  calls.sort((a, b) => a.t0 - b.t0);
  for (const e of events) { e.agent = aid(e.agent); if (e.target && e.target.kind === 'agent') e.target.id = aid(e.target.id); if (e.target === undefined) e.target = null; }
  return {
    v: 1, now,
    root: rootId, title: subId ? nameOf.get(subId) : root.title || personName(root), trail, roots,
    mode, permissionMode,
    watched: !!(rt && rt.bridgeAt && now - rootLast < 15 * 60_000),
    fork,
    header: rt && rt.cost ? rt.cost : null,
    core, agents,
    ports: portList,
    calls: calls.slice(-400),
    time: { marks: marks.slice(-300), beads: beads.filter(b => Math.abs(now - b.at) < DAY).sort((a, b) => a.at - b.at).slice(-60), modeSpans: modeSpans.filter(s => !s.to || now - s.to < DAY), tasks: tasks.sort((a, b) => a.from - b.from).slice(-40), queued },
    events: events.slice(-400),
    requests: requests.sort((a, b) => a.ts - b.ts).slice(-20),
  };
}
// A shown image must be a real image file of a sensible size, in the folder the session works in or Claude's temp folders, never in a hidden folder.
function imageOk(p, cwd) {
  try {
    if (typeof p !== 'string' || !IMAGE_EXT.test(p)) return null;
    const abs = path.resolve(typeof cwd === 'string' && cwd ? cwd : HOME, p.replace(/^~(?=\/)/, HOME));
    const real = fs.realpathSync(abs), st = fs.statSync(real);
    if (!st.isFile() || st.size > IMAGE_MAX || st.size === 0) return null;
    if (real.split(path.sep).some(x => x.startsWith('.') && x.length > 1)) return null;
    const tmp = /^\/(private\/)?tmp\/claude-/.test(real) || real.startsWith(path.join(os.tmpdir(), 'claude-'));
    const under = typeof cwd === 'string' && cwd && (real === cwd || real.startsWith(fs.realpathSync(cwd) + path.sep));
    if (!tmp && !under) return null;
    const id = crypto.createHash('sha1').update(real + ':' + st.mtimeMs).digest('hex').slice(0, 16);
    if (SHOWN.size > 200) SHOWN.delete(SHOWN.keys().next().value);
    SHOWN.set(id, real);
    return id;
  } catch { return null; }
}
function requestOf(c, id, ts, agentId, cwd) {
  const x = c.input || {};
  if (c.direct === 'view') {
    const d = String(x.do || '').toLowerCase();
    if (!VIEW_DO.has(d)) return null;
    const out = { id, ts, agent: agentId, kind: 'view', do: d };
    if (d === 'dive' && typeof x.target === 'string') out.target = clip(x.target, 80);
    if (d === 'layers') { out.on = (Array.isArray(x.on) ? x.on : []).filter(k => LAYER_KEYS.has(k)); out.off = (Array.isArray(x.off) ? x.off : []).filter(k => LAYER_KEYS.has(k)); }
    if (d === 'log') out.open = x.open !== false;
    return out;
  }
  if (c.direct === 'show' && (x.kind === 'image' || x.kind == null)) {
    const paths = Array.isArray(x.paths) ? x.paths : [x.path];
    const imgs = paths.map(p => imageOk(p, cwd)).filter(Boolean).slice(0, 4);
    if (!imgs.length) return null;
    return { id, ts, agent: agentId, kind: 'show', what: 'image', images: imgs, title: clip(typeof x.title === 'string' && x.title ? x.title : base(String(paths[0] || '')), 60), from: typeof x.from === 'string' ? ring.slug(x.from) : null, seconds: Number.isFinite(+x.seconds) && +x.seconds > 0 ? Math.min(120, Math.max(3, Math.round(+x.seconds))) : null, size: ['small', 'normal', 'full'].includes(x.size) ? x.size : null, sent: !!c.sent };
  }
  return null;
}
function relPath(fp, cwd) { if (typeof cwd === 'string' && cwd && fp.startsWith(cwd + path.sep)) return fp.slice(cwd.length + 1); return fp; }

// ---------- http ----------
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
// ---------- http ----------
// Every answer, whatever its status: no outside origins, no sniffing, no referrer. The page is inline script and style plus /public/icons.js.
const SECURITY = {
  'content-security-policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};
// The only files that are ever served, by their exact path. A request path is looked up here and never turned into a file name.
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/public/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/public/icons.js': ['icons.js', 'text/javascript; charset=utf-8'],
};
const MAX_URL = 8192;
const IMAGES_LAN = process.env.ORB_IMAGES_LAN === '1';
const isLoopback = a => typeof a === 'string' && /^(127\.|::1$|::ffff:127\.)/.test(a);
function send(res, code, type, body) {
  try { res.writeHead(code, { ...SECURITY, 'content-type': type, 'cache-control': 'no-store' }); res.end(body); } catch { /* the client went away */ }
}
function sendFile(res, name, type) {
  fs.readFile(path.join(PUBLIC, name), (err, body) => err ? send(res, 404, 'text/plain', 'Not found') : send(res, 200, type, body));
}
function handler(req, res) {
  try {
    if (req && typeof req.on === 'function') req.on('error', () => {});
    if (res && typeof res.on === 'function') res.on('error', () => {});
    // DNS-rebinding guard: answer only requests addressed to this Mac.
    if (!allowedHost(req.headers && req.headers.host)) return send(res, 403, 'text/plain', 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', '');
    const raw = String(req.url);
    if (raw.length > MAX_URL) return send(res, 414, 'text/plain', 'Too long');
    let url; try { url = new URL(raw, 'http://localhost'); } catch { return send(res, 400, 'text/plain', 'Bad request'); }
    if (url.pathname === '/api/state') {
      let body;
      try { body = JSON.stringify(state(url.searchParams.get('root'))); }
      catch (e) {
        console.error('ollo state failed:', e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : 'error');
        return send(res, 500, 'text/plain', 'Could not build the orb state; see the server console.');
      }
      return send(res, 200, 'application/json', body);
    }
    const sm = /^\/api\/shown\/([0-9a-f]{16})$/.exec(url.pathname);
    if (sm) {
      const fp = SHOWN.get(sm[1]);
      if (!fp) return send(res, 404, 'text/plain', 'Not found');
      if (!IMAGES_LAN && !isLoopback(req.socket && req.socket.remoteAddress)) return send(res, 403, 'text/plain', 'Shown images stay on this Mac');
      const ext = path.extname(fp).slice(1).toLowerCase(), type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext];
      return fs.readFile(fp, (err, body) => err ? send(res, 404, 'text/plain', 'Not found') : send(res, 200, type, body));
    }
    const file = Object.prototype.hasOwnProperty.call(FILES, url.pathname) ? FILES[url.pathname] : null;
    if (file) return sendFile(res, file[0], file[1]);
    send(res, 404, 'text/plain', 'Not found');
  } catch (e) {
    console.error('ollo request failed:', e && e.message ? String(e.message).slice(0, 120) : 'error');
    send(res, 500, 'text/plain', 'Error');
  }
}

function serve() {
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, handler);
  server.headersTimeout = 10_000; server.requestTimeout = 15_000; server.keepAliveTimeout = 5_000;
  server.on('clientError', (err, socket) => { try { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else socket.destroy(); } catch { try { socket.destroy(); } catch {} } });
  server.on('error', e => { console.error('ollo server error:', e && e.code ? e.code : 'error'); if (e && e.code === 'EADDRINUSE') process.exit(1); });
  // Nothing a request can do may end the process: log one short line and carry on.
  process.on('uncaughtException', e => console.error('ollo kept running after:', e && e.message ? String(e.message).slice(0, 120) : 'error'));
  process.on('unhandledRejection', e => console.error('ollo kept running after a rejected promise:', e && e.message ? String(e.message).slice(0, 120) : 'error'));
  server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(`Ollo on http://localhost:${PORT}`);
    if (LAN) {
      const ip = lanIPs()[0];
      console.log(ip ? `Ollo on the network: http://${ip}:${PORT}` : 'Ollo on the network: no LAN address found');
      console.log('The network link shows session titles, tool names, file names and message text to anyone on the same Wi-Fi, so use ORB_LAN=0 on shared or public networks.');
    }
  });
  return server;
}
if (require.main === module) serve();

module.exports = { callsignOf, callsignOfType, state, classify, applyPlan, allowedHost, lanIPs, parseTranscript, newParse, feed, assignPorts, contextWindow, modelTier, redact, handler, toolsOf, CONTEXT_WINDOWS };
