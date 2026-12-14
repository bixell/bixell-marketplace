'use strict';
// The ring: which connectors a session has, what each one is, where it sits and how it looks.
// Nothing here is a list of what you use. It starts from the tools the session was really given and the calls it really made;
// the tables below only recognise meanings (a calendar, a shell, a git command) so places and icons make sense.

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'connector';
const pretty = s => { const t = String(s || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim(); return t === t.toLowerCase() ? t.charAt(0).toUpperCase() + t.slice(1) : t; };

// ---------- what Claude Code brings itself ----------
const HOME = {
  files: { name: 'Files', sector: 'local', ring: 'mac' },
  shell: { name: 'Scripts and shell', sector: 'local', ring: 'mac' },
  build: { name: 'Build and test', sector: 'local', ring: 'mac' },
  ios: { name: 'iOS and Simulator', sector: 'local', ring: 'mac' },
  schedules: { name: 'Schedules', sector: 'local', ring: 'mac' },
  github: { name: 'Git and GitHub', sector: 'shared', ring: 'world' },
  cloud: { name: 'Cloud and deploy', sector: 'shared', ring: 'world' },
  web: { name: 'Web', sector: 'seeing' },
  browser: { name: 'Browser', sector: 'seeing' },
  chrome: { name: 'Chrome', sector: 'seeing' },
  devtools: { name: 'Chrome DevTools', sector: 'seeing' },
  computer: { name: 'Your Mac', sector: 'seeing', ring: 'mac' },
  artifacts: { name: 'Artifacts', sector: 'seeing' },
};
// Tools every Claude Code session has: read-only or not.
const BUILTIN = {
  Read: ['files', false], Glob: ['files', false], Grep: ['files', false], LSP: ['files', false],
  Edit: ['files', true], Write: ['files', true], MultiEdit: ['files', true], NotebookEdit: ['files', true],
  WebFetch: ['web', false], WebSearch: ['web', false], Monitor: ['shell', false],
  Artifact: ['artifacts', true], ArtifactData: ['artifacts', true], ArtifactComments: ['artifacts', true], ArtifactCheck: ['artifacts', false],
  CronCreate: ['schedules', true], CronDelete: ['schedules', true], CronList: ['schedules', false], RemoteTrigger: ['schedules', true],
};
const ALWAYS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'WebFetch', 'WebSearch'];
// Servers that are part of Claude itself, under the name a person would use.
const ALIAS = { 'claude-browser': 'browser', 'claude-in-chrome': 'chrome', 'chrome-devtools': 'devtools', 'computer-use': 'computer', 'control-your-mac': 'computer',
  'claude-code-ios-simulator': 'ios', 'claude-artifacts': 'artifacts', 'scheduled-tasks': 'schedules', terminal: 'shell', filesystem: 'files', github: 'github', git: 'github', gitlab: 'github' };

// A connector's identity from its name: { id, name }.
function connectorOf(name) {
  const s = slug(String(name).replace(/^plugin[_:]/, '')), known = ALIAS[s];
  if (known) return { id: known, name: HOME[known].name };
  return { id: HOME[s] ? 'mcp-' + s : s, name: pretty(name) };
}

// ---------- the shell: what a command is for ----------
const SKIP = /^(cd|export|set|unset|source|\.|echo|printf|true|false|sleep|wait|exit|pushd|popd|trap|read|local|return|test|\[|\[\[|:|done|fi|esac|else|break|continue|command|type|kill|pkill|lsof|\}|\))$/;
const FILE_READ = /^(ls|cat|head|tail|grep|egrep|rg|ag|find|fd|wc|jq|yq|awk|sort|uniq|diff|cmp|tree|stat|file|du|df|less|which|pwd|date|column|cut|tr|basename|dirname|realpath|shasum|md5|strings|xxd|plutil|sips)$/;
const FILE_WRITE = /^(cp|mv|rm|mkdir|rmdir|touch|chmod|ln|tee|sed|perl|zip|unzip|tar|rsync|patch|truncate|ditto)$/;
const IOS = /^(xcodebuild|xcrun|xcodegen|simctl|devicectl|xcode-select|xcbeautify|pod|fastlane|agvtool|codesign|altool|notarytool|swift|swiftlint)$/;
const CLOUD = /^(firebase|gcloud|gsutil|bq|az|aws|wrangler|vercel|netlify|kubectl|helm|terraform|pulumi|flyctl|fly|heroku|docker|docker-compose|stripe|shopify|supabase|railway|ssh|scp)$/;
const BUILD = /^(npm|pnpm|yarn|bun|npx|bunx|vitest|jest|mocha|pytest|tsc|vite|esbuild|webpack|eslint|prettier|ruff|mypy|make|cmake|cargo|go|dotnet|mvn|gradle|gradlew|brew|pip|pip3|uv|poetry|bundle|rake|playwright)$/;
const SCRIPT = /^(python|python3|node|deno|ruby|osascript|bash|sh|zsh|php|lua|sqlite3|psql|ffmpeg|open|claude|launchctl|defaults|crontab|tmux|screen|say|pbcopy|pbpaste|afplay|system_profiler|sw_vers|mount|hdiutil|diskutil)$/;
const GIT_LOOK = /^(status|log|diff|show|branch|fetch|blame|remote|rev-parse|ls-files|ls-tree|ls-remote|describe|config|shortlog|reflog|cat-file|rev-list|grep|merge-base|for-each-ref|check-ignore|worktree)$/;
const GH_LOOK = /^(view|list|checks|status|diff|watch|download|search)$/;
const CLOUD_SHIP = /\b(deploy|publish|push|apply|upgrade|rollout|promote|release|create|update|delete|set|add|submit)\b/;
// When one command does several things, it counts as the most consequential.
const RANK = { cloud: 9, ios: 8, gitw: 7, build: 6, github: 5, web: 4, shell: 3, filew: 2, files: 1 };

// A shell command with its data taken out, so only commands and their plain words are left. Quoted text becomes '' or "", heredoc
// bodies and comments go, redirects go (a redirect that writes a file leaves WRITE where it was), and $( ) and backticks become
// separate steps. It reads the quotes the way a shell does, one pass from the left, so an apostrophe inside "double quotes" or a
// comment opens nothing and cannot swallow the commands after it.
const WRITE = '\u0001';
const NO_FILE = /^\/dev\/(null|stderr|stdout|tty|fd\/\d+)$/;
function scrub(cmd) {
  const s = String(cmd || '').slice(0, 100000), heredocs = [];
  let i = 0;
  const word = () => {                                  // the word after a redirect, without its quotes
    let w = '';
    while (i < s.length && /[ \t]/.test(s[i])) i++;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (/[\s;|&()<>]/.test(ch)) break;
      if (ch === '\\') { w += s[++i] || ''; continue; }
      if (ch === "'") { const j = s.indexOf("'", i + 1); w += s.slice(i + 1, j < 0 ? s.length : j); i = j < 0 ? s.length : j; continue; }
      if (ch === '"') { for (i++; i < s.length && s[i] !== '"'; i++) w += s[i] === '\\' ? s[++i] || '' : s[i]; continue; }
      w += ch;
    }
    return w;
  };
  const bodies = () => {                                // at a newline: skip the heredoc bodies that were announced on this line
    while (heredocs.length) {
      const h = heredocs.shift();
      while (i < s.length) {
        let e = s.indexOf('\n', i); if (e < 0) e = s.length;
        const line = s.slice(i, e), t = line.trimStart();
        if (t === h || (t.startsWith(h) && /^[\s)]/.test(t.slice(h.length)))) { i = t === h ? e + 1 : i + line.length - t.length + h.length; break; }
        i = e + 1;
      }
    }
  };
  const run = inParen => {
    let o = '', depth = 0;
    while (i < s.length) {
      const ch = s[i], nx = s[i + 1];
      if (ch === '\\') { if (nx === '\n') { o += ' '; i += 2; } else { o += ch + (nx || ''); i += 2; } }
      else if (ch === "'") { const j = s.indexOf("'", i + 1); i = j < 0 ? s.length : j + 1; o += "''"; }
      else if (ch === '"') {
        o += '""'; i++;
        while (i < s.length && s[i] !== '"') {
          if (s[i] === '\\') i += 2;
          else if (s[i] === '$' && s[i + 1] === '(') { i += 2; o += ' ; ' + run(true) + ' ; '; }
          else i++;
        }
        i++;
      }
      else if (ch === '$' && nx === '(') { i += 2; o += ' ; ' + run(true) + ' ; '; }
      else if ((ch === '<' || ch === '>') && nx === '(') { i += 2; o += ' ; ' + run(true) + ' ; '; }
      else if (ch === '`') { o += ' ; '; i++; }
      else if (ch === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]))) { while (i < s.length && s[i] !== '\n') i++; }
      else if (ch === '(') { depth++; o += ch; i++; }
      else if (ch === ')') { i++; if (depth > 0) { depth--; o += ')'; } else if (inParen) return o; else o += ')'; }
      else if (ch === '<' && s.startsWith('<<<', i)) { o += '<<<'; i += 3; }
      else if (ch === '<' && nx === '<') {
        const m = /^<<-?[ \t]*(?:'([^']*)'|"([^"]*)"|\\?(\w+))/.exec(s.slice(i, i + 200));
        if (m) { heredocs.push(m[1] ?? m[2] ?? m[3]); i += m[0].length; o += ' '; } else { o += '<<'; i += 2; }
      }
      else if (ch === '>' || (ch === '&' && nx === '>')) {
        const dup = /^>&(\d+|-)-?/.exec(s.slice(i, i + 24));
        o = o.replace(/(^|\s)\d+$/, '$1');                // the 2 of 2>
        if (dup) { i += dup[0].length; o += ' '; continue; }
        i += ch === '&' ? 1 : 0;
        i++; if (s[i] === '>') i++; else if (s[i] === '|' || s[i] === '&') i++;
        const to = word();
        o += to && !NO_FILE.test(to) ? ` ${WRITE} ` : ' ';
      }
      else if (ch === '\n') { o += '\n'; i++; bodies(); }
      else { o += ch; i++; }
    }
    return o;
  };
  return run(false);
}

function stepOf(raw) {
  let w = raw.trim().replace(/^[({!\s]+/, '').replace(/^(?:(?:do|then|if|while|until|else|time|sudo|nohup|exec|env|timeout\s+\S+|\w+=\S*)\s+)+/, '').split(/\s+/);
  if (/[$="'<>]/.test(w[0] || '')) return null; // a variable or a stray piece of syntax, not a command
  let c = (w[0] || '').replace(/^.*\//, ''); const arg = w.slice(1);
  const first = () => arg.find(a => a && !a.startsWith('-') && !/^["'$]/.test(a)) || '';
  if (!c || SKIP.test(c) || /^(for|case|select|function)$/.test(c)) return null;
  if (c === 'git') { let i = 0; while (i < arg.length && (arg[i].startsWith('-') || /^(-C|-c)$/.test(arg[i - 1] || ''))) i++; const sub = /^[a-z][\w-]*$/.test(arg[i] || '') ? arg[i] : 'command', look = GIT_LOOK.test(sub); return { fam: 'github', rank: look ? RANK.github : RANK.gitw, tool: `git ${sub}`, write: !look, fx: look ? 'look' : sub === 'push' ? 'shared' : 'make' }; }
  if (c === 'gh') { const p = arg.filter(a => /^[a-z][\w-]*$/.test(a)), a = p[0] || 'command', b = a === 'api' ? '' : p[1] || '', look = a === 'api' ? !/(-X|--method)\s+(POST|PATCH|PUT|DELETE)|\s-f\s|\s-F\s/.test(raw) : GH_LOOK.test(b) || a === 'auth' || a === 'search'; return { fam: 'github', rank: look ? RANK.github : RANK.gitw, tool: (b ? `${a} ${b}` : `gh ${a}`), write: !look, fx: look ? 'look' : 'shared' }; }
  if (IOS.test(c)) { const sub = c === 'xcrun' ? first() || 'xcrun' : c, look = /\b(list|info|details|-showBuildSettings|-showdestinations|-list|-version|screenshot)\b/.test(raw); return { fam: 'ios', rank: RANK.ios, tool: sub, write: !/^(xcode-select|swiftlint)$/.test(sub), fx: look ? 'look' : 'make' }; }
  if (CLOUD.test(c)) { const ship = CLOUD_SHIP.test(raw); return { fam: 'cloud', rank: RANK.cloud, tool: c, write: true, fx: ship ? 'shared' : 'look' }; }
  if (BUILD.test(c) || (c === 'node' && /--test\b/.test(raw)) || (/^python3?$/.test(c) && /-m\s+(pytest|unittest|pip)\b/.test(raw))) {
    const f = first(), run = arg[arg.indexOf('run') + 1]; let tool = c;
    if (/^(npm|pnpm|yarn|bun)$/.test(c)) tool = f === 'run' && run ? `${c} ${run}` : f ? `${c} ${f}` : c;
    else if (/^(npx|bunx|uv|go|cargo|dotnet|brew|make)$/.test(c) && f) tool = `${c} ${f}`;
    else if (c === 'node' || /^python/.test(c)) tool = 'tests';
    return { fam: 'build', rank: RANK.build, tool: tool.slice(0, 40), write: true, fx: /\bpublish\b/.test(raw) ? 'shared' : 'make' };
  }
  if (c === 'curl' || c === 'wget') return { fam: 'web', rank: RANK.web, tool: c, write: false, fx: /\s(-X|--request)\s+(POST|PUT|PATCH|DELETE)|\s(-d|--data\S*|-F)\s/.test(raw) ? 'shared' : 'look' };
  if (FILE_READ.test(c) || (c === 'sed' && /\s-n\b/.test(raw))) return { fam: 'files', rank: RANK.files, tool: c, write: false, fx: 'look' };
  if (FILE_WRITE.test(c)) return { fam: 'files', rank: RANK.filew, tool: c, write: true, fx: 'make' };
  if (SCRIPT.test(c)) return { fam: 'shell', rank: RANK.shell, tool: c.replace(/^python3$/, 'python'), write: true, fx: 'make' };
  if (/^\.?\.?\/|^~\//.test(w[0]) && /\.(sh|py|js|mjs|rb|ts)$/.test(c)) return { fam: 'shell', rank: RANK.shell, tool: 'script', write: true, fx: 'make' };
  return { fam: 'shell', rank: 0, tool: 'Bash', write: true, fx: 'make' }; // something we do not recognise: says so, and never outranks what we do
}
// The whole command: { fam, tool, write, fx }. fx is 'look' only when nothing in it changes anything.
function shellUse(cmd) {
  const steps = [];
  for (const part of scrub(cmd).split(/&&|\|\||[;\n|&]/)) {
    const writes = part.includes(WRITE), st = stepOf(part.split(WRITE).join(' '));
    if (st && writes && st.fam === 'files' && st.fx === 'look') steps.push({ ...st, rank: RANK.filew, write: true, fx: 'make' }); // cat > file, grep > file: a change
    else { if (st) steps.push(st); if (writes) steps.push({ fam: 'shell', rank: 0, tool: 'Bash', write: true, fx: 'make' }); } // a redirect to a file changes something, whatever else the command is
  }
  if (!steps.length) return { fam: 'shell', tool: 'Bash', write: true, fx: 'make' };
  const top = steps.reduce((a, b) => b.rank > a.rank || (b.rank === a.rank && b.rank === RANK.gitw) ? b : a); // add, commit, push: the last one is the point
  const fx = steps.some(s => s.fx === 'shared') ? 'shared' : steps.some(s => s.fx === 'make') ? 'make' : 'look';
  return { fam: top.fam, tool: top.tool, write: top.write, fx };
}

// ---------- which side of the orb ----------
// people at the top, shared systems on the right, local work at the bottom, seeing and reading on the left
const TO_PEOPLE = /(^|_)send_(message|email|mail|invite|reply|text|sms|dm)|(^|_)(send|reply|forward)$|(post|schedule)_message|respond_to_event|create_event/i;
const SEES = /browser|\bweb\b|search|screen|vision|camera|reader|\bdocs?\b|wiki|knowledge|news|chart|visuali[sz]e/i;
const LOCAL = /filesystem|terminal|local|simulator|xcode|editor|obsidian|notes/i;
const SERVICE = /\bmcp\b.*(cloud|remote)|https?|\bapi\b|\bweb\b|browser/i;
const PEOPLE = /slack|mail|outlook|teams|discord|telegram|whatsapp|messages|calendar|zoom|intercom|twilio|contacts/i;
function sectorOf(p) {
  if (HOME[p.id]) return HOME[p.id].sector;
  const names = p.tools.map(t => t.name);
  if (PEOPLE.test(p.name) || names.some(n => TO_PEOPLE.test(n))) return 'people';
  if (LOCAL.test(p.name)) return 'local';
  if (SEES.test(p.name)) return 'seeing';
  return p.tools.some(t => t.write) || !p.tools.length ? 'shared' : 'seeing';
}

// ---------- which ring ----------
// Two rings. The inner one is this Mac: files, commands, builds, the simulator, and servers that only run here. The outer one is the world: whatever a call reaches
// that other people or other computers hold. A connector the account provides (remote) is outside by definition; one started on this Mac is inside unless its name
// says it is a window onto a service somewhere else.
const DRAWS = new Set(['pie', 'chart', 'trend', 'gauge', 'diagram', 'image', 'note', 'camera', 'play']);
function ringOf(p) {
  if (HOME[p.id]) return HOME[p.id].ring || 'world';
  if (p.remote) return 'world';
  if (LOCAL.test(p.name)) return 'mac';
  if (PEOPLE.test(p.name) || SERVICE.test(p.name)) return 'world';
  const i = iconOf(p);
  return i.from === 'name' && !DRAWS.has(i.icon) ? 'world' : 'mac';
}

// ---------- icons ----------
// [icons, what the connector may be called, what its tools may be about]. The drawings are in public/icons.js.
// The first icon is the usual one. The others mean the same thing and are used when a connector in the session already has the first.
const ICONS = [
  ['branch', /\bgit(hub|lab)?\b|bitbucket/i, /pull_request|commit|repo/i],
  ['channel bubble', /slack/i],
  ['send mail', /newsletter|flodesk|mailchimp|klaviyo|sendgrid|resend/i, /subscriber|campaign/i],
  ['mail send', /mail|outlook|inbox/i, /mail|inbox/i],
  ['ticket calendar', /eventbrite|ticketmaster|\btickets?\b|jira|atlassian/i, /ticket|attendee/i],
  ['calendar', /calendar|\bevents?\b|calendly/i, /calendar|_event/i],
  ['checklist ticket', /linear|asana|trello|monday|clickup|todo|reminders|\btasks?\b|testrail/i, /sprint|board|assignee|_task/i],
  ['grid checklist', /sheet|excel|airtable/i, /spreadsheet|_values|_rows?\b/i],
  ['slides', /slide|presentation|keynote/i, /slide|presentation/i],
  ['folder box', /drive|dropbox|\bbox\b|onedrive|storage/i, /folder|shared_drive|copy_file/i],
  ['notebook doc book', /claude docs|notion|obsidian|evernote|\bnotes?\b/i],
  ['book notebook doc', /confluence|wiki|knowledge|context7|gitbook|library/i],
  ['doc notebook book', /\bdocs?\b|document|\bword\b/i, /_doc\b|document|page_content/i],
  ['diagram', /miro|lucid|mermaid|diagram|whiteboard|excalidraw|zapier|\bn8n\b|workflow/i, /diagram|workflow/i],
  ['nib pencil image', /canva|figma|design|sketch|framer/i, /design|brand|template/i],
  ['trade trend', /robinhood|trading|stocks?|broker|invest|coinbase|alpaca/i, /order|portfolio|quote|position|ticker/i],
  ['coin', /stripe|paypal|payment|billing|quickbooks|invoice|\bbank/i, /payment|invoice|refund|charge|balance/i],
  ['bag box', /shopify|store|commerce|\bshop\b/i, /product|cart|checkout/i],
  ['note', /music|spotify|logic|midi|audio|sound/i, /track|song|midi|playlist/i],
  ['image', /image|photo|picture/i, /image|photo/i],
  ['camera play', /zoom|\bmeet\b|webex|facetime/i, /meeting|recording/i],
  ['play camera', /video|youtube|loom|film/i, /video|clip/i],
  ['pie chart gauge trend', /visuali[sz]e/i],
  ['trend gauge chart pie', /analytics|datadog|amplitude|mixpanel|posthog|metrics/i],
  ['gauge trend chart pie', /grafana|monitor|sentry|status|performance/i],
  ['chart pie trend gauge', /chart|metabase|tableau|looker|easel/i, /chart|metric|dashboard|widget/i],
  ['cylinder', /database|postgres|mysql|sqlite|mongo|firestore|supabase|redis|bigquery|snowflake|prisma|\bneon\b/i, /query|table|collection|schema|sql/i],
  ['cloud', /cloud|aws|azure|gcp|vercel|netlify|firebase/i, /deploy|bucket|instance/i],
  ['headset', /servicenow|zendesk|intercom|freshdesk|support|help ?desk/i],
  ['bell', /pagerduty|alert|notif|opsgenie|pushover/i, /alert|incident/i],
  ['news', /magazine|socialite|blog|\bcms\b|ghost|wordpress|medium|substack/i, /issue|article|publish|post/i],
  ['pin', /\bmaps?\b|location|places|uber/i, /location|route|place/i],
  ['case pin', /travel|airbnb|booking|expedia|flight|hotel|linkedin|\bjobs?\b/i, /flight|booking|itinerary/i],
  ['box', /shipping|shipstation|fedex|parcel|docker|registry|packages?\b/i, /shipment|parcel|package/i],
  ['heart', /health|fitness|fitbit|strava|oura|whoop/i, /workout|sleep|heart/i],
  ['person', /contacts|\bcrm\b|hubspot|salesforce|people|\bhr\b/i, /contact|person|lead|user/i],
  ['key shield', /secret|vault|password|\bauth/i, /secret|credential|token/i],
  ['shield key', /security|snyk|okta/i, /vulnerab|finding/i],
  ['home', /home|\bhue\b|sonos|nest/i, /light|thermostat|device/i],
  ['spark', /openai|chatgpt|gemini|hugging|replicate|\bai\b|\bllms?\b/i, /prompt|completion/i],
  ['bubble', /teams|discord|telegram|whatsapp|chat|message/i, /message|channel|thread/i],
  ['search', /search|perplexity|exa|brave/i, /search/i],
  ['gear', /settings|config/i, /setting|config/i],
].map(([icons, name, tools]) => [icons.split(' '), name, tools]);
const HOME_ICON = { files: 'files', shell: 'terminal', build: 'wrench', ios: 'phone', schedules: 'clock', github: 'branch', cloud: 'cloud', web: 'globe', browser: 'window', chrome: 'cursor', devtools: 'brackets', computer: 'laptop', artifacts: 'page' };
// { icon, from }: from says why (home, name, tools or letter). taken holds the icons other connectors in this session already have.
function iconOf(p, taken = new Set()) {
  if (HOME_ICON[p.id]) return { icon: HOME_ICON[p.id], from: 'home' };
  const free = r => r && r[0].find(i => !taken.has(i));
  const byName = free(ICONS.find(([, n]) => n.test(p.name)));
  if (byName) return { icon: byName, from: 'name' };
  let best = null, votes = 0;
  for (const r of ICONS) { const v = r[2] ? p.tools.filter(x => r[2].test(x.name)).length : 0; if (v > votes) { best = r; votes = v; } }
  const byTools = votes >= Math.max(2, p.tools.length * .3) && free(best);
  if (byTools) return { icon: byTools, from: 'tools' };
  const ch = [...p.name.toUpperCase()].filter(c => /[A-Z0-9]/.test(c));
  return { icon: ch.find(c => !taken.has(c)) || ch[0] || 'plug', from: 'letter' };
}
// Gives every connector in a session its icon, no two alike: Claude's own first, then those known by name, by their tools, and by letter.
function giveIcons(list) {
  const RANK_OF = { home: 0, name: 1, tools: 2, letter: 3 }, taken = new Set();
  const first = list.map(p => { const i = iconOf(p); return { p, rank: RANK_OF[i.from] }; }).sort((a, b) => a.rank - b.rank || (a.p.id < b.p.id ? -1 : 1));
  for (const { p } of first) { p.icon = iconOf(p, taken).icon; taken.add(p.icon); }
  return list;
}

// ---------- the layout ----------
const ORDER = ['people', 'shared', 'local', 'seeing'], CENTRE = { people: -90, shared: 0, local: 90, seeing: 180 };
const FIRST = { files: 0, shell: 1, build: 2, ios: 3, schedules: 4, github: 0, cloud: 1, web: 0, browser: 1, chrome: 2, devtools: 3, computer: 4, artifacts: 5 };
const FIRST_MAC = { computer: 0, schedules: 1, files: 2, shell: 3, build: 4, ios: 5 };
const MAX_HALF = 11, MAX_HALF_MAC = 20, SECTOR_GAP = 9;
const weight = p => 1.3 + .5 * Math.log2(1 + p.tools.length);
const r1 = x => Math.round(x * 10) / 10;
// Gives every connector its angle and half-width in degrees (0 = right, −90 = up). Each side of the orb takes as much of the ring
// as its connectors need and stays centred on its direction unless a neighbour needs the room.
// The inner ring is one run, centred on the near side (files, shell and builds in front), as wide as it needs to be.
function layout(all) {
  const inner = all.filter(p => p.ring === 'mac'), sum = inner.reduce((n, p) => n + weight(p), 0);
  if (inner.length) {
    const unit = Math.min((360 - SECTOR_GAP) / sum, 2 * MAX_HALF_MAC / Math.max(...inner.map(weight)));
    inner.sort((a, b) => (FIRST_MAC[a.id] ?? 50) - (FIRST_MAC[b.id] ?? 50) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    let at = 90 - sum * unit / 2;
    for (const p of inner) { const w = weight(p) * unit; p.half = r1(w / 2); p.angle = r1(((at + w / 2 + 180) % 360 + 360) % 360 - 180); at += w; }
  }
  layoutWorld(all.filter(p => p.ring !== 'mac'));
  return all.sort((a, b) => ((a.angle + 450) % 360) - ((b.angle + 450) % 360)); // clockwise from the top
}
function layoutWorld(list) {
  const groups = ORDER.map(s => list.filter(p => p.sector === s).sort((a, b) => (FIRST[a.id] ?? 50) - (FIRST[b.id] ?? 50) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
  const total = list.reduce((n, p) => n + weight(p), 0);
  if (!total) return;
  const used = groups.filter(g => g.length).length;
  const unit = Math.min((360 - used * SECTOR_GAP) / total, 2 * MAX_HALF / Math.max(...list.map(weight)));
  const ext = groups.map(g => g.reduce((n, p) => n + weight(p) * unit, 0)), c = ORDER.map(s => CENTRE[s]);
  for (let k = 0; k < 400; k++) for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, a = c[i] + ext[i] / 2, b = c[j] + (j ? 0 : 360) - ext[j] / 2, over = (ext[i] && ext[j] ? SECTOR_GAP : 0) - (b - a);
    if (over > .01) { c[i] -= over / 2; c[j] += over / 2; }
  }
  groups.forEach((g, i) => { let at = c[i] - ext[i] / 2; for (const p of g) { const w = weight(p) * unit; p.half = r1(w / 2); p.angle = r1(((at + w / 2 + 180) % 360 + 360) % 360 - 180); at += w; } });
}

module.exports = { HOME, BUILTIN, ALWAYS, connectorOf, shellUse, sectorOf, ringOf, iconOf, giveIcons, layout, slug, pretty, ICONS, HOME_ICON, TO_PEOPLE };
