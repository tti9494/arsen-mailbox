import { chairOffset, cushionTop } from './seated-media.js';
import { boardChairs, furniture, seats, zones } from './layout.js';

export function buildOffice(scene = {}, seatedSlot = null) {
  const vertices = [];
  const palette = {
    iron: '#25323b',
    edge: '#435463',
    brass: '#b99154',
    oak: '#cb9561',
    birch: '#e1c293',
    walnut: '#704938',
    pine: '#52765d',
    leaf: '#73915f',
    ink: '#263840',
    ivory: '#eddfbf',
    leather: '#855544',
    sage: '#71978b',
    glass: '#64969e',
    lit: '#ffe1a0',
    screen: '#294c5b',
    signal: '#84dfc0',
    paper: '#e5d7bc',
    ...scene.palette,
  };
  const colors = new Map();
  function rgb(key) {
    if (!colors.has(key)) {
      const n = parseInt((palette[key] || key).slice(1), 16);
      colors.set(key, [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]);
    }
    return colors.get(key);
  }
  function tri(a, b, c, key, mat) {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2],
      vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], len = Math.hypot(...n) || 1;
    const col = rgb(key);
    for (const point of [a, b, c]) vertices.push(...point, n[0] / len, n[1] / len, n[2] / len, ...col, mat);
  }
  function face(a, b, c, d, col, mat = 0) {
    tri(a, b, c, col, mat);
    tri(a, c, d, col, mat);
  }
  function box(x, y, z, w, h, d, col, mat = 0) {
    const l = x - w / 2, r = x + w / 2, t = y + h, f = z + d / 2, k = z - d / 2;
    if ((mat === 1 || mat === 2 || mat === 4) && w > .45 && d > .42 && h > .075 && h < 1.3) {
      const radius = Math.min(w * .12, d * .18, .15), bevel = Math.min(h * .23, .052);
      const ring = (
        inset,
        top,
      ) => [
        [l + radius, top, f - inset],
        [r - radius, top, f - inset],
        [r - inset, top, f - radius],
        [r - inset, top, k + radius],
        [r - radius, top, k + inset],
        [l + radius, top, k + inset],
        [l + inset, top, k + radius],
        [l + inset, top, f - radius],
      ];
      const lo = ring(0, y), mid = ring(0, t - bevel), hi = ring(bevel, t);
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) % 8;
        face(lo[i], lo[j], mid[j], mid[i], col, mat);
        face(mid[i], mid[j], hi[j], hi[i], col, mat);
        tri([x, t, z], hi[i], hi[j], col, mat);
      }
      return;
    }
    const A = [l, y, f],
      B = [r, y, f],
      C = [r, t, f],
      D = [l, t, f],
      E = [l, y, k],
      F = [r, y, k],
      G = [r, t, k],
      H = [l, t, k];
    face(A, B, C, D, col, mat);
    face(B, F, G, C, col, mat);
    face(F, E, H, G, col, mat);
    face(E, A, D, H, col, mat);
    face(D, C, G, H, col, mat);
    face(E, F, B, A, col, mat);
  }
  function lathe(x, y, z, rx, rz, rings, col, mat = 0, n = 14) {
    for (let i = 0; i < n; i++) {
      const a = i * 2 * Math.PI / n, b = (i + 1) * 2 * Math.PI / n;
      const at = ([dy, s], angle) => [x + rx * s * Math.cos(angle), y + dy, z + rz * s * Math.sin(angle)];
      for (let j = 1; j < rings.length; j++) {
        face(at(rings[j - 1], a), at(rings[j], a), at(rings[j], b), at(rings[j - 1], b), col, mat);
      }
    }
  }
  function disk(x, y, z, rx, rz, h, col, mat = 0) {
    lathe(x, y, z, rx, rz, [[0, .96], [.025, 1], [h, 1], [h + .012, 0]], col, mat);
  }
  function globe(x, y, z, rx, ry, rz, c) {
    lathe(
      x,
      y,
      z,
      rx,
      rz,
      [[0, 0], [ry * .20, .60], [ry * .62, .94], [ry, 1], [ry * 1.45, .87], [ry * 1.84, .48], [ry * 2, 0]],
      c,
      0,
      10,
    );
  }
  function trim(x, y, z, w, d, col) {
    box(x, y, z, w, .035, d, col, 3);
  }
  function plant(x, z, scale = 1) {
    const s = scale;
    lathe(
      x,
      .03,
      z,
      .37 * s,
      .37 * s,
      [[0, .72], [.52 * s, 1], [.59 * s, 1], [.61 * s, .77], [.55 * s, .75], [.55 * s, 0]],
      'leather',
      4,
    );
    for (let i = 0; i < 9; i++) {
      const a = i * 2.40,
        r = .19 * s * (i % 3) / 2,
        px = x + r * Math.cos(a),
        pz = z + r * Math.sin(a),
        h = (.65 + (i % 4) * .17) * s;
      box(px, .53 * s, pz, .035 * s, h, .035 * s, 'walnut');
      for (let j = 0; j < 5; j++) {
        const angle = a + j * 1.257,
          sx = Math.cos(angle),
          sz = Math.sin(angle),
          size = s * (.34 + .07 * (j % 3));
        const stem = [px, h + .34 * s, pz],
          tip = [px + sx * size, h + (.48 + .1 * (i % 2)) * s, pz + sz * size];
        const mid = [px + sx * size * .49, h + .60 * s, pz + sz * size * .49], wing = .105 * s;
        const left = [mid[0] - sz * wing, mid[1] - .05 * s, mid[2] + sx * wing],
          right = [mid[0] + sz * wing, mid[1] - .05 * s, mid[2] - sx * wing];
        face(stem, left, tip, mid, i % 2 ? 'pine' : 'leaf');
        face(stem, mid, tip, right, j % 2 ? '#62915c' : '#466f51');
      }
    }
  }
  function chair(x, z, col, side = 0, facingDesk = false) {
    disk(x, .07, z, .30, .29, .06, 'iron');
    disk(x, .12, z, .055, .055, .31, 'edge');
    box(x, .44, z, .76, .17, .70, col, 2);
    for (let n = 0; n < 5; n++) {
      const a = n * 1.257, dx = Math.cos(a), dz = Math.sin(a), foot = [x + dx * .38, .105, z + dz * .38];
      const hub = [x, .21, z];
      face(
        [hub[0] - .035 * dz, hub[1], hub[2] + .035 * dx],
        [hub[0] + .035 * dz, hub[1], hub[2] - .035 * dx],
        [foot[0] + .035 * dz, foot[1], foot[2] - .035 * dx],
        [foot[0] - .035 * dz, foot[1], foot[2] + .035 * dx],
        'edge',
        3,
      );
      box(foot[0], .022, foot[2], .09, .09, .12, 'iron');
    }
    if (side) { for (const za of [-.40, .40]) box(x, .71, z + za, .53, .09, .08, 'edge', 3); }
    if (side) box(x + side * .33, .59, z, .11, .55, .66, col, 2);
    else {
      const back=facingDesk?-1:1;
      box(x,.56,z+back*.31,.71,.58,.12,col,2);
      box(x,.68,z+back*.385,.54,.075,.045,'walnut',1);
      for(const arm of [-.39,.39]){
        box(x+arm,.51,z,.05,.22,.055,'brass',3);
        box(x+arm,.71,z,.09,.065,.37,'walnut',1);
      }
    }
  }
  function mug(x, y, z, col = 'ivory') {
    disk(x, y, z, .092, .092, .13, col);
    disk(x, y + .134, z, .071, .071, .008, 'walnut');
    box(x + .098, y + .04, z, .061, .060, .05, col);
  }
  function monitor(x, z, y, width, h, tone) {
    box(x, y, z, .36, .045, .23, 'iron');
    box(x, y + .035, z, .075, .23, .08, 'edge');
    // The screen leans back. Its top can still be read from the high map camera.
    const surface = (u, v, lift = 0) => [x + u * width, y + .22 + v * h, z + .155 - v * .29 + lift];
    const panel = (u0, v0, u1, v1, col, layer = 0, mat = 5) =>
      face(
        surface(u0, v0, layer),
        surface(u1, v0, layer),
        surface(u1, v1, layer),
        surface(u0, v1, layer),
        col,
        mat,
      );
    const rim = [[-.52,-.03],[.52,-.03],[.52,1.035],[-.52,1.035]];
    const front = rim.map(([u,v]) => surface(u,v));
    const back = rim.map(([u,v]) => surface(u,v,-.09));
    face(...back.slice().reverse(), 'edge', 3);
    for (let i=0; i<4; i++) {
      const j=(i+1)%4;
      face(front[i], back[i], back[j], front[j], 'iron', 3);
    }
    panel(-.12,.40,.12,.45,'brass',-.095,3);
    panel(-.52, -.03, .52, 1.035, 'iron', 0, 3);
    panel(-.485, .035, .485, .97, 'screen', .006);
    panel(-.45, .10, -.18, .90, tone, .012);
    panel(-.43, .66, -.22, .71, 'ivory', .018);
    for (let i = 0; i < 4; i++) {
      panel(-.12, .18 + i * .18, .14 + (i % 3) * .12, .22 + i * .18, i % 2 ? 'signal' : 'glass', .012);
    }
  }
  function computerSeat(seat, i) {
    const { x, z, accent } = seat;
    for (const dx of [-1.08, 1.08]) {
      box(x + dx, .02, z, .11, .77, .73, 'iron', 3);
      box(x + dx, .055, z, .31, .055, .85, 'edge', 3);
    }
    box(x, .55, z - .32, 2.22, .10, .10, 'iron');
    if (i % 3 !== 0) {
      box(x - .88, .08, z, .51, .61, .67, 'edge', 3);
      for (const y of [.25, .49]) {
        box(x - .88, y, z + .34, .43, .028, .028, 'iron');
        box(x - .88, y + .09, z + .37, .15, .035, .04, 'brass');
      }
    }
    box(x, .76, z, 2.72, .14, 1.08, i % 3 === 1 ? '#c9ad89' : 'birch', 1);
    box(x, .78, z + .54, 2.65, .07, .018, 'oak');
    box(x, .904, z - .29, .95, .024, .32, 'ink', 2);
    for (let k = 0; k < 3; k++) trim(x, .93, z - .40 + k * .077, .70, .022, 'edge');
    box(x + .68, .91, z - .29, .16, .035, .23, 'ivory');
    const screenStart=vertices.length;
    monitor(x + .73,z+.25,.90,.98,.58,accent);
    // Rotate the side monitor towards the chair, including its normals for the shared light.
    for(let v=screenStart;v<vertices.length;v+=10){
      const dx=vertices[v]-x-.73,dz=vertices[v+2]-z-.25, nx=vertices[v+3],nz=vertices[v+5],a=-2.82;
      vertices[v]=x+.73+dx*Math.cos(a)+dz*Math.sin(a);
      vertices[v+2]=z+.25-dx*Math.sin(a)+dz*Math.cos(a);
      vertices[v+3]=nx*Math.cos(a)+nz*Math.sin(a);vertices[v+5]=-nx*Math.sin(a)+nz*Math.cos(a);
    }
    if (i % 5 === 4) monitor(x - .76, z + .30, .90, .54, .37, 'sage');
    for (const side of [-1, 1]) box(x + side * .40, .76, z + chairOffset, .09, .12, .43, 'iron', 3);
    trim(x, .886, z + .548, 1.04, .024, accent);

    if (i % 3 === 0) plantDesk(x + .98, .9, z - .20);
    else if (i % 3 === 1) {
      box(x + .95, .91, z - .10, .4, .07, .48, accent, 2);
      trim(x + .95, .982, z - .13, .23, .025, 'paper');
    } else mug(x + .99, .905, z - .14);
    box(x - 1.03, .906, z - .20, .26, .31, .26, accent, 2);
    for (let n = 0; n < 3; n++) {
      box(x - 1.12 + n * .076, 1.19, z - .2, .025, .16 + n * .028, .025, n === 1 ? 'brass' : 'walnut');
    }
    chair(x, z + chairOffset, accent, 0, true);
    // Articulated brass desk lamp and a warm pool shared with the furniture lighting.
    if(i%2===0){
      disk(x-.98,.91,z+.18,.14,.14,.035,'brass');
      box(x-.98,.945,z+.18,.04,.52,.04,'brass',3);
      box(x-.83,1.43,z+.18,.34,.04,.04,'brass',3);
      lathe(x-.68,1.30,z+.18,.18,.18,[[0,1],[.13,.58],[.16,0]],'sage');
      disk(x-.68,1.295,z+.18,.14,.14,.012,'lit',5);
    }
  }
  function plantDesk(x, y, z) {
    lathe(x, y, z, .14, .14, [[0, .75], [.18, 1], [.18, 0]], 'leather');
    for (let i = 0; i < 3; i++) {
      globe(
        x + .07 * Math.cos(2 * i),
        y + .15,
        z + .07 * Math.sin(2 * i),
        .10,
        .15,
        .09,
        i ? 'pine' : 'leaf',
      );
    }
  }
  function books(x, y, z, count) {
    for (let i = 0; i < count; i++) {
      const h = .30 + (i % 4) * .09, px = x + i * .18;
      box(px, y, z, .14, h, .31, ['leather', 'sage', 'brass', 'iron', 'ivory'][i % 5], 2);
      trim(px, y + h * .7, z + .158, .092, .012, 'paper');
    }
  }
  function shelf(x, z) {
    box(x, .02, z, 2.20, 2, .30, 'walnut', 1);
    for (const dx of [-1.08, 1.08]) box(x + dx, .04, z + .15, .10, 2.04, .58, 'iron');
    for (let j = 0; j < 3; j++) {
      box(x, .13 + j * .62, z + .07, 2.25, .09, .62, 'oak', 1);
      books(x - .86, .22 + j * .62, z + .16, j === 1 ? 6 : 10);
    }
    box(x, 2.01, z + .07, 2.25, .10, .62, 'oak', 1);
  }
  function wall(x, z, w, d, h) {
    box(x, 0, z, w, h, d, 'ink', 4);
    box(x, h, z, w + .04, .075, d + .04, 'brass', 3);
  }
  if (seatedSlot !== null) {
    const { x, z } = seats[seatedSlot];
    const center = z + chairOffset, fabric = seatedSlot === 12 ? '#51473d' : '#565f48';
    globe(x, cushionTop, center, .32, .11, .24, fabric);
    for (const dx of [-.18,.18]) {
      globe(x+dx, cushionTop-.035, center+.21, .13,.095,.29, fabric);
      globe(x+dx, .20, center+.42, .10,.26,.11, fabric);
      globe(x+dx, .13, center+.50, .125,.075,.17,'walnut');
    }
    return new Float32Array(vertices);
  }
  box(0, -.48, 0, 26.3, .42, 17.25, 'iron', 3);
  box(0, -.12, 0, 26.19, .09, 17.16, 'brass', 3);
  for (const { bounds: [l, k, r, f], floor } of zones) {
    const m = scene.props === 'blocks' ? 4 : floor === 'oak' || floor === 'walnut' ? 1 : 4;
    box(
      (l + r) / 2,
      -.06,
      (k + f) / 2,
      r - l,
      .085,
      f - k,
      scene.floor?.[floor] ?? (scene.props && scene.props !== 'library' ? {oak:'oak',walnut:'walnut',slate:'edge',tile:'sage'} : { oak: '#b58862', walnut: '#8b6251', slate: '#977957', tile: '#998a73' })[floor],
      m,
    );
  }
  wall(0, -8.56, 26.25, .25, 2.10);
  for (const x of furniture.windows) {
    box(x, .83, -8.38, 2.55, 1.02, .09, 'glass', 6);
    for (const dx of [-1.29, 0, 1.29]) box(x + dx, .78, -8.31, .065, 1.13, .07, 'iron');
    box(x, .76, -8.25, 2.70, .09, .34, 'oak', 1);
    box(x, 1.90, -8.31, 2.68, .075, .12, 'iron');
    box(x, 2.045, -8.34, 1.9, .045, .15, 'lit', 5);
  }
  for (const x of [-13.02, 13.02]) {
    wall(x, .01, .22, 17.02, .58);
    for (let z = -7; z < 8; z += 2.15) box(x, .62, z, .21, .21, .21, 'brass', 3);
  }
  for (
    const [x, z, w, d] of [
      [-5.45, -3.7, .15, 9.4], [1.45, -3.7, .15, 9.4],
      [-5.45, 2.72, .15, 1.14],
      [-10.45, 3.35, 5.14, .17],
      [-4.27, 3.35, 2.95, .17],
      [5.1, 3.35, 13.1, .17],
      [-2.68, 5.9, .17, 5.15],
    ]
  ) {
    wall(x, z, w, d, .57);
    if (d > w) {
      for (let a = z - d / 2 + .22; a < z + d / 2; a += 1.65) box(x, .59, a, .10, .67, .10, 'brass');
      box(x, 1.23, z, .08, .055, d, 'brass');
    }
  }
  seats.forEach(computerSeat);
  // Ten chairs flank a long walnut board table with a brass data rail, task pads and a video bar.
  for (const [i, s] of boardChairs.entries()) chair(s.x, s.z, 'ink', i % 2 ? 1 : -1);
  box(-2.07, .055, -1.83, 4.71, .04, 9.9, '#ad7750', 2);
  for (const dx of [-2.19, 2.19]) trim(-2.07 + dx, .099, -1.83, .055, 9.65, 'brass');
  for (const z of [-5.05, -1.9, 1.35]) box(-2.07, .08, z, 1.37, .78, .32, 'iron', 3);
  box(-2.07, .85, -1.81, 2.15, .18, 8.45, 'walnut', 1);
  for (const end of [-6.03, 2.41]) disk(-2.07, .85, end, 1.075, .38, .18, 'walnut', 1);
  box(-2.07, 1.042, -.50, .82, .035, .97, 'iron');
  box(-2.07, 1.08, -.50, .72, .015, .84, 'screen', 5);
  for (let j = 0; j < 4; j++) trim(-2.06, 1.10, -.79 + .17 * j, .53 - .075 * j, .024, 'signal');
  for (const z of [-5.56, -1.9, 1.76]) {
    trim(-2.07, 1.035, z, .16, 1.38, 'brass');
    plantDesk(-2.07, 1.05, z);
  }
  for (const [i, s] of boardChairs.entries()) {
    const dx = i % 2 ? .65 : -.65;
    box(-2.07 + dx, 1.033, s.z, .48, .034, .62, i % 3 ? 'ink' : 'paper', 2);
    mug(-2.07 + dx, 1.04, s.z - .51);
  }
  // Command console and illuminated planning wall.
  box(-8.65, .04, 5.87, 6.8, .035, 3.75, '#42565a', 2);
  box(-8.8, .05, 4.81, 4.98, .78, .90, 'ink');
  box(-8.8, .84, 4.81, 5.25, .12, 1.12, 'oak', 1);
  for (let i = 0; i < 3; i++) {
    monitor(-10.4 + i * 1.55, 4.63, .96, 1.36, .81, 'glass');
    chair(-10.4 + i * 1.55, 6.06, 'leather');
  }
  shelf(-4.43, 4.13);
  // Brass reading lights, framed briefing display and storage console on the meeting wall.
  box(-2.06, .52, -8.30, 3.72, .45, .47, 'walnut', 1);
  box(-2.06, 1.03, -8.18, 3.20, 1.01, .13, 'iron');
  box(-2.06, 1.11, -8.095, 3.00, .82, .04, 'screen', 5);
  for (let j = 0; j < 7; j++) {
    box(-3.34 + j * .37, 1.19, -8.068, .23, .20 + (j * 3 % 5) * .095, .032, j % 2 ? 'glass' : 'signal', 5);
  }
  for (const x of [-12.43, -6.82, 1.65, 5.92, 12.46]) {
    box(x, 1.55, -8.34, .24, .35, .19, 'brass');
    box(x, 1.62, -8.20, .16, .17, .11, 'lit', 5);
  }
  for (const x of [-8.3, -6.6]) {
    box(x, .05, 7.92, 1.54, .65, .62, 'walnut', 1);
    trim(x, .72, 7.92, 1.62, .70, 'oak');
    plantDesk(x - .38, .76, 7.93);
    books(x - .07, .76, 7.93, 4);
  }

  // Espresso counter, grinder, taps, stone worktop, cups, shelves, stools, and upholstered seating.
  box(9.12, .04, 5.16, 5.25, 1.04, 1.20, 'walnut', 1);
  for (let i = 0; i < 26; i++) box(6.63 + i * .195, .10, 5.78, .055, .87, .07, 'oak', 1);
  box(9.12, 1.08, 5.16, 5.48, .14, 1.41, 'ivory', 4);
  box(9.76, 1.22, 5.05, 1.05, .63, .66, 'iron', 3);
  box(9.76, 1.67, 5.04, 1.14, .18, .79, 'brass', 3);
  box(9.76, 1.28, 5.42, .95, .05, .23, 'edge');
  for (const dx of [-.23, .23]) {
    box(9.76 + dx, 1.51, 5.40, .07, .18, .10, 'brass');
    mug(9.76 + dx, 1.34, 5.42);
  }
  for (const x of [8.2, 11.38]) {
    box(x, .04, 4.19, .075, 2.35, .075, 'brass', 3);
    disk(x, 2.39, 4.19, .32, .32, .045, 'iron');
    lathe(x, 2.05, 4.19, .33, .33, [[0, 1], [.20, .75], [.34, .28], [.34, 0]], 'brass', 3);
    disk(x, 2.044, 4.19, .28, .28, .035, 'lit', 5);
  }
  box(8.5, 1.24, 4.94, 1.2, .08, .36, 'walnut', 1);
  for (let j = 0; j < 3; j++) {
    disk(8.11 + j * .36, 1.33, 4.94, .113, .113, .31, 'ivory');
    disk(8.11 + j * .36, 1.64, 4.94, .12, .12, .035, 'brass');
  }
  disk(10.78, 1.22, 5.00, .18, .18, .38, 'ink');
  lathe(10.78, 1.60, 5, .21, .21, [[0, .64], [.33, 1], [.36, 0]], 'leather');
  for (let i = 0; i < 5; i++) mug(6.95 + i * .25, 1.23, 5.14);
  for (let i = 0; i < 4; i++) {
    const x = 7.20 + i * 1.22;
    disk(x, .05, 6.58, .32, .32, .09, 'iron');
    disk(x, .13, 6.58, .075, .075, .51, 'brass');
    disk(x, .64, 6.58, .38, .38, .14, 'leather', 2);
  }
  box(1.8, .045, 6.2, 6.23, .035, 3.45, '#64746a', 2);
  for (const z of [4.57, 7.81]) trim(1.8, .085, z, 6.0, .036, 'brass');
  for (const [x, z] of furniture.sofas) {
    box(x, .05, z, 2.85, .38, 1.06, 'walnut', 1);
    box(x, .41, z - .48, 2.83, .73, .26, 'sage', 2);
    for (const dx of [-.64, .64]) box(x + dx, .42, z + .04, 1.16, .26, .86, 'sage', 2);
    for (const dx of [-1.35, 1.35]) box(x + dx, .39, z, .19, .50, 1.04, 'pine', 2);
  }
  for (const [x, z] of furniture.sofas) {
    box(x + .65, .68, z - .17, .50, .34, .17, 'leather', 2);
    box(x - .77, .68, z - .16, .40, .27, .19, 'ivory', 2);
  }
  for (let j = 0; j < 2; j++) {
    const x = 1.1 + j * 2.2;
    disk(x, .06, 7.52, .40, .41, .39, 'walnut', 1);
    disk(x, .45, 7.52, .46, .46, .12, 'leather', 2);
  }
  for (const [x, z] of furniture.tables) {
    disk(x, .04, z, .21, .21, .39, 'brass');
    disk(x, .43, z, .69, .55, .09, 'ivory', 4);
    mug(x - .18, .55, z);
    plantDesk(x + .25, .54, z - .12);
  }
  furniture.plants.forEach(([x, z]) => plant(x, z, .88));
  for (const [x, z] of [[-6.75, -.15], [12.21, -2.75], [-3.28, 7.0]]) {
    disk(x, .04, z, .24, .24, .08, 'ink');
    disk(x, .12, z, .034, .034, 1.63, 'brass');
    lathe(x, 1.72, z, .34, .34, [[0, 1], [.32, .56], [.32, 0]], 'lit', 5);
  }
  // Perimeter landmarks keep every work seat and camera target in its original position.
  if (scene.props === 'library') {
    for (const x of [-11,-7,1,5,10]) shelf(x,-8.1);
  } else if (scene.props === 'blossom') {
    for (const x of [-11,-7,-2,3,8,11]) {
      disk(x,.04,-7.96,.22,.22,2.2,'brass',3);
      for (let i=0;i<6;i++) globe(x+Math.cos(i*1.047)*.37,2.34,-7.96+Math.sin(i*1.047)*.21,.33,.28,.23,i%2?'birch':'leather');
      globe(x,2.45,-7.96,.24,.2,.24,'lit');
    }
  } else if (scene.props === 'neon') {
    for (const x of [-12,-9,-6,-3,0,3,6,9,12]) {
      box(x,.04,-8.15,1.32,2.51,.58,'iron',3);
      for(let j=0;j<5;j++)box(x,.35+j*.39,-7.83,.98,.078,.06,'lit',5);
    }
    for(const z of [-7.8,3.15,8.24])box(0,.05,z,25.5,.045,.085,'signal',5);
  } else if (scene.props === 'blocks') {
    for(let i=0;i<40;i++){
      const x=-12.6+i*.64;
      const h=1+((i*7)%4);
      for(let j=0;j<h;j++) box(x,j*.58,-8.02,.61,.57,.64,['sage','leather','brass','lit'][(i+j)%4],4);
    }
    for(let i=0;i<16;i++)box(-12.48+i*1.56,.04,7.94,.78,.04,.78,i%2?'ivory':'ink',4);
  } else if (scene.props === 'grove') {
    for(let i=0;i<11;i++){
      const x=-12+i*2.35,h=1.35+(i%3)*.26;
      disk(x,.0,-7.91,.18,.18,h,'walnut',1);
      globe(x,h-.38,-7.91,.85,.68,.64,i%2?'pine':'leaf');
      globe(x+.35,h+.20,-7.99,.63,.56,.52,i%2?'leaf':'pine');
    }
    for(const [x,z] of [[-12,6.8],[-10,7.6],[11,7.5],[9,7.7]])plant(x,z,1.6);
  }
  return new Float32Array(vertices);
}
