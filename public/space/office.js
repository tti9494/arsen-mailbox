// Full-screen office: the same wooden room as studio.js, drawn every frame with a camera the user can move.
// Assistants walk, sit and work according to the state room.js passes in; office-sim.js decides the routes.
import { buildOffice } from "./model.js";
import { zones } from "./layout.js";
import { characterLook, createCharacters } from "./office-characters.js";
import { cameraMatrix, depthFrag, depthVert, link, roomFragment, vert } from "./studio.js";
import { createSim } from "./office-sim.js";
import { mascotBillboard } from "./mascot-billboard.js?v=1";

const ringVert = `#version 300 es
layout(location=0) in vec2 corner;uniform mat4 camera;uniform vec3 center;uniform float size;out vec2 q;
void main(){q=vec2(corner.x*2.,corner.y*2.-1.);gl_Position=camera*vec4(center+vec3(corner.x,0.,corner.y-.5)*size,1.);}`;
const ringFrag = `#version 300 es
precision mediump float;in vec2 q;uniform vec4 tint;uniform float inner;out vec4 color;
void main(){float r=length(q),band=smoothstep(inner-.1,inner,r)*(1.-smoothstep(.9,1.,r));if(band<.01)discard;color=vec4(tint.rgb,tint.a*band);}`;

const fov = 24 * Math.PI / 180, tanHalf = Math.tan(fov / 2), actorHeight = 1.21;
const whole = [-13.6, -8.9, 13.6, 8.9], nearest = 8, farthest = 80;
const rings = { called: [.95, .78, .6, .9], working: [.42, .86, .8, .9], done: [.55, .93, .56, .95], unknown: [.8, .8, .8, .6] };
const mix = (a, b, t) => a + (b - a) * t;

export async function createOffice(canvas, layer, hooks = {}) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: !hooks.touch, depth: true });
  if (!gl) throw Error("WebGL 2를 사용할 수 없습니다.");
  const reducedMotion = matchMedia("(prefers-reduced-motion:reduce)");
  const zoomLimit = hooks.touch ? 110 : farthest;
  let scene = hooks.scene || {};
  const sim = createSim({ props: scene.props });
  const sceneShader = hooks.touch ? roomFragment(1, 4) : roomFragment();
  const mesh = link(gl, vert, sceneShader), depth = link(gl, depthVert, depthFrag), drawCharacters = createCharacters(gl), ring = link(gl, ringVert, ringFrag);
  const sun = cameraMatrix(0, 0, 0, -118, 55, 18, 17).m;
  function texture(filter, fill) {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    fill();
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return made;
  }
  const depthMap = size => texture(gl.NEAREST, () =>
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null));
  const shadow = depthMap(2048), heights = depthMap(1024);
  const target = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow, 0);
  gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error("그림자 버퍼 초기화 실패");
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.enable(gl.DEPTH_TEST);
  const shape = (data, size, stride = 0, layout = [[0, size, 0]]) => {
    const vao = gl.createVertexArray(), buffer = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (const [slot, width, offset] of layout) { gl.enableVertexAttribArray(slot); gl.vertexAttribPointer(slot, width, gl.FLOAT, false, stride, offset); }
    return { vao, buffer, count: data.length / (stride ? stride / 4 : size) };
  };
  const quad = shape(new Float32Array([-.5, 0, .5, 0, .5, 1, -.5, 0, .5, 1, -.5, 1]), 2);
  const mascot = hooks.mascot, billboard = mascot && mascotBillboard(gl, quad);
  let room;
  function load(next) {
    scene = next || {};
    if (room) { gl.deleteBuffer(room.buffer); gl.deleteVertexArray(room.vao); }
    room = shape(buildOffice(scene), 10, 40, [[0, 3, 0], [1, 3, 12], [2, 3, 24], [3, 1, 36]]);
    gl.useProgram(depth.p); gl.bindVertexArray(room.vao); gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.uniform4f(depth.u.clipArea, -99, -99, 99, 99);
    for (const [map, size, matrix] of [[shadow, 2048, sun], [heights, 1024, cameraMatrix(0, 0, 0, 0, 90, 14, 9).m]]) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, map, 0);
      gl.viewport(0, 0, size, size); gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(depth.u.sun, false, matrix); gl.drawArrays(gl.TRIANGLES, 0, room.count);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    sim.setProps(scene.props);
    mascot?.clearRoute();
  }
  load(scene);

  // Camera: an orbit around a point on the floor. `goal` is where the user steers; `eye` follows it smoothly.
  const home = { x: 0, z: .15, yaw: -13 * Math.PI / 180, pitch: 48 * Math.PI / 180 };
  const goal = { ...home, dist: 34 }, eye = { ...goal };
  let insets = { left: 0, right: 0, top: 0, bottom: 0 }, margin = { ...insets }, width = 1, height = 1, lensY = tanHalf, follow = "";
  function matrices(cam, edge = insets) {
    const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw), sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch);
    const right = [cy, 0, -sy], up = [-sy * sp, cp, -cy * sp], back = [sy * cp, sp, cy * cp];
    const from = [cam.x + back[0] * cam.dist, .6 + back[1] * cam.dist, cam.z + back[2] * cam.dist];
    const aspect = width / height, near = Math.max(.3, cam.dist * .06), far = cam.dist + 70;
    const shift = [(edge.left - edge.right) / width, (edge.bottom - edge.top) / height];
    const m = new Float32Array(16), dot = v => v[0] * from[0] + v[1] * from[1] + v[2] * from[2];
    const rows = [[1 / (lensY * aspect), 0, -shift[0], 0], [0, 1 / lensY, -shift[1], 0],
      [0, 0, (far + near) / (near - far), 2 * far * near / (near - far)], [0, 0, -1, 0]];
    const lens = [[...right, -dot(right)], [...up, -dot(up)], [...back, -dot(back)], [0, 0, 0, 1]];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += rows[r][k] * lens[k][c];
      m[c * 4 + r] = sum;
    }
    return { m, right, up, back, from, shift, aspect };
  }
  const clip = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[3] * x + m[7] * y + m[11] * z + m[15]];
  function distanceFor([l, k, r, f], yaw, pitch) {
    const spanX = 1 - (margin.left + margin.right) / width, spanY = 1 - (margin.top + margin.bottom) / height;
    let low = 3, high = 110;
    for (let i = 0; i < 24; i++) {
      const dist = (low + high) / 2, { m, shift } = matrices({ x: (l + r) / 2, z: (k + f) / 2, yaw, pitch, dist }, margin);
      const inside = [[l, k], [r, k], [l, f], [r, f]].every(([x, z]) => [0, 1.9].every(y => {
        const [cx, cy, cw] = clip(m, x, y, z);
        return cw > 0 && Math.abs(cx / cw - shift[0]) < spanX * .97 && Math.abs(cy / cw - shift[1]) < spanY * .93;
      }));
      if (inside) high = dist; else low = dist;
    }
    return high;
  }
  // `framed` holds the last automatic framing until the user steers; a panel that opens meanwhile reframes it.
  let framed = null;
  function frameOn(bounds, yaw = home.yaw, pitch = home.pitch) {
    follow = ""; framed = [bounds, yaw, pitch];
    Object.assign(goal, { x: (bounds[0] + bounds[2]) / 2, z: (bounds[1] + bounds[3]) / 2, yaw, pitch, dist: distanceFor(bounds, yaw, pitch) });
  }
  function ground(px, py, level = .03) {
    const cam = matrices(eye), nx = px * 2 / width - 1 - cam.shift[0], ny = 1 - py * 2 / height - cam.shift[1];
    const dir = [0, 1, 2].map(i => -cam.back[i] + cam.right[i] * nx * lensY * cam.aspect + cam.up[i] * ny * lensY);
    if (dir[1] > -.02) return null;
    const t = (level - cam.from[1]) / dir[1];
    return [cam.from[0] + dir[0] * t, cam.from[2] + dir[2] * t];
  }

  let people = [], states = new Map(), selected = "", time = 0, previous = 0, raf = 0, alive = true, frames = 0, rate = 0, stamp = 0;
  let sampleStart = 0, sampleFrames = 0, slowWindows = 0;
  function resetSample() { sampleStart = sampleFrames = slowWindows = 0; }
  const looks = new Map(), tags = new Map(), speech = new Map(), drawn = [];
  function look(id) {
    if (!looks.has(id)) looks.set(id, { gait: 0, phase: Math.random() * 6, state: "", since: 0 });
    return looks.get(id);
  }
  function tag(id) {
    if (tags.has(id)) return tags.get(id);
    const pin = document.createElement("button"), emote = document.createElement("span"), bubble = document.createElement("div");
    pin.type = "button"; pin.className = "live-pin"; pin.dataset.id = id;
    pin.onclick = () => hooks.onSelect?.(id);
    emote.className = "live-emote"; emote.setAttribute("aria-hidden", "true");
    bubble.className = "live-bubble"; bubble.hidden = true;
    layer.append(bubble, emote, pin);
    const made = { pin, emote, bubble, text: "" };
    tags.set(id, made);
    return made;
  }
  function resize() {
    const ratio = hooks.touch ? 1 : Math.min(devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    if (w !== width || h !== height) {
      const initial = width <= 50;
      width = w; height = h;
      // Keep the horizontal field of view on a portrait phone so the whole room fits at normal camera distance.
      lensY = hooks.touch ? tanHalf / Math.min(1, width / height) : tanHalf;
      if (width > 50 && initial) { frameOn(whole); Object.assign(eye, goal); }
      else if (framed && hooks.touch) frameOn(...framed);
      resetSample();
    }
    const pixelsWide = Math.round(width * ratio), pixelsHigh = Math.round(height * ratio);
    if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
      canvas.width = pixelsWide; canvas.height = pixelsHigh;
    }
  }
  const held = new Set();
  function steer(dt) {
    const tracked = follow && sim.actors.get(follow);
    if (tracked) { goal.x = tracked.x; goal.z = tracked.z; }
    if (held.size) {
      framed = null;
      const pace = goal.dist * .7 * dt, sy = Math.sin(goal.yaw), cy = Math.cos(goal.yaw);
      const along = (held.has("w") || held.has("arrowup") ? 1 : 0) - (held.has("s") || held.has("arrowdown") ? 1 : 0);
      const across = (held.has("d") || held.has("arrowright") ? 1 : 0) - (held.has("a") || held.has("arrowleft") ? 1 : 0);
      if (along || across) { follow = ""; goal.x += (across * cy - along * sy) * pace; goal.z += (-across * sy - along * cy) * pace; }
      goal.yaw += ((held.has("e") ? 1 : 0) - (held.has("q") ? 1 : 0)) * dt * 1.3;
      goal.dist *= Math.exp(((held.has("-") || held.has("_") ? 1 : 0) - (held.has("=") || held.has("+") ? 1 : 0)) * dt * 1.4);
    }
    goal.x = Math.max(-14, Math.min(14, goal.x)); goal.z = Math.max(-10, Math.min(10, goal.z));
    goal.pitch = Math.max(.21, Math.min(1.45, goal.pitch)); goal.dist = Math.max(nearest, Math.min(zoomLimit, goal.dist));
    const k = reducedMotion.matches ? 1 : 1 - Math.exp(-dt * 9);
    for (const key of ["x", "z", "yaw", "pitch", "dist"]) eye[key] = mix(eye[key], goal[key], k);
    for (const side of ["left", "right", "top", "bottom"]) insets[side] = mix(insets[side], margin[side], k);
  }

  const host = { person:{on:true}, style:{look:10, gait:0, phase:0}, hip:.61,
    body:{x:-8.1,z:6.05,yaw:Math.PI*.80,sit:1,stride:0} };
  function paint() {
    const cam = matrices(eye), { m, back } = cam;
    const moving = !reducedMotion.matches;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const light = scene.light || [1, 1, 1], blocks = scene.props === "blocks" ? 1 : 0;
    gl.useProgram(mesh.p); gl.bindVertexArray(room.vao);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, heights);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.uniform1i(mesh.u.shadows, 0); gl.uniform1i(mesh.u.heights, 1);
    gl.uniform3fv(mesh.u.roomLight, light); gl.uniform1f(mesh.u.blocks, blocks);
    gl.uniform4f(mesh.u.clipArea, -99, -99, 99, 99);
    gl.uniformMatrix4fv(mesh.u.sun, false, sun); gl.uniformMatrix4fv(mesh.u.camera, false, m);
    gl.drawArrays(gl.TRIANGLES, 0, room.count);

    drawn.length = 0;
    for (const person of people) {
      const body = sim.actors.get(person.id);
      if (!body) continue;
      const style = look(person.id), state = states.get(person.id)?.state || "waiting";
      style.look = person.character;
      if (style.state !== state) { style.state = state; style.since = time; }
      style.gait = moving ? mix(style.gait, body.speed > 0 ? 1 : 0, .18) : 0;
      const working = moving && state === "working" && body.at === body.home, beat = time - style.since;
      let lift = .04 * Math.abs(Math.sin(body.stride)) * style.gait;
      if (moving && body.speed === 0) {
        lift += working ? .011 * Math.sin(time * 11 + style.phase) : .007 * Math.sin(time * 1.7 + style.phase);
        if (state === "done" && beat < 1.3) lift += .13 * Math.abs(Math.sin(beat * 7.2)) * (1 - beat / 1.3);
      }
      const hip = body.y + lift;
      drawn.push({ person, body, style, state, working, hip, film: "3D",
        deep: (body.x - cam.from[0]) * -back[0] + (hip - cam.from[1]) * -back[1] + (body.z - cam.from[2]) * -back[2] });
    }
    const illustrated = billboard?.load(mascot.avatar);
    if (!illustrated) drawn.push(host);
    drawCharacters(drawn,m,light,time);
    if (!illustrated) drawn.pop();

    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    if (illustrated) billboard.paint(mascot, m, eye.yaw);
    gl.useProgram(ring.p); gl.bindVertexArray(quad.vao); gl.uniformMatrix4fv(ring.u.camera, false, m);
    for (const { person, body, state, style } of drawn) {
      const beat = time - style.since, tint = rings[state];
      const circle = (size, inner, colour) => {
        gl.uniform3f(ring.u.center, body.x, .034, body.z); gl.uniform1f(ring.u.size, size); gl.uniform1f(ring.u.inner, inner);
        gl.uniform4fv(ring.u.tint, colour); gl.drawArrays(gl.TRIANGLES, 0, 6);
      };
      circle(.74, -.2, [.13,.07,.035,.22]);
      if (person.id === selected) circle(1.36, .8, [1, .94, .75, .95]);
      if (!tint || !person.on) continue;
      if (!moving) circle(1.12, .7, tint);
      else if (state === "done") { if (beat < 2.2) circle(.9 + beat * .9, .78, [tint[0], tint[1], tint[2], tint[3] * (1 - beat / 2.2)]); }
      else circle(1.12 + .1 * Math.sin(time * (state === "working" ? 5 : 2.4)), .7, tint);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    return cam;
  }

  function label(cam) {
    const live = new Set(), quotes = [];
    for (const { person, body, state, hip, deep } of drawn) {
      const made = tag(person.id);
      live.add(person.id);
      const [cx, cy, cw] = clip(cam.m, body.x, .08, body.z), head = clip(cam.m, body.x, hip + actorHeight * .93, body.z);
      const px = (cx / cw + 1) * width / 2, py = (1 - cy / cw) * height / 2, top = (1 - head[1] / head[2]) * height / 2;
      const shown = cw > 0 && px > -40 && px < width + 40 && py > -20 && py < height + 60;
      const status = states.get(person.id), text = person.name + (state !== "waiting" && status ? " · " + status.label : "");
      if (made.text !== text) { made.text = text; made.pin.textContent = text; made.pin.title = text + " · " + sim.place(person.id); }
      made.pin.dataset.state = state;
      made.pin.dataset.active = String(person.id === selected);
      made.emote.dataset.state = body.speed > 0 && state === "waiting" ? "walk" : state;
      const order = String(100000 - Math.round(deep * 100));
      for (const node of [made.pin, made.emote, made.bubble]) { node.style.display = shown ? "" : "none"; node.style.zIndex = order; }
      if (!shown) continue;
      made.pin.style.transform = "translate(" + px.toFixed(1) + "px," + py.toFixed(1) + "px) translate(-50%,0)";
      made.emote.style.transform = "translate(" + px.toFixed(1) + "px," + top.toFixed(1) + "px) translate(-50%,-100%)";
      const words = speech.get(person.id);
      if (!words || time > words.until) { speech.delete(person.id); made.bubble.hidden = true; }
      else {
        if (made.bubble.textContent !== words.text) { made.bubble.textContent = words.text; made.size = null; }
        made.bubble.hidden = false;
        made.size ||= [made.bubble.offsetWidth, made.bubble.offsetHeight];
        const half = made.size[0] / 2 + 6;
        quotes.push({ made, x: Math.max(insets.left + half, Math.min(width - insets.right - half, px)), y: Math.max(insets.top + made.size[1], top - 20), deep });
      }
    }
    // Nearer speakers keep their place; a bubble that would cover another one moves up.
    quotes.sort((a, b) => a.deep - b.deep);
    for (const [i, quote] of quotes.entries()) {
      const [w, h] = quote.made.size;
      for (let turn = 0; turn < 4; turn++) {
        const hit = quotes.slice(0, i).find(other => Math.abs(other.x - quote.x) < (other.made.size[0] + w) / 2 + 4 && quote.y > other.y - other.made.size[1] - 6 && quote.y - h < other.y + 6);
        if (!hit) break;
        quote.y = hit.y - hit.made.size[1] - 12;
      }
      quote.made.bubble.style.transform = "translate(" + quote.x.toFixed(1) + "px," + Math.max(insets.top + h, quote.y).toFixed(1) + "px) translate(-50%,-100%)";
    }
    for (const [id, made] of tags) {
      if (live.has(id)) continue;
      made.pin.remove(); made.emote.remove(); made.bubble.remove(); tags.delete(id); looks.delete(id); speech.delete(id);
    }
  }

  function frame(now) {
    if (!alive) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(.05, Math.max(0, (now - previous) / 1000));
    previous = now;
    if (!hooks.touch) resize();
    if (document.hidden || height < 20 || gl.isContextLost()) return;
    time += dt;
    if (!reducedMotion.matches) {
      sim.update(dt);
      if (mascot?.avatar) mascot.advance(sim.nav, dt);
    } else mascot?.stop();
    steer(dt);
    label(paint());
    frames++;
    if (now - stamp > 500) {
      rate = Math.round(frames * 1000 / (now - stamp)); frames = 0; stamp = now;
      const tally = { seated: 0, standing: 0, walk: 0, sit: 0, rise: 0, plan: 0 };
      for (const body of sim.actors.values()) tally[body.phase]++;
      canvas.dataset.live = JSON.stringify({ ready: true, fps: rate, actors: sim.actors.size, ...tally, follow, scene: scene.props || "",
        camera: [eye.x, eye.z, eye.yaw, eye.pitch, eye.dist].map(v => Math.round(v * 100) / 100),
        people: drawn.map(d => ({ id: d.person.id, name: d.person.name, state: d.state, phase: d.body.phase, place: sim.place(d.person.id),
          x: Math.round(d.body.x * 100) / 100, z: Math.round(d.body.z * 100) / 100, film: d.film })) });
    }
    if (hooks.touch) {
      if (sampleStart && now - sampleStart >= 2000) {
        slowWindows = sampleFrames * 1000 / (now - sampleStart) < 18 ? slowWindows + 1 : 0;
        sampleStart = now; sampleFrames = 0;
        if (slowWindows === 3) hooks.onSlow?.();
      }
      if (!sampleStart) sampleStart = now;
      sampleFrames++;
    }
  }

  // Pointer: drag turns, right or Shift drag slides, wheel and pinch zoom, a plain click picks an assistant.
  const touches = new Map();
  let drag = null, pinch = 0;
  const local = event => { const box = canvas.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
  function slide(dx, dy) {
    const unit = eye.dist * lensY * 2 / height, sy = Math.sin(eye.yaw), cy = Math.cos(eye.yaw), depth = unit / Math.max(.35, Math.sin(eye.pitch));
    follow = ""; framed = null;
    goal.x -= dx * unit * cy + dy * depth * sy; goal.z -= -dx * unit * sy + dy * depth * cy;
  }
  function down(event) {
    canvas.setPointerCapture(event.pointerId);
    touches.set(event.pointerId, local(event));
    drag = { start: local(event), last: local(event), moved: false, pan: event.button === 2 || event.button === 1 || event.shiftKey };
    if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); }
    canvas.focus({ preventScroll: true });
  }
  function moved(event) {
    if (!touches.has(event.pointerId) || !drag) return;
    const point = local(event), dx = point[0] - drag.last[0], dy = point[1] - drag.last[1];
    touches.set(event.pointerId, point);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()], gap = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) { framed = null; goal.dist *= pinch / Math.max(20, gap); }
      pinch = gap; slide(dx / 2, dy / 2); drag.moved = true; drag.last = point;
      return;
    }
    if (!drag.moved && Math.hypot(point[0] - drag.start[0], point[1] - drag.start[1]) < 5) return;
    drag.moved = true; drag.last = point;
    if (drag.pan) slide(dx, dy);
    else { framed = null; goal.yaw -= dx * .0052; goal.pitch += dy * .0042; }
  }
  function pick(x, y) {
    let best = null, reach = Infinity;
    const cam = matrices(eye);
    for (const { person, body, hip } of drawn) {
      const [cx, cy, cw] = clip(cam.m, body.x, hip + actorHeight * .45, body.z);
      if (cw <= 0) continue;
      const px = (cx / cw + 1) * width / 2, py = (1 - cy / cw) * height / 2, radius = actorHeight * .56 * height / (2 * lensY * cw);
      const distance = Math.hypot(px - x, (py - y) * .8);
      if (distance < Math.max(14, radius) && cw < reach) { reach = cw; best = person.id; }
    }
    return best;
  }
  function up(event) {
    const plain = drag && !drag.moved && touches.size === 1;
    touches.delete(event.pointerId);
    if (touches.size < 2) pinch = 0;
    if (plain) { const id = pick(...local(event)); if (id) hooks.onSelect?.(id); }
    if (!touches.size) drag = null;
  }
  function wheel(event) {
    event.preventDefault();
    const before = goal.dist, point = ground(...local(event));
    framed = null;
    goal.dist = Math.max(nearest, Math.min(zoomLimit, goal.dist * Math.exp(event.deltaY * (event.ctrlKey ? .01 : .0013))));
    // Zooming in pulls the view towards the pointer, unless the view is following an assistant.
    if (point && !follow && goal.dist < before) { const pull = 1 - goal.dist / before; goal.x += (point[0] - goal.x) * pull; goal.z += (point[1] - goal.z) * pull; }
  }
  function twice(event) {
    const [x, y] = local(event), id = pick(x, y), point = ground(x, y);
    framed = null;
    if (id) { follow = id; goal.dist = Math.min(goal.dist, 15); hooks.onSelect?.(id); }
    else if (point) { follow = ""; goal.x = point[0]; goal.z = point[1]; goal.dist = Math.min(goal.dist, 20); }
  }
  const keys = new Set(["w", "a", "s", "d", "q", "e", "arrowup", "arrowdown", "arrowleft", "arrowright", "-", "_", "=", "+"]);
  function key(event) {
    const name = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.type === "keyup") { held.delete(name); return; }
    if (name === "0" || name === "home") { frameOn(whole); event.preventDefault(); return; }
    if (keys.has(name)) { held.add(name); event.preventDefault(); }
  }
  const menu = event => event.preventDefault(), blur = () => held.clear();
  canvas.tabIndex = 0;
  canvas.addEventListener("pointerdown", down); canvas.addEventListener("pointermove", moved);
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", wheel, { passive: false }); canvas.addEventListener("dblclick", twice);
  canvas.addEventListener("contextmenu", menu); canvas.addEventListener("keydown", key); canvas.addEventListener("keyup", key);
  canvas.addEventListener("blur", blur);
  const resizeObserver = hooks.touch ? new ResizeObserver(resize) : null;
  if (resizeObserver) {
    document.addEventListener("visibilitychange", resetSample);
    resize(); resizeObserver.observe(canvas);
  }
  raf = requestAnimationFrame(frame);

  return {
    moveMascot(dx, dy) {
      if (!mascot || document.hidden) return false;
      const c = Math.cos(eye.yaw), s = Math.sin(eye.yaw);
      return mascot.move(sim.nav, dx*c+dy*s, -dx*s+dy*c, reducedMotion.matches);
    },
    sim,
    // people: the seats shown now. states: Map(id → {state, label}) from the room's own records.
    update(next) {
      people = next.people.map(person => ({...person, character:characterLook(person)})); states = next.states; selected = next.selected || "";
      sim.sync(people);
      for (const person of people) sim.setStatus(person.id, { on: person.on, state: states.get(person.id)?.state || "waiting" });
    },
    // At most four quotes show at once; a newer one replaces the oldest.
    say(id, text, seconds = 9) {
      if (!sim.actors.has(id)) return;
      speech.delete(id); speech.set(id, { text, until: time + seconds });
      while (speech.size > 4) speech.delete(speech.keys().next().value);
    },
    setScene(next) { load(next); },
    // Panels cover the edges. The view centre slides into the open part; `now` skips the slide.
    setInsets(next, now = false) {
      margin = { ...margin, ...next };
      if (now) insets = { ...margin };
      if (framed && width > 50) frameOn(...framed);
    },
    overview() { frameOn(whole); },
    zone(id) {
      const area = zones.find(z => z.id === id);
      if (area) frameOn(area.bounds, home.yaw, 40 * Math.PI / 180); else frameOn(whole);
    },
    focus(id, track = false, distance = 15) {
      const body = sim.actors.get(id);
      if (!body) return;
      follow = track ? id : ""; framed = null;
      Object.assign(goal, { x: body.x, z: body.z, dist: Math.min(goal.dist, distance), pitch: Math.min(goal.pitch, .62) });
    },
    follow(id) { follow = sim.actors.has(id) ? id : ""; if (follow) { framed = null; goal.dist = Math.min(goal.dist, 17); } },
    following: () => follow,
    place: id => sim.place(id),
    dispose() {
      alive = false; cancelAnimationFrame(raf);
      billboard?.dispose();
      canvas.removeEventListener("pointerdown", down); canvas.removeEventListener("pointermove", moved);
      canvas.removeEventListener("pointerup", up); canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel); canvas.removeEventListener("dblclick", twice);
      canvas.removeEventListener("contextmenu", menu); canvas.removeEventListener("keydown", key); canvas.removeEventListener("keyup", key);
      canvas.removeEventListener("blur", blur);
      if (resizeObserver) {
        resizeObserver.disconnect();
        document.removeEventListener("visibilitychange", resetSample);
      }
      for (const made of tags.values()) { made.pin.remove(); made.emote.remove(); made.bubble.remove(); }
      tags.clear();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
