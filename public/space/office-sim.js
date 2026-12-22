// Movement and seating for the full-screen office. No DOM and no WebGL: the renderer reads poses,
// and room.js feeds each assistant's real room state. Where an assistant walks while it waits is staging.
import { boardChairs, furniture, seats } from "./layout.js";
import { chairOffset, cushionTop } from "./seated-media.js";

const CELL = .1, X0 = -13, Z0 = -8.5, W = 260, H = 170, PAD = .18;
const standHip = .7;
const walkSpeed = 1.6, hurrySpeed = 2.6, sitTime = 1.12;

// Footprints mirror model.js. A footprint that is listed here is never walked through.
function footprints(props) {
  const list = [];
  const rect = (x0, z0, x1, z1, pad = PAD) => list.push({ x0, z0, x1, z1, pad });
  const round = (x, z, rx, rz = rx, pad = PAD) => list.push({ x, z, rx, rz, pad });
  rect(-5.525, -8.4, -5.375, 1); rect(1.375, -8.4, 1.525, 1); rect(-5.525, 2.15, -5.375, 3.29);
  rect(-13.02, 3.265, -7.88, 3.435); rect(-5.745, 3.265, -2.795, 3.435); rect(-1.45, 3.265, 11.65, 3.435);
  rect(-2.765, 3.325, -2.595, 8.475);
  for (const s of seats) {
    rect(s.x - 1.36, s.z - .54, s.x + 1.36, s.z + .54);
    rect(s.x - .38, s.z + chairOffset - .37, s.x + .38, s.z + chairOffset + .35);
  }
  rect(-3.145, -6.035, -.995, 2.415);
  round(-2.07, -6.03, 1.075, .38, .05); round(-2.07, 2.41, 1.075, .38, .05);
  for (const c of boardChairs) rect(c.x - .42, c.z - .35, c.x + .42, c.z + .35);
  rect(-3.92, -8.54, -.2, -8.065);
  rect(-11.425, 4.25, -6.175, 5.37);
  for (let i = 0; i < 3; i++) rect(-10.78 + i * 1.55, 5.71, -10.02 + i * 1.55, 6.43);
  round(-8.1, 6.05, .62, .42);
  rect(-5.56, 3.83, -3.3, 4.52);
  rect(-9.07, 7.61, -7.53, 8.23); rect(-7.37, 7.61, -5.83, 8.23);
  rect(6.38, 4.455, 11.86, 5.865);
  for (let i = 0; i < 4; i++) round(7.2 + i * 1.22, 6.58, .38);
  round(8.2, 4.19, .1); round(11.38, 4.19, .1);
  for (const [x, z] of furniture.sofas) rect(x - 1.445, z - .53, x + 1.445, z + .53);
  round(1.1, 7.52, .46); round(3.3, 7.52, .46);
  for (const [x, z] of furniture.tables) round(x, z, .69, .55);
  for (const [x, z] of furniture.plants) round(x, z, .33, .33, 0);
  for (const [x, z] of [[-6.75, -.15], [12.21, -2.75], [-3.28, 7]]) round(x, z, .24, .24, .08);
  if (props === "library") for (const x of [-11, -7, 1, 5, 10]) rect(x - 1.13, -8.4, x + 1.13, -7.66);
  else if (props === "blossom") for (const x of [-11, -7, -2, 3, 8, 11]) round(x, -7.96, .22);
  else if (props === "neon") for (const x of [-12, -9, -6, -3, 0, 3, 6, 9, 12]) rect(x - .66, -8.44, x + .66, -7.8);
  else if (props === "blocks") rect(-12.95, -8.4, 12.95, -7.7);
  else if (props === "grove") {
    for (let i = 0; i < 11; i++) round(-12 + i * 2.35, -7.91, .18);
    for (const [x, z] of [[-12, 6.8], [-10, 7.6], [11, 7.5], [9, 7.7]]) round(x, z, .6, .6, 0);
  }
  return list;
}

export function officeSpots() {
  const spots = seats.map((s, i) => ({ id: "desk-" + i, kind: "desk", slot: i, x: s.x, z: s.z + chairOffset, y: cushionTop,
    face: 0, sit: true, place: "자리 " + (i + 1) }));
  const add = (id, kind, x, z, y, face, sit, place) => spots.push({ id, kind, x, z, y, face, sit, place });
  for (let i = 0; i < 4; i++) add("stool-" + i, "stool", 7.2 + i * 1.22, 6.58, .78, Math.PI, true, "커피바");
  furniture.sofas.forEach(([x, z], i) => {
    for (const dx of [-.64, .64]) add("sofa-" + i + (dx < 0 ? "a" : "b"), "sofa", x + dx, z + .04, .68, 0, true, "라운지 소파");
  });
  add("pouf-0", "pouf", 1.1, 7.52, .57, Math.PI, true, "라운지");
  add("pouf-1", "pouf", 3.3, 7.52, .57, Math.PI, true, "라운지");
  add("command-0", "chair", -10.4, 6.06, cushionTop, Math.PI, true, "지휘실");
  add("meet-8", "chair", boardChairs[8].x, boardChairs[8].z, cushionTop, Math.PI / 2, true, "대회의실");
  add("meet-9", "chair", boardChairs[9].x, boardChairs[9].z, cushionTop, -Math.PI / 2, true, "대회의실");
  add("shelf-0", "stand", -4.9, 5, standHip, Math.PI, false, "지휘실 서가");
  add("shelf-1", "stand", -3.9, 5, standHip, Math.PI, false, "지휘실 서가");
  add("wall-0", "stand", -9.5, 6.98, standHip, Math.PI, false, "지휘실");
  add("brief-0", "stand", -3.3, -7.5, standHip, Math.PI, false, "대회의실 브리핑 화면");
  add("brief-1", "stand", -.85, -7.5, standHip, Math.PI, false, "대회의실 브리핑 화면");
  add("chat-0", "stand", 1.82, 7.02, standHip, Math.PI / 2, false, "라운지");
  add("chat-1", "stand", 2.58, 7.02, standHip, -Math.PI / 2, false, "라운지");
  add("counter-0", "stand", 5.72, 4.95, standHip, Math.PI / 2, false, "커피바");
  return spots;
}

export function createNav(props) {
  const grid = new Uint8Array(W * H);
  const index = (x, z) => [Math.floor((x - X0) / CELL), Math.floor((z - Z0) / CELL)];
  const centre = (cx, cz) => [X0 + (cx + .5) * CELL, Z0 + (cz + .5) * CELL];
  for (let cz = 0; cz < H; cz++) {
    for (let cx = 0; cx < W; cx++) {
      const [x, z] = centre(cx, cz);
      if (x < -12.9 + PAD || x > 12.9 - PAD || z < -8.08 + PAD || z > 8.34 - PAD) grid[cz * W + cx] = 1;
    }
  }
  for (const s of footprints(props)) {
    const pad = s.pad, box = s.rx ? [s.x - s.rx - pad, s.z - s.rz - pad, s.x + s.rx + pad, s.z + s.rz + pad]
      : [s.x0 - pad, s.z0 - pad, s.x1 + pad, s.z1 + pad];
    const [ax, az] = index(box[0], box[1]), [bx, bz] = index(box[2], box[3]);
    for (let cz = Math.max(0, az); cz <= Math.min(H - 1, bz); cz++) {
      for (let cx = Math.max(0, ax); cx <= Math.min(W - 1, bx); cx++) {
        const [x, z] = centre(cx, cz);
        const inside = s.rx ? ((x - s.x) / (s.rx + pad)) ** 2 + ((z - s.z) / (s.rz + pad)) ** 2 <= 1
          : x >= box[0] && x <= box[2] && z >= box[1] && z <= box[3];
        if (inside) grid[cz * W + cx] = 1;
      }
    }
  }
  const blocked = (cx, cz) => cx < 0 || cz < 0 || cx >= W || cz >= H || grid[cz * W + cx] === 1;
  // Only floor joined to the corridor south of the work rooms counts. A pocket sealed by furniture is closed.
  const joined = new Uint8Array(W * H), queue = [index(2.2, 2.8)];
  joined[queue[0][1] * W + queue[0][0]] = 1;
  for (let i = 0; i < queue.length; i++) {
    const [cx, cz] = queue[i];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, nz = cz + dz;
      if (blocked(nx, nz) || joined[nz * W + nx]) continue;
      joined[nz * W + nx] = 1; queue.push([nx, nz]);
    }
  }
  for (let i = 0; i < grid.length; i++) if (!joined[i]) grid[i] = 1;
  // Floor right beside furniture costs more to cross, so routes keep to the open aisles and squeeze past a corner only
  // where the room leaves no other way. 2 = touching, 1 = within three cells.
  const tight = new Uint8Array(W * H);
  for (let cz = 0; cz < H; cz++) {
    for (let cx = 0; cx < W; cx++) {
      if (grid[cz * W + cx]) continue;
      let level = 0;
      for (let dz = -3; dz <= 3 && level < 2; dz++) {
        for (let dx = -3; dx <= 3; dx++) {
          if (!blocked(cx + dx, cz + dz)) continue;
          level = Math.max(Math.abs(dx), Math.abs(dz)) <= 1 ? 2 : 1;
          if (level === 2) break;
        }
      }
      tight[cz * W + cx] = level;
    }
  }
  const toll = [1, 1.8, 3.6];
  const free = (x, z) => !blocked(...index(x, z));
  function nearest(x, z, reach = 2.4) {
    const [sx, sz] = index(x, z);
    if (!blocked(sx, sz)) return [x, z];
    let best = null, bestDistance = Infinity;
    const span = Math.ceil(reach / CELL);
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        if (blocked(sx + dx, sz + dz)) continue;
        const [px, pz] = centre(sx + dx, sz + dz), d = (px - x) ** 2 + (pz - z) ** 2;
        if (d < bestDistance) { bestDistance = d; best = [px, pz]; }
      }
    }
    return best;
  }
  function clear(ax, az, bx, bz, limit = 2) {
    const length = Math.hypot(bx - ax, bz - az), steps = Math.ceil(length / (CELL * .5));
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 0, cx = Math.floor((ax + (bx - ax) * t - X0) / CELL), cz = Math.floor((az + (bz - az) * t - Z0) / CELL);
      if (blocked(cx, cz) || tight[cz * W + cx] > limit) return false;
    }
    return true;
  }
  const cost = new Float32Array(W * H), from = new Int32Array(W * H), stamp = new Uint32Array(W * H), shut = new Uint32Array(W * H);
  const heap = new Int32Array(W * H * 8), priority = new Float32Array(W * H * 8);
  let round = 0;
  // A* on the grid, leaning towards the goal, then the corners that a straight walk can skip are dropped.
  function path(ax, az, bx, bz) {
    const start = nearest(ax, az), goal = nearest(bx, bz);
    if (!start || !goal) return null;
    const [sx, sz] = index(...start), [gx, gz] = index(...goal);
    const startId = sz * W + sx, goalId = gz * W + gx;
    round++;
    let size = 0;
    function push(id, f) {
      let i = size++;
      while (i) {
        const parent = (i - 1) >> 1;
        if (priority[parent] <= f) break;
        heap[i] = heap[parent]; priority[i] = priority[parent]; i = parent;
      }
      heap[i] = id; priority[i] = f;
    }
    function pop() {
      const top = heap[0], id = heap[--size], f = priority[size];
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= size) break;
        if (child + 1 < size && priority[child + 1] < priority[child]) child++;
        if (priority[child] >= f) break;
        heap[i] = heap[child]; priority[i] = priority[child]; i = child;
      }
      heap[i] = id; priority[i] = f;
      return top;
    }
    const estimate = (cx, cz) => {
      const dx = Math.abs(cx - gx), dz = Math.abs(cz - gz);
      return 2 * (Math.max(dx, dz) + .4142 * Math.min(dx, dz));
    };
    cost[startId] = 0; from[startId] = -1; stamp[startId] = round; push(startId, estimate(sx, sz));
    let found = false;
    while (size) {
      const id = pop();
      if (id === goalId) { found = true; break; }
      if (shut[id] === round) continue;
      shut[id] = round;
      const cx = id % W, cz = (id - cx) / W, base = cost[id];
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dz) continue;
          const nx = cx + dx, nz = cz + dz;
          if (blocked(nx, nz) || (dx && dz && (blocked(cx + dx, cz) || blocked(cx, cz + dz)))) continue;
          const next = nz * W + nx, g = base + (dx && dz ? 1.4142 : 1) * toll[tight[next]];
          if (shut[next] === round || (stamp[next] === round && cost[next] <= g)) continue;
          stamp[next] = round; cost[next] = g; from[next] = id; push(next, g + estimate(nx, nz));
        }
      }
    }
    if (!found) return null;
    const ids = [];
    for (let id = goalId; id !== -1; id = from[id]) ids.push(id);
    ids.reverse();
    const cells = ids.map(id => centre(id % W, Math.floor(id / W)));
    // A shortcut may not pass closer to furniture than the stretch of route it replaces.
    const points = [cells[0]];
    let anchor = 0, limit = Math.max(tight[ids[0]], ids.length > 1 ? tight[ids[1]] : 0);
    for (let i = 2; i < cells.length; i++) {
      limit = Math.max(limit, tight[ids[i]]);
      if (clear(cells[anchor][0], cells[anchor][1], cells[i][0], cells[i][1], limit)) continue;
      anchor = i - 1; points.push(cells[anchor]); limit = Math.max(tight[ids[anchor]], tight[ids[i]]);
    }
    if (cells.length > 1) points.push(cells.at(-1));
    return points;
  }
  return { free, nearest, path, clear, grid, tight, width: W, height: H, cell: CELL, origin: [X0, Z0] };
}

const turnTo = (from, to, amount) => {
  let delta = (to - from) % (2 * Math.PI);
  if (delta > Math.PI) delta -= 2 * Math.PI;
  if (delta < -Math.PI) delta += 2 * Math.PI;
  return from + delta * Math.min(1, amount);
};
const ease = t => t * t * (3 - 2 * t);
const homeStates = new Set(["called", "working", "approval", "done", "failed", "unknown"]);

export function createSim({ props = "library", random = Math.random } = {}) {
  let nav = createNav(props), clock = 0;
  const spots = officeSpots(), actors = new Map();
  function approach(spot) {
    if (!spot.sit) return nav.nearest(spot.x, spot.z);
    const side = spot.kind === "desk" ? [[spot.x + .74, spot.z], [spot.x - .74, spot.z]]
      : [[spot.x + Math.sin(spot.face) * .78, spot.z + Math.cos(spot.face) * .78]];
    return side.find(([x, z]) => nav.free(x, z)) || nav.nearest(spot.x, spot.z);
  }
  function survey() { for (const spot of spots) spot.door = approach(spot); }
  survey();
  const between = (low, high) => low + random() * (high - low);
  // At most a quarter of the waiting assistants are away from their desks at once, walking back included.
  const awayLimit = () => Math.max(2, Math.ceil([...actors.values()].filter(a => a.status.on && a.status.state === "waiting").length * .25));
  const away = () => [...actors.values()].filter(a => a.target !== a.home || a.at !== a.home).length;
  function settle(actor, spot) {
    Object.assign(actor, { x: spot.x, z: spot.z, y: spot.y, yaw: spot.face, sit: spot.sit ? 1 : 0, phase: spot.sit ? "seated" : "standing",
      at: spot, target: spot, path: null, speed: 0 });
    spot.holder = actor.id;
  }
  function head(actor, spot, hurry) {
    // A seat change waits until the assistant has finished sitting down or standing up.
    if (actor.phase === "rise" || actor.phase === "sit") return;
    if (actor.target !== actor.home && actor.target !== spot) actor.target.holder = null;
    spot.holder = actor.id;
    Object.assign(actor, { target: spot, hurry });
    if (actor.phase === "seated" || actor.phase === "standing") {
      actor.clock = 0;
      if (actor.at?.sit) { actor.phase = "rise"; actor.origin = actor.at; }
      else depart(actor);
    } else if (actor.phase === "walk") depart(actor);
  }
  // Routes are planned a few per tick, so calling every assistant at once does not stall a frame.
  const planning = [];
  function depart(actor) {
    actor.at = null; actor.phase = "plan"; actor.speed = 0;
    if (!planning.includes(actor)) planning.push(actor);
  }
  function route(actor) {
    const door = actor.target.door;
    actor.path = door && nav.path(actor.x, actor.z, door[0], door[1]);
    actor.step = 0; actor.phase = "walk";
    if (!actor.path) actor.path = [[actor.x, actor.z], door || [actor.target.x, actor.target.z]];
  }
  function decide(actor) {
    const { on, state } = actor.status, home = actor.home;
    if (!on || homeStates.has(state)) {
      if (actor.target !== home) head(actor, home, on);
      return;
    }
    if (actor.target === home) {
      if (actor.phase === "seated" && clock >= actor.leave && away() < awayLimit()) {
        const open = spots.filter(s => s.kind !== "desk" && !s.holder);
        if (open.length) head(actor, open[Math.floor(random() * open.length)], false);
        else actor.leave = clock + between(8, 20);
      }
    } else if ((actor.phase === "seated" || actor.phase === "standing") && clock >= actor.back) {
      actor.leave = clock + between(45, 150);
      head(actor, home, false);
    }
  }
  function move(actor, dt) {
    if (actor.phase === "rise" || actor.phase === "sit") {
      actor.clock += dt / sitTime;
      const done = actor.clock >= 1, progress = Math.min(1, actor.clock), seat = actor.phase === "rise" ? actor.origin : actor.target;
      const [dx, dz] = seat.door || [seat.x, seat.z], t = actor.phase === "rise" ? 1 - progress : progress;
      // Plant the feet and turn first, then bend the knees and lower onto the cushion.
      const k = ease(Math.max(0, (t - .30) / .70));
      actor.x = dx + (seat.x - dx) * k; actor.z = dz + (seat.z - dz) * k;
      actor.y = standHip + (seat.y - standHip) * k; actor.sit = k; actor.speed = 0;
      actor.yaw = turnTo(actor.yaw, seat.face, dt * 9);
      if (!done) return;
      if (actor.phase === "rise") depart(actor);
      else {
        settle(actor, seat);
        if (seat !== actor.home) actor.back = clock + between(16, 42);
      }
      return;
    }
    if (actor.phase !== "walk") {
      actor.speed = 0;
      if (actor.at) actor.yaw = turnTo(actor.yaw, actor.at.face, dt * 6);
      return;
    }
    let budget = (actor.hurry ? hurrySpeed : walkSpeed) * dt;
    actor.speed = actor.hurry ? hurrySpeed : walkSpeed; actor.y = standHip; actor.sit = 0;
    while (budget > 0 && actor.step < actor.path.length) {
      const [px, pz] = actor.path[actor.step], dx = px - actor.x, dz = pz - actor.z, distance = Math.hypot(dx, dz);
      if (distance <= budget) { actor.x = px; actor.z = pz; budget -= distance; actor.step++; continue; }
      actor.x += dx / distance * budget; actor.z += dz / distance * budget;
      actor.yaw = turnTo(actor.yaw, Math.atan2(dx, dz), dt * 11); actor.stride += budget * 4.2; budget = 0;
    }
    if (actor.step < actor.path.length) return;
    const spot = actor.target;
    if (spot.sit) { actor.phase = "sit"; actor.clock = 0; return; }
    const yaw = actor.yaw;
    settle(actor, spot);
    Object.assign(actor, { x: spot.door[0], z: spot.door[1], yaw });
    if (spot !== actor.home) actor.back = clock + between(16, 42);
  }
  return {
    spots, actors,
    get nav() { return nav; },
    get time() { return clock; },
    visit(id, spotId) {
      const actor = actors.get(id), spot = spots.find(s => s.id === spotId);
      if (!actor?.status.on || actor.status.state !== "waiting" || !spot || spot.kind === "desk" || spot.holder ||
          actor.phase !== "seated" || actor.target !== actor.home) return false;
      head(actor, spot, false);
      return true;
    },
    // people: [{id, slot}] for the seats shown now. Known assistants keep their place when the roster refreshes.
    sync(people) {
      const keep = new Set(people.map(p => p.id));
      for (const [id, actor] of actors) {
        if (keep.has(id)) continue;
        for (const spot of spots) if (spot.holder === id) spot.holder = null;
        actors.delete(id);
      }
      for (const person of people) {
        const home = spots[person.slot % seats.length];
        let actor = actors.get(person.id);
        if (actor && actor.home === home) continue;
        if (actor) for (const spot of spots) if (spot.holder === actor.id) spot.holder = null;
        actor = { id: person.id, home, status: { on: false, state: "waiting" }, stride: random() * 6, leave: clock + between(5, 90), back: 0, fresh: true };
        settle(actor, home);
        actors.set(person.id, actor);
      }
    },
    setStatus(id, status) {
      const actor = actors.get(id);
      if (!actor) return;
      const previous = actor.status;
      actor.status = { on: !!status.on, state: status.state };
      if (previous.state === "done" && status.state === "waiting") actor.leave = Math.min(actor.leave, clock + between(2, 6));
      // Some waiting assistants are already away from their desks when the office opens.
      if (actor.fresh) {
        actor.fresh = false;
        if (actor.status.on && actor.status.state === "waiting" && random() < .22 && away() < awayLimit()) {
          const open = spots.filter(s => s.kind !== "desk" && !s.holder);
          const spot = open[Math.floor(random() * open.length)];
          if (spot) {
            settle(actor, spot);
            if (!spot.sit) { actor.x = spot.door[0]; actor.z = spot.door[1]; }
            actor.back = clock + between(5, 30);
          }
        }
      }
    },
    update(dt) {
      clock += dt;
      for (let n = 0; n < 2 && planning.length; n++) {
        const actor = planning.shift();
        if (actors.get(actor.id) === actor && actor.phase === "plan") route(actor);
      }
      for (const actor of actors.values()) { decide(actor); move(actor, dt); }
    },
    setProps(next) {
      if (next === props) return;
      props = next; nav = createNav(props); survey();
      for (const actor of actors.values()) if (actor.phase === "walk") depart(actor);
    },
    place(id) {
      const actor = actors.get(id);
      if (!actor) return "";
      if (actor.at) return actor.at.place;
      return actor.target === actor.home ? "자리로 이동 중" : actor.target.place + "(으)로 이동 중";
    },
  };
}
