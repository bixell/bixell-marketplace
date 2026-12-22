#!/usr/bin/env node
// Ollo's tools: a tiny local MCP server (stdio, no dependencies) with two tools, ollo_view and ollo_show.
// The tools change nothing. Calling one is the request: the call lands in the session's own transcript,
// and Ollo, which only reads transcripts, sees it and moves its view or shows the image.
// Each call checks its input and whether Ollo is running on this Mac, and says so in its answer.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const VERSION = '0.5.0';
const PORTS = String(process.env.OLLO_PORTS || '4849,4848').split(',').map(Number).filter(Boolean);
const LAYERS = ['calls', 'helpers', 'detail', 'health', 'think', 'plan', 'outputs', 'time', 'rim', 'cues'];
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

const TOOLS = [
  {
    name: 'ollo_view',
    title: 'Move the Ollo orb view',
    description: [
      'Move the view of Ollo, the live agent orb the person watches on this Mac, their phone or a wall. The call changes nothing here: Ollo reads it from this session and moves its view. Any touch on the orb overrides it.',
      'Use it when the person asks to change what the orb shows ("show me that in 3D", "open Juliett", "go back up", "hide the calls"). As the orchestrator, also use it on the person\'s behalf at clear moments: dive into a helper or nested session you started when watching it is the point, and come back up (do: "up") when it reports back.',
      'Any session or agent the person is watching in the orb can move the view. Keep it rare: at most one change per hand-off. A touch on the orb always wins.',
      'do: "2d" | "3d" | "dive" (with target: a call-sign letter like "J", a helper\'s name, or a session id) | "up" (one level out) | "top" (back to the top session) | "layers" (with on / off: lists of ' + LAYERS.join(', ') + ') | "log" (with open: true or false, the event log).',
    ].join('\n'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['do'],
      properties: {
        do: { type: 'string', enum: ['2d', '3d', 'dive', 'up', 'top', 'layers', 'log'] },
        target: { type: 'string', maxLength: 80, description: 'For dive: call-sign letter, helper name or session id.' },
        on: { type: 'array', items: { type: 'string', enum: LAYERS }, description: 'For layers: layers to turn on.' },
        off: { type: 'array', items: { type: 'string', enum: LAYERS }, description: 'For layers: layers to turn off.' },
        open: { type: 'boolean', description: 'For log: open (true) or close (false).' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'ollo_show',
    title: 'Show an image on the Ollo orb',
    description: [
      'Put an image in front of the person on Ollo, the live agent orb: it strikes in large at the front of the orb with its title, then settles at the tool that made it, where it stays to be tapped open.',
      'Use it for a visual result worth the person\'s attention: a screenshot of what you built, a rendered design, a chart. Not for screenshots you take to check your own work. An image you already send the person with SendUserFile appears on the orb by itself, so do not call both for one image.',
      'As the orchestrator, show the visual results your agents produce when they finish, on the person\'s behalf.',
      'kind: "image". path: a png, jpg, gif or webp in the working folder or Claude\'s temp folder (not in a hidden folder). title: a few words. from: the tool that made it, e.g. "Browser" or "iOS Simulator" (optional). seconds: how long it stays large at the front before it settles, 3 to 120 (default 15). size: how prominent it is (default "normal", a large slot beside the orb).',
      'size: "full" for something dense the person must read or inspect, such as a screenshot full of detail, a design or a chart: it fills most of the screen, centred, with the orb dimmed behind it, one at a time. "small" when showing several things at once or for a quick reference: a thumbnail beside the orb. Leave it out (normal) otherwise.',
      'Think about how long the person needs to take it in: a simple picture to glance at, about 8 to 10; a screenshot with detail to check, 15 to 30; a dense design, chart or long text, 30 to 60; up to 120 when the person asked to look closely. If the person said how long they want, use that. A touch on the orb sends it on early, so err slightly long.',
      'Shown images stay on this Mac; they appear on the network link only if the person started Ollo with ORB_IMAGES_LAN=1.',
    ].join('\n'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['path'],
      properties: {
        kind: { type: 'string', enum: ['image'], default: 'image' },
        path: { type: 'string', maxLength: 1024 },
        title: { type: 'string', maxLength: 60 },
        from: { type: 'string', maxLength: 40 },
        seconds: { type: 'number', minimum: 3, maximum: 120, default: 15 },
        size: { type: 'string', enum: ['small', 'normal', 'full'], default: 'normal' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

// Is Ollo running? A quick look at its local ports; nothing is sent but a request for the page.
function olloUp() {
  return Promise.all(PORTS.map(port => new Promise(done => {
    const req = http.request({ host: '127.0.0.1', port, path: '/', method: 'HEAD', timeout: 600 }, res => { res.resume(); done(res.statusCode === 200 ? port : 0); });
    req.on('timeout', () => { req.destroy(); done(0); }); req.on('error', () => done(0)); req.end();
  }))).then(r => r.find(Boolean) || 0);
}

function check(name, a) {
  a = a && typeof a === 'object' ? a : {};
  if (name === 'ollo_view') {
    const d = a.do;
    if (!['2d', '3d', 'dive', 'up', 'top', 'layers', 'log'].includes(d)) return 'do must be one of 2d, 3d, dive, up, top, layers, log.';
    if (d === 'dive' && !(typeof a.target === 'string' && a.target.trim())) return 'dive needs a target: a call-sign letter, helper name or session id.';
    if (d === 'layers') {
      const all = [...(Array.isArray(a.on) ? a.on : []), ...(Array.isArray(a.off) ? a.off : [])];
      if (!all.length) return 'layers needs on or off.';
      const bad = all.filter(k => !LAYERS.includes(k));
      if (bad.length) return `unknown layer ${bad.join(', ')}; layers are ${LAYERS.join(', ')}.`;
    }
    return null;
  }
  if (name === 'ollo_show') {
    if (a.kind && a.kind !== 'image') return 'kind must be image.';
    if (a.size != null && !['small', 'normal', 'full'].includes(a.size)) return 'size must be small, normal or full.';
    if (a.seconds != null && !(Number.isFinite(+a.seconds) && a.seconds >= 3 && a.seconds <= 120)) return 'seconds must be between 3 and 120.';
    if (typeof a.path !== 'string' || !IMAGE.test(a.path)) return 'path must be a png, jpg, gif or webp file.';
    const p = path.resolve(process.cwd(), a.path.replace(/^~(?=\/)/, process.env.HOME || '~'));
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return `no image at ${a.path}.`;
    if (p.split(path.sep).some(x => x.startsWith('.') && x.length > 1)) return 'images in hidden folders are not shown.';
    return null;
  }
  return `unknown tool ${name}.`;
}

async function call(name, args) {
  const bad = check(name, args);
  if (bad) return { content: [{ type: 'text', text: `Not requested: ${bad}` }], isError: true };
  const port = await olloUp();
  const what = name === 'ollo_view' ? 'view change' : 'image';
  const text = port
    ? `Requested: Ollo on http://localhost:${port} picks up this ${what} within a few seconds, if the person has this session's orb open.`
    : `Requested, but Ollo is not running on this Mac, so nothing will show. Do not tell the person it is on screen.`;
  return { content: [{ type: 'text', text }] };
}

// ---------- JSON-RPC over stdio, one message per line ----------
const out = m => process.stdout.write(JSON.stringify(m) + '\n');
async function handle(m) {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return;
  const { id, method, params } = m;
  if (id === undefined) return; // notifications need no answer
  try {
    if (method === 'initialize') return out({ jsonrpc: '2.0', id, result: { protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ollo', version: VERSION } } });
    if (method === 'ping') return out({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return out({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') return out({ jsonrpc: '2.0', id, result: await call(params && params.name, params && params.arguments) });
    out({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) { out({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e && e.message || e).slice(0, 200) } }); }
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; } const w = handle(m); pending.add(w); w.finally(() => pending.delete(w)); } });
const pending = new Set();
process.stdin.on('end', () => Promise.allSettled([...pending]).then(() => process.exit(0)));

if (require.main !== module) module.exports = { TOOLS, check, call };
