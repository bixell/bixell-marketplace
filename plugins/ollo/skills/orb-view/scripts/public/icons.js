'use strict';
// Ollo's connector icons: a preset library of small wire objects, and the one function that draws them.
//
// Every icon is a real object on a -1..1 grid: u to the right, v down, d out of the face towards you. Lying flat in the 2D view you look
// straight at its face, so what you see is a clean line drawing. As the orb tilts back the object stands up on its edge and you look down on
// it by up to 30 degrees, so its depth opens: a bright face, a dimmer one DEP away, ribs joining the two at the corners, real caps and rims.
//
// An icon is a list of parts:
//   slab(line)     a line cut out of a thick sheet: the bright line, its dim copy, ribs at its corners (round shapes: at their outline)
//   mark(line, d)  a line lying on the face, or at depth d, with no thickness of its own
//   dim(line)      a line that exists only in depth: it fades in with the tilt and is never part of the 2D drawing
// A point is [u, v] or [u, v, d] or [u, v, d, v3, u3]. Where a flat drawing has to cheat (the keyboard of a laptop, the cap of a cylinder)
// v3 and u3 say where the point really is once the object stands up; a sixth value of 1 marks a round thing, which looks the same however it is turned.
// Signifiers only, no trademarks. design/icons.html shows the whole set.
(root => {
const RAD = Math.PI / 180, DEP = .64;
const ell = (cx, cy, rx, ry, a0 = 0, a1 = 360, n = Math.max(6, Math.round(Math.abs(a1 - a0) / 12))) => { const o = []; for (let i = 0; i <= n; i++) { const t = (a0 + (a1 - a0) * i / n) * RAD; o.push([cx + Math.cos(t) * rx, cy + Math.sin(t) * ry]); } return o; };
const circ = (cx, cy, r, a0, a1, n) => ell(cx, cy, r, r, a0, a1, n);
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const L = s => s.split('|').map(l => l.trim().split(/\s+/).map(q => q.split(',').map(Number))); // "u,v u,v | u,v u,v"
const at = (d, pl) => pl.map(p => [p[0], p[1], (p[2] || 0) + d, ...p.slice(3)]);
// a circle lying level at height v (a cap, a rim, a base): an ellipse of height ry in the drawing, round once it stands up
const level = (cx, v, r, ry, a0 = 0, a1 = 360, rd = r, d = 0) => ell(0, 0, 1, 1, a0, a1).map(([x, y]) => [cx + x * r, v + y * ry, d + y * rd, v, cx + x * r, 1]);
// the outline of a ball, which is a circle from wherever you look
const ball = (cx, cy, r, d = 0) => ell(0, 0, 1, 1).map(([x, y]) => [cx + x * r, cy + y * r, d + y * r * .5, cy + y * r * .867, cx + x * r, 1]);

// ---------- parts ----------
const slab = (line, o = {}) => ({ k: 'slab', p: line, f: o.f || 0, b: (o.f || 0) - (o.t ?? DEP), ribs: o.ribs ?? true, body: !!o.body });
const body = (line, o) => slab(line, { ...o, body: true });
const mark = (line, d = 0) => ({ k: 'mark', p: d ? at(d, line) : line });
const face = (line, d = 0) => ({ ...mark(line, d), body: true });
const dim = (line, d = 0) => ({ k: 'dim', p: d ? at(d, line) : line });
const slabs = (s, o) => L(s).map(l => slab(l, o)), marks = (s, d) => L(s).map(l => mark(l, d)), dims = (s, d) => L(s).map(l => dim(l, d));
const box = (x0, y0, x1, y1, o) => body(rect(x0, y0, x1, y1), o);
// The outline of overlapping circles seen from one point inside them all (the cloud), cut level at the bottom.
const puffs = (cx, cy, cs, floor) => { const o = []; for (let i = 0; i <= 60; i++) { const t = (90 + i * 6) * RAD, x = Math.cos(t), y = Math.sin(t); let r = 0; for (const [a, b, q] of cs) { const px = cx - a, py = cy - b, k = px * x + py * y, h = k * k - px * px - py * py + q * q; if (h >= 0) r = Math.max(r, -k + Math.sqrt(h)); } if (y > 0 && Math.abs(x / y * (floor - cy)) < .52) r = (floor - cy) / y; o.push([cx + x * r, cy + y * r]); } return o; };
const turn = (deg, pl) => { const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD); return pl.map(([x, y, ...r]) => [x * c - y * s, x * s + y * c, ...r]); };

// ---------- the set ----------
const G = {
  // the first set, line for line as it was drawn
  channel: [body(L('-1,-.8 1,-.8 1,.4 -.2,.4 -.7,.9 -.6,.4 -1,.4 -1,-.8')[0]), ...marks('-.3,-.55 -.4,.2|.2,-.55 .1,.2|-.6,-.3 .45,-.3|-.65,0 .4,0')],
  mail: [box(-1, -.65, 1, .65), ...slabs('-1,-.65 0,.1 1,-.65', { ribs: false })],
  calendar: [box(-1, -.7, 1, .9), ...slabs('-1,-.25 1,-.25', { ribs: false }), ...slabs('-.5,-.95 -.5,-.5|.5,-.95 .5,-.5'), ...marks('-.5,.3 .5,.3')],
  branch: [body(circ(-.5, -.7, .22), { t: .44 }), body(circ(-.5, .7, .22), { t: .44 }), body(circ(.5, -.3, .22), { t: .44 }), ...slabs('-.5,-.48 -.5,.48|.5,-.08 .45,.2 -.3,.55', { t: .44, ribs: false })],
  checklist: [box(-.8, -.85, .8, 1), ...marks('-.5,-.35 -.3,-.15 .05,-.55|-.5,.4 -.3,.6 .05,.2|.25,-.35 .55,-.35|.25,.4 .55,.4')],
  nib: [body(L('0,-1 .6,0 0,1 -.6,0 0,-1')[0]), ...marks('0,-1 0,.15'), mark(circ(0, .3, .15))],
  page: [body(L('-.7,-1 .3,-1 .7,-.6 .7,1 -.7,1 -.7,-1')[0]), ...marks('.3,-1 .3,-.6 .7,-.6|-.4,-.1 .4,-.1|-.4,.35 .4,.35')],
  window: [box(-1, -.8, 1, .8), ...slabs('-1,-.4 1,-.4', { ribs: false }), ...marks('-.8,-.6 -.7,-.6|-.55,-.6 -.45,-.6')],
  globe: [face(ball(0, 0, .9)), mark(ell(0, 0, 1, 1, -90, 90).map(([x, y]) => [x * .38, y * .9, x * .816])), mark(ell(0, 0, 1, 1, 90, 270).map(([x, y]) => [x * .38, y * .9, -x * .816])),
    mark(level(0, 0, .9, 0, 180, 0)), dim(level(0, 0, .9, 0, 180, 360)), dim(ell(0, 0, 1, 1).map(([x, y]) => [x * .38, y * .9, -Math.abs(x) * .816]))],
  terminal: [box(-1, -.8, 1, .8), ...marks('-.6,-.35 -.2,0 -.6,.35|0,.35 .55,.35')],
  laptop: [face([[-.8, -.8, -.42], [.8, -.8, -.42], [.8, .3], [-.8, .3], [-.8, -.8, -.42]]), face([[-1, .65, 1.1, .3, -.92], [1, .65, 1.1, .3, .92], [.8, .3, 0, .3, .86], [-.8, .3, 0, .3, -.86], [-1, .65, 1.1, .3, -.92]]),
    dim([[-.92, .65, 1.1, .46], [.92, .65, 1.1, .46]]), dim([[-.92, .65, 1.1, .3], [-.92, .65, 1.1, .46]]), dim([[.92, .65, 1.1, .3], [.92, .65, 1.1, .46]]), dim([[-.64, .4, .18, .3], [.64, .4, .18, .3], [.64, .5, .6, .3], [-.64, .5, .6, .3], [-.64, .4, .18, .3]]), dim([[-.24, .65, 1.1, .3], [-.24, .55, .76, .3], [.24, .55, .76, .3], [.24, .65, 1.1, .3]])],
  search: [body(circ(-.2, -.2, .55)), slab(L('.2,.2 .9,.9')[0])],
  trend: [...slabs('-1,-.9 -1,.8 1,.8'), ...slabs('-.8,.4 -.3,-.1 .1,.2 .8,-.6')],
  cylinder: [face(level(0, -.6, .8, .25)), face(level(0, .6, .8, .25, 0, 180)), mark(level(0, 0, .8, .25, 0, 180)), ...[-.8, .8].map(u => mark([[u, -.6, 0, -.6, u, 1], [u, .6, 0, .6, u, 1]])), dim(level(0, .6, .8, .25, 180, 360))],
  headset: [slab(circ(0, 0, .75, 180, 360)), box(-.95, 0, -.6, .6), box(.6, 0, .95, .6), ...slabs('.78,.6 .4,.9 .05,.9', { ribs: false })],
  ticket: [body(L('-1,-.6 1,-.6 1,-.2 .8,0 1,.2 1,.6 -1,.6 -1,.2 -.8,0 -1,-.2 -1,-.6')[0]), ...marks('-.35,-.6 -.35,.6')],
  plug: [...slabs('-.35,-1 -.35,-.45|.35,-1 .35,-.45', { f: -.2, t: .24 }), body(L('-.7,-.45 .7,-.45 .7,0 .35,.45 -.35,.45 -.7,0 -.7,-.45')[0]), ...slabs('0,.45 0,1', { f: -.2, t: .24 })],

  // paper
  files: [body(L('-.95,-.58 .02,-.58 .42,-.18 .42,1 -.95,1 -.95,-.58')[0], { t: .2 }), ...marks('.02,-.58 .02,-.18 .42,-.18|-.6,.2 .08,.2|-.6,.58 .08,.58'),
    ...marks('-.5,-.58 -.5,-1 .5,-1 .9,-.6 .9,.6 .42,.6|.5,-1 .5,-.6 .9,-.6', -.62), ...dims('-.5,-.58 -.5,.6 .42,.6', -.62)],
  doc: [face(L('.45,-.25 .45,-.55 0,-1 -.9,-1 -.9,1 -.1,1')[0]), dim(L('.45,-.1 .45,-.55 0,-1 -.9,-1 -.9,1 -.1,1')[0], -DEP), ...dims('0,-1 0,-1,-.64|-.9,-1 -.9,-1,-.64|.45,-.55 .45,-.55,-.64|-.9,1 -.9,1,-.64'), ...marks('0,-1 0,-.55 .45,-.55|-.58,-.3 .08,-.3|-.58,.12 -.2,.12'),
    body(L('.08,.98 .2,.56 .78,-.02 1,.2 .42,.78 .08,.98')[0], { f: .3, t: .3 }), ...marks('.2,.56 .42,.78', .3)],
  notebook: [box(-.65, -1, .85, 1), ...[-.55, 0, .55].map(v => mark([[-.42, v, 0], ...ell(0, 0, 1, 1, 60, 250, 8).map(([x, y]) => [-.65 + x * .3, v, -.32 + y * .44])])), ...marks('-.1,-.5 .5,-.5 .5,-.1 -.1,-.1 -.1,-.5')],
  book: [face([[0, -.6, -.5], [-.35, -.8, -.12], [-1, -.7, .1], [-1, .6, .1], [-.35, .5, -.12], [0, .75, -.5]]), face([[0, -.6, -.5], [.35, -.8, -.12], [1, -.7, .1], [1, .6, .1], [.35, .5, -.12], [0, .75, -.5]]), mark([[0, -.6, -.5], [0, .75, -.5]]),
    dim([[-1, -.7, .1], [-1, -.7, -.35], [0, -.6, -.78], [1, -.7, -.35], [1, -.7, .1]]), dim([[-1, .6, .1], [-1, .6, -.35], [0, .75, -.78], [1, .6, -.35], [1, .6, .1]]), ...dims('-1,-.7,-.35 -1,.6,-.35|1,-.7,-.35 1,.6,-.35')],
  news: [box(-.6, -.85, 1, .85, { t: .4 }), mark([[-.6, -.35, -.5], [-1, -.35, -.5], [-1, .6, -.5], [-.95, .76, -.5], [-.8, .85, -.5], [-.6, .85, -.4]]), ...marks('-.3,-.5 .2,-.5 .2,0 -.3,0 -.3,-.5|.46,-.48 .74,-.48|.46,-.02 .74,-.02|-.3,.42 .74,.42')],
  grid: [box(-.95, -.85, .95, .85), ...marks('-.95,-.35 .95,-.35|-.35,-.85 -.35,.85|-.95,.25 .95,.25|.3,-.35 .3,.85')],
  slides: [box(-1, -.9, 1, .3, { t: .22 }), ...marks('-.6,-.5 .1,-.5|-.6,-.1 .6,-.1'), mark([[-.2, .3, -.1], [-.55, .95, .3]]), mark([[.2, .3, -.1], [.55, .95, .3]]), dim([[0, .3, -.2], [0, .95, -.8]])],
  folder: [face([[-1, -.2, -.3], [-1, -.7, -.3], [-.3, -.7, -.3], [-.08, -.45, -.3], [.86, -.45, -.3], [.86, -.15, -.3]]), face([[-1, .75, 0], [-1, -.15, .34, -.1], [1, -.15, .34, -.1], [.94, .75, 0], [-1, .75, 0]]), ...dims('-1,-.2,-.3 -1,.75,-.3 .86,.75,-.3 .86,-.15,-.3|-1,.75,-.3 -1,.75,0|.86,.75,-.3 .94,.75,0')],

  // people
  bubble: [body([...ell(0, -.15, 1, .7, 62, 388, 28), [.95, .95], ...ell(0, -.15, 1, .7, 62, 63, 1)]), ...[-.42, 0, .42].map(u => mark(circ(u, -.15, .07, 0, 360, 8)))],
  camera: [box(-1, -.6, .35, .6), body(L('.35,-.18 1,-.5 1,.5 .35,.18')[0]), mark(circ(-.65, -.25, .1, 0, 360, 8))],
  send: [face([[1, -.85, .1], [-1, -.12, .5], [-.36, .18, -.1], [1, -.85, .1]]), face([[1, -.85, .1], [-.36, .18, -.1], [-.18, .92, .2], [.08, .42, -.3], [1, -.85, .1]]), face([[1, -.85, .1], [.08, .42, -.3], [.5, .66, -.75, .66, .5], [1, -.85, .1]])],
  person: [face(ball(0, -.52, .42, 0)), dim(level(0, -.52, .42, 0)), face([...ell(0, .9, .85, .85, 180, 360).map(([x, y]) => [x, y, 0, y, x, 1]), ...level(0, .9, .85, 0, 0, 180, .6)]), dim(level(0, .9, .85, 0, 180, 360, .6))],
  bell: [face([[-.85, .5], [-.62, .2], [-.6, -.2], ...circ(0, -.2, .6, 180, 360), [.62, .2], [.85, .5]].map(([x, y]) => [x, y, 0, y, x, 1])), mark(level(0, .5, .85, 0, 0, 180, .6)), dim(level(0, .5, .85, 0, 180, 360, .6)), mark(circ(0, .58, .3, 10, 170)), ...marks('0,-.8 0,-1')],
  heart: [body([[0, .9], [-.75, .15], ...circ(-.48, -.32, .5, 150, 318, 12), [0, -.5], ...circ(.48, -.32, .5, 222, 390, 12), [.75, .15], [0, .9]])],

  // things you work with
  phone: [body(L('-.42,-1 .42,-1 .55,-.87 .55,.87 .42,1 -.42,1 -.55,.87 -.55,-.87 -.42,-1')[0], { t: .4 }), ...marks('-.16,-.76 .16,-.76|-.2,.76 .2,.76')],
  cursor: [face(L('.2,.8 -1,.8 -1,-.8 1,-.8 1,0')[0]), dim(L('.2,.8 -1,.8 -1,-.8 1,-.8 1,0')[0], -DEP), ...dims('-1,-.8 -1,-.8,-.64|1,-.8 1,-.8,-.64|-1,.8 -1,.8,-.64'), ...marks('-1,-.4 1,-.4'), body(L('.05,-.1 1,.4 .58,.54 .42,.98 .05,-.1')[0], { f: .35, t: .25 })],
  brackets: [...slabs('-.45,-.6 -1,0 -.45,.6|.45,-.6 1,0 .45,.6|.2,-.85 -.2,.85')],
  wrench: [],
  clock: [body(circ(0, 0, .95), { t: .5 }), ...marks('0,-.55 0,0 .4,.22'), ...marks('0,-.95 0,-.78|0,.95 0,.78|-.95,0 -.78,0|.95,0 .78,0')],
  pencil: [body(turn(45, L('-.2,-1.15 .2,-1.15 .2,.6 0,1.1 -.2,.6 -.2,-1.15')[0]), { t: .4 }), ...[L('-.2,.6 .2,.6')[0], L('-.2,-.8 .2,-.8')[0]].map(l => mark(turn(45, l)))],
  key: [body(circ(-.55, 0, .42), { t: .4 }), mark(circ(-.55, 0, .14, 0, 360, 10)), ...slabs('-.13,0 1,0 1,.42', { t: .4 }), ...slabs('.62,0 .62,.34', { t: .4 })],
  gear: [],
  shield: [body([[0, -1], [.8, -.7], [.8, 0], [.68, .4], [.4, .74], [0, 1], [-.4, .74], [-.68, .4], [-.8, 0], [-.8, -.7], [0, -1]]), ...marks('-.36,0 -.08,.3 .4,-.3')],
  home: [body(L('-.72,-.2 0,-.9 .72,-.2 .72,.85 -.72,.85 -.72,-.2')[0], { t: .9 }), ...slabs('-1,.06 0,-.9 1,.06', { f: .12, t: 1.14 }), ...marks('-.2,.85 -.2,.28 .2,.28 .2,.85')],
  box: [box(-.85, -.72, .85, .82, { t: 1.3 }), ...marks('-.2,-.72 -.2,-.2 .2,-.2 .2,-.72'), ...dims('-.2,-.72,0 -.2,-.72,-1.3|.2,-.72,0 .2,-.72,-1.3')],
  case: [box(-1, -.45, 1, .8), ...slabs('-.38,-.45 -.38,-.8 .38,-.8 .38,-.45', { f: -.2, t: .2 }), ...marks('-1,.12 1,.12|-.12,.12 -.12,.32 .12,.32 .12,.12')],

  // money
  coin: [body(circ(0, 0, .95), { t: .4 }), ...marks('.32,-.36 .12,-.5 -.15,-.5 -.34,-.3 -.22,-.07 .22,.07 .34,.3 .15,.5 -.12,.5 -.32,.36|0,-.7 0,.7')],
  bag: [body(L('-.72,-.4 .72,-.4 .88,1 -.88,1 -.72,-.4')[0], { t: .8 }), slab([[-.38, -.12], [-.38, -.6], ...circ(0, -.6, .38, 180, 360, 10), [.38, -.6], [.38, -.12]], { t: .8, ribs: 0 })],
  trade: [box(-.95, .1, -.5, .72, { t: .42 }), box(-.22, -.32, .22, .36, { t: .42 }), box(.5, -.78, .95, -.1, { t: .42 }), ...[['-.725,.1 -.725,-.2|-.725,.72 -.725,1'], ['0,-.32 0,-.68|0,.36 0,.66'], ['.725,-.78 .725,-1|.725,-.1 .725,.3']].flatMap(([s]) => marks(s, -.21))],

  // pictures and charts
  image: [box(-1, -.8, 1, .8), mark(circ(-.42, -.22, .2, 0, 360, 14), -.4), ...marks('-1,.55 -.35,-.02 .05,.36 .4,.08 1,.55', -.12), dim(L('-1,.55 -.35,-.02 .05,.36 .4,.08 1,.55')[0], -.4)],
  play: [box(-1, -.75, 1, .75, { t: .5 }), body(L('-.28,-.4 .45,0 -.28,.4 -.28,-.4')[0], { f: .14, t: .3 })],
  chart: [box(-.95, .15, -.48, .85, { t: .5 }), box(-.235, -.35, .235, .85, { t: .5 }), box(.48, -.9, .95, .85, { t: .5 })],
  pie: [body([...circ(-.08, .08, .88, 0, 270), [-.08, .08], [.8, .08]], { t: .5 }), body([[.1, -.1], ...circ(.1, -.1, .88, 270, 360), [.1, -.1]], { t: .5 })],
  gauge: [body([...circ(0, .4, 1, 180, 360), [-1, .4]], {}), ...marks('0,.4 .45,-.18|-.7,-.3 -.56,-.16|0,-.6 0,-.4|.7,-.3 .56,-.16|-.2,.4 .2,.4')],
  diagram: [box(-.4, -.95, .4, -.4, { t: .45 }), box(-1, .4, -.3, .95, { t: .45 }), box(.3, .4, 1, .95, { t: .45 }), ...marks('0,-.4 0,0|-.65,.4 -.65,0 .65,0 .65,.4', -.22)],

  note: [body(ell(-.62, .66, .32, .25), { t: .36 }), body(ell(.5, .46, .32, .25), { t: .36 }), body(L('-.3,-.78 .82,-1 .82,-.62 -.3,-.4 -.3,-.78')[0], { t: .36 }), ...marks('-.3,.66 -.3,-.4|.82,.46 .82,-.62')],

  // places
  cloud: [body(puffs(0, .1, [[-.52, .2, .46], [-.04, -.14, .6], [.52, .16, .48]], .65))],
  pin: [body([[0, 1], ...circ(0, -.36, .62, 152, 388), [0, 1]], { f: -.1, t: .44 }), mark(circ(0, -.36, .23, 0, 360, 14), -.1), dim(level(0, 1, .42, 0, 0, 360, .42, -.32))],
  spark: [body(L('0,-1 .24,-.24 1,0 .24,.24 0,1 -.24,.24 -1,0 -.24,-.24 0,-1')[0], { t: .4 })],
};
const M = root.OLLO_ICONS = { G };
// an open-ended spanner: drawn upright, then turned 45 degrees
G.wrench = [body(turn(45, [[-.16, -.42], ...circ(0, -.72, .46, 118, 238, 8), [-.2, -.76], [.2, -.76], ...circ(0, -.72, .46, -58, 62, 8), ...circ(0, .86, .3, -58, 238, 14), [-.16, -.42]]), { t: .36, ribs: 1 }), mark(turn(45, circ(0, .86, .1, 0, 360, 8)))];
{ const o = []; for (let i = 0; i < 8; i++) for (const [a, r] of [[-15, .7], [-10, .97], [10, .97], [15, .7]]) { const t = (i * 45 + a - 90) * RAD; o.push([Math.cos(t) * r, Math.sin(t) * r]); } o.push(o[0]); G.gear = [body(o, { ribs: 1 }), mark(circ(0, 0, .3))]; }

// a connector nothing is known about gets its initial, in the same single line, on a tile
const LT = { A: '-.4,.5 0,-.5 .4,.5|-.25,.15 .25,.15', B: '-.35,-.5 -.35,.5 .2,.5 .38,.25 .2,0 -.35,0|-.35,-.5 .15,-.5 .32,-.25 .15,0', C: '.38,-.35 .1,-.5 -.2,-.45 -.4,-.15 -.4,.15 -.2,.45 .1,.5 .38,.35', D: '-.35,-.5 -.35,.5 .1,.5 .4,.2 .4,-.2 .1,-.5 -.35,-.5', E: '.35,-.5 -.35,-.5 -.35,.5 .35,.5|-.35,0 .2,0', F: '.35,-.5 -.35,-.5 -.35,.5|-.35,0 .2,0', G: '.38,-.35 .1,-.5 -.2,-.45 -.4,-.15 -.4,.15 -.2,.45 .1,.5 .38,.35 .38,.05 .1,.05', H: '-.38,-.5 -.38,.5|.38,-.5 .38,.5|-.38,0 .38,0', I: '0,-.5 0,.5|-.2,-.5 .2,-.5|-.2,.5 .2,.5', J: '.25,-.5 .25,.3 .05,.5 -.2,.45 -.3,.25', K: '-.35,-.5 -.35,.5|.35,-.5 -.35,.1|-.1,-.1 .38,.5', L: '-.3,-.5 -.3,.5 .35,.5', M: '-.42,.5 -.42,-.5 0,.1 .42,-.5 .42,.5', N: '-.38,.5 -.38,-.5 .38,.5 .38,-.5', O: '-.15,-.5 .15,-.5 .4,-.2 .4,.2 .15,.5 -.15,.5 -.4,.2 -.4,-.2 -.15,-.5', P: '-.35,.5 -.35,-.5 .15,-.5 .37,-.25 .15,.03 -.35,.03', Q: '-.15,-.5 .15,-.5 .4,-.2 .4,.2 .15,.5 -.15,.5 -.4,.2 -.4,-.2 -.15,-.5|.1,.2 .42,.55', R: '-.35,.5 -.35,-.5 .15,-.5 .37,-.25 .15,.03 -.35,.03|0,.03 .38,.5', S: '.35,-.38 .1,-.5 -.2,-.48 -.36,-.25 -.15,-.03 .2,.05 .37,.28 .18,.49 -.12,.5 -.38,.36', T: '-.4,-.5 .4,-.5|0,-.5 0,.5', U: '-.38,-.5 -.38,.2 -.15,.5 .15,.5 .38,.2 .38,-.5', V: '-.4,-.5 0,.5 .4,-.5', W: '-.5,-.5 -.25,.5 0,-.15 .25,.5 .5,-.5', X: '-.38,-.5 .38,.5|.38,-.5 -.38,.5', Y: '-.4,-.5 0,0 .4,-.5|0,0 0,.5', Z: '-.36,-.5 .36,-.5 -.36,.5 .36,.5',
  0: '-.15,-.5 .15,-.5 .35,-.2 .35,.2 .15,.5 -.15,.5 -.35,.2 -.35,-.2 -.15,-.5', 1: '-.2,-.3 .05,-.5 .05,.5|-.2,.5 .3,.5', 2: '-.33,-.3 -.15,-.5 .15,-.5 .33,-.25 .2,.02 -.35,.5 .36,.5', 3: '-.33,-.5 .33,-.5 0,-.1 .25,0 .35,.22 .2,.46 -.1,.5 -.35,.36', 4: '.15,.5 .15,-.5 -.38,.2 .4,.2', 5: '.3,-.5 -.28,-.5 -.32,-.05 .1,-.1 .35,.15 .2,.45 -.1,.5 -.35,.36', 6: '.25,-.5 -.15,-.3 -.35,.1 -.2,.45 .12,.5 .35,.25 .2,-.02 -.1,-.03 -.35,.15', 7: '-.35,-.5 .35,-.5 -.08,.5', 8: '0,-.04 -.28,-.25 -.15,-.5 .15,-.5 .28,-.25 0,-.04 .35,.22 .17,.5 -.17,.5 -.35,.22 0,-.04', 9: '-.25,.5 .15,.3 .35,-.1 .2,-.45 -.12,-.5 -.35,-.25 -.2,.02 .1,.03 .35,-.15' };
// the round letters, drawn round: the short version read as octagons, on a tile and in the middle of an orb alike
Object.assign(LT, {C:'.28,-.32 .18,-.43 .06,-.49 -.06,-.49 -.18,-.43 -.28,-.32 -.34,-.17 -.36,0 -.34,.17 -.28,.32 -.18,.43 -.06,.49 .06,.49 .18,.43 .28,.32',G:'.28,-.32 .18,-.43 .06,-.49 -.06,-.49 -.18,-.43 -.28,-.32 -.34,-.17 -.36,0 -.34,.17 -.28,.32 -.18,.43 -.06,.49 .06,.49 .18,.43 .28,.32 .34,.17 .36,0 .02,0',O:'0,-.5 .13,-.46 .24,-.35 .31,-.19 .34,0 .31,.19 .24,.35 .13,.46 0,.5 -.13,.46 -.24,.35 -.31,.19 -.34,0 -.31,-.19 -.24,-.35 -.13,-.46 0,-.5',Q:'0,-.5 .13,-.46 .24,-.35 .31,-.19 .34,0 .31,.19 .24,.35 .13,.46 0,.5 -.13,.46 -.24,.35 -.31,.19 -.34,0 -.31,-.19 -.24,-.35 -.13,-.46 0,-.5|.1,.22 .36,.56',D:'-.34,-.5 -.34,.5 -.05,.5 -.05,.5 .07,.48 .19,.4 .27,.29 .33,.15 .35,0 .33,-.15 .27,-.29 .19,-.4 .07,-.48 -.05,-.5 -.34,-.5',S:'.29,-.38 .19,-.46 .04,-.5 -.12,-.49 -.25,-.42 -.33,-.33 -.33,-.22 -.27,-.12 -.15,-.05 0,-.02 0,.02 .15,.05 .27,.12 .33,.22 .33,.33 .25,.42 .12,.49 -.04,.5 -.19,.46 -.29,.38',U:'-.34,-.5 -.34,.15 -.34,.15 -.32,.26 -.28,.36 -.2,.43 -.11,.48 0,.5 .11,.48 .2,.43 .28,.36 .32,.26 .34,.15 .34,-.5',J:'.26,-.5 .26,.15 .26,.15 .25,.26 .21,.36 .14,.44 .07,.49 -.02,.5 -.1,.47 -.17,.41 -.23,.32'});
M.LT = LT;
const letter = ch => [box(-.95, -.95, .95, .95), ...marks(LT[ch])];

// ---------- compiling ----------
// Sorts an icon's parts by how they are inked: front lines, dim far lines, ribs between the two, and the bodies that hide what is behind them.
const CACHE = new Map(), LEAN = Math.PI / 2 - 1.05, COS30 = Math.cos(LEAN);/* how far you look down on a standing icon: the orb tilts by 1.05 */
function compile(key) {
  const hit = CACHE.get(key); if (hit) return hit;
  const parts = G[key] || (LT[key] ? letter(key) : G.plug), I = { front: [], far: [], ribs: [], round: [], bodies: [] }, fix = p => [p[0], p[1], p[2] || 0, p[3] ?? p[1], p[4] ?? p[0], p[5] ? 0 : 1];
  for (const q of parts) {
    const p = q.p.map(fix), off = (pl, d) => pl.map(a => [a[0], a[1], a[2] + d, a[3], a[4], a[5]]);
    if (q.k === 'dim') { I.far.push(p); continue; }
    if (q.k === 'mark') { I.front.push(p); if (q.body) I.bodies.push([p]); continue; }
    const f = off(p, q.f), b = off(p, q.b), n = p.length, shut = Math.hypot(p[0][0] - p[n - 1][0], p[0][1] - p[n - 1][1]) < 1e-6; let smooth = false;
    I.front.push(f); I.far.push(b); if (q.body) I.bodies.push([f, b]);
    if (!q.ribs) continue;
    for (let i = 0; i < n - (shut ? 1 : 0); i++) {
      const a = p[i ? i - 1 : shut ? n - 2 : 0], c = p[i], e = p[i < n - 1 ? i + 1 : shut ? 1 : i]; let bend = 180;
      if (a !== c && e !== c) { const t = Math.atan2(e[1] - c[1], e[0] - c[0]) - Math.atan2(c[1] - a[1], c[0] - a[0]); bend = Math.abs(Math.atan2(Math.sin(t), Math.cos(t))) / RAD; }
      if (bend > 24 && q.ribs !== 1) I.ribs.push([f[i], b[i]]); else smooth = true;
    }
    if (smooth) I.round.push([f, b]);
  }
  // standing up must not shift an icon: cy keeps its middle at the height it has in the flat drawing, cd is the depth it turns about
  let a = 9, b = -9, c = 9, d = -9, e = 9, f = -9; for (const l of [...I.front, ...I.far]) for (const p of l) { const y = p[3] * COS30 + p[2] * .5; a = Math.min(a, p[1]); b = Math.max(b, p[1]); c = Math.min(c, y); d = Math.max(d, y); e = Math.min(e, p[2]); f = Math.max(f, p[2]); }
  I.cy = (a + b) / 2 - (c + d) / 2; I.cd = (e + f) / 2;
  CACHE.set(key, I); return I;
}

// ---------- drawing ----------
// o: { x, y, s (pixels per unit), tilt 0..1, turn (radians, how far it faces away), rgb, a, w (line width), glow, solid 0..1 (how much it hides what is behind it), roof 0..1 }
// One path per kind of ink, so an icon costs a handful of strokes however detailed it is.
function draw(ctx, key, o) {
  const I = compile(key), t = o.tilt, ph = t * LEAN, cp = Math.cos(ph), sp = Math.sin(ph), tu = o.turn || 0, ct = Math.cos(tu), st = Math.sin(tu), s = o.s, y0 = o.y + I.cy * t * s, x0 = o.x + I.cd * st * s;
  const U = p => p[0] + (p[4] - p[0]) * t, X = p => x0 + s * (p[5] ? U(p) * ct - p[2] * st : U(p)), Y = p => y0 + s * ((p[1] + (p[3] - p[1]) * t) * cp + (p[5] ? U(p) * st + p[2] * ct : p[2]) * sp);
  const run = pl => { ctx.moveTo(X(pl[0]), Y(pl[0])); for (let i = 1; i < pl.length; i++) ctx.lineTo(X(pl[i]), Y(pl[i])); };
  const ink = (w, a) => { ctx.lineWidth = w; ctx.strokeStyle = `rgba(${o.rgb},${a.toFixed(3)})`; ctx.stroke(); };
  const a = Math.min(1, o.a), w = o.w, dp = Math.min(1, t * 2.5);
  if (o.solid) { ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = `rgba(0,0,0,${(o.solid * Math.min(1, a * 2)).toFixed(3)})`; for (const bd of I.bodies) { hull(ctx, dp > .02 ? bd : bd.slice(0, 1), X, Y); ctx.fill(); } ctx.globalCompositeOperation = 'lighter'; }
  if (dp > .02) {
    ctx.beginPath(); for (const pl of I.far) run(pl); ink(w * .77, a * .4 * dp);
    ctx.beginPath(); for (const [p, q] of I.ribs) { ctx.moveTo(X(p), Y(p)); ctx.lineTo(X(q), Y(q)); }
    for (const [f, b] of I.round) { const dx = X(b[0]) - X(f[0]), dy = Y(b[0]) - Y(f[0]); let lo = 0, hi = 0, l = Infinity, h = -Infinity; f.forEach((p, i) => { const c = dx * Y(p) - dy * X(p); if (c < l) { l = c; lo = i; } if (c > h) { h = c; hi = i; } }); for (const i of [lo, hi]) { ctx.moveTo(X(f[i]), Y(f[i])); ctx.lineTo(X(b[i]), Y(b[i])); } }
    ink(w * .62, a * .45 * dp);
  }
  ctx.beginPath(); for (const pl of I.front) run(pl);
  if (o.glow > .02) ink(w * (2 + 3 * o.glow), a * .24 * o.glow);
  ink(w, a);
  if (o.roof > .01) { const h = [[-1.25, -1.28], [-1.25, -1.6], [1.25, -1.6], [1.25, -1.28]], z = d => h.map(([u, v]) => [u, v, d, v, u, 1]); ctx.beginPath(); run(z(0)); ink(w * .9, .65 * o.roof); if (dp > .02) { ctx.beginPath(); run(z(-DEP)); ink(w * .7, .26 * o.roof * dp); } }
}
// The outline around a body's two faces, as a path (monotone chain).
function hull(ctx, lines, X, Y) {
  const p = []; for (const l of lines) for (const q of l) p.push([X(q), Y(q)]); p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = ps => { const h = []; for (const q of ps) { while (h.length > 1) { const a = h[h.length - 2], b = h[h.length - 1]; if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0) h.pop(); else break; } h.push(q); } h.pop(); return h; };
  const h = [...half(p), ...half(p.reverse())]; ctx.beginPath(); h.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.closePath();
}
const FIRST = ['channel', 'mail', 'calendar', 'branch', 'checklist', 'nib', 'page', 'window', 'globe', 'terminal', 'laptop', 'search', 'trend', 'cylinder', 'headset', 'ticket', 'plug'];
Object.assign(M, { draw, compile, LT, FIRST, keys: Object.keys(G) });
if (typeof module !== 'undefined') module.exports = M;
})(typeof window === 'undefined' ? globalThis : window);
