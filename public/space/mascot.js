import { el } from "../js/dom.js?v=2.3.0";

export const invitationAvatars = [
  ["antenna", "안테나 로봇"], ["beret", "초록 베레모"], ["keyring", "노란 열쇠고리"],
  ["apple", "사과 모자"], ["starcat", "별 고양이"], ["headset", "헤드폰 너구리"],
];
export const invitationAsset = id => "/space/invitation/" + id + ".webp";
export const mascotWalkRow = actor => actor.walking ? Math.floor(actor.distance / .78 * 4) % 4 : 4;
const allowed = new Set(invitationAvatars.map(([id]) => id));
const steps = [
  [-1, -1, "↖", "왼쪽 위"], [0, -1, "↑", "위"], [1, -1, "↗", "오른쪽 위"],
  [-1, 0, "←", "왼쪽"], null, [1, 0, "→", "오른쪽"],
  [-1, 1, "↙", "왼쪽 아래"], [0, 1, "↓", "아래"], [1, 1, "↘", "오른쪽 아래"],
];
const strolls = [[-8.1, 6.9], [-4.4, 5.9], [-11.6, 7.4], [-1.9, 2.75], [2.3, 2.75], [8.6, 2.75], [-6.4, 2.75], [5.3, 7.3],
  [12, 6.9], [-.9, -7.4], [-9.3, -1.2], [5.2, -1.2], [9, -4]];
const storyStart = [-4.75, 6.25];

export function createMascot(initial) {
  const avatar = allowed.has(initial) ? initial : "";
  const [x, z] = avatar ? storyStart : strolls[0];
  const actor = { avatar, x, z, dx: 0, dz: 1, distance: 0, walking: false };
  let route, leg = 0, rest = avatar ? 8 : 2 + Math.random() * 3;
  function stop() { actor.walking = false; actor.distance = 0; }
  return Object.assign(actor, {
    choose(id) {
      if (id !== "" && !allowed.has(id)) return;
      if (Boolean(actor.avatar) !== Boolean(id)) {
        [actor.x, actor.z] = id ? storyStart : strolls[0];
        route = null; rest = id ? 8 : 2; stop();
      }
      actor.avatar = id;
    },
    move(nav, dx, dz, instant = false) {
      if (!actor.avatar || !Number.isFinite(dx) || !Number.isFinite(dz) || !(dx || dz)) return false;
      const unit = 1.15 / Math.hypot(dx, dz), { x, z } = actor, tx = x + dx * unit, tz = z + dz * unit;
      // Manual steps end on open floor and keep their direction. An obstructed step stays put.
      if (!nav.free(tx, tz) || !nav.clear(x, z, tx, tz)) return false;
      if (instant) {
        actor.x = tx; actor.z = tz; actor.dx = dx; actor.dz = dz;
        route = null; rest = 8; stop();
        return true;
      }
      route = [[tx, tz]];
      leg = 0; rest = 8; actor.distance = 0;
      return true;
    },
    advance(nav, dt) {
      if (!route) {
        stop();
        if ((rest -= dt) > 0) return;
        const [x, z] = strolls[Math.floor(Math.random() * strolls.length)];
        const goal = nav.nearest(x, z), from = nav.nearest(actor.x, actor.z);
        rest = 3 + Math.random() * 6;
        if (!goal || !from || Math.hypot(goal[0] - from[0], goal[1] - from[1]) < 1.5) return;
        route = nav.path(from[0], from[1], goal[0], goal[1]); leg = 0;
        if (!route) return;
      }
      let budget = 1.3 * dt;
      while (budget > 0 && leg < route.length) {
        const [x, z] = route[leg], dx = x - actor.x, dz = z - actor.z, distance = Math.hypot(dx, dz);
        if (distance <= 1e-6) leg++;
        else {
          const step = Math.min(budget, distance);
          actor.dx = dx; actor.dz = dz; actor.walking = true; actor.distance += step;
          if (step === distance) { actor.x = x; actor.z = z; leg++; }
          else { actor.x += dx * step / distance; actor.z += dz * step / distance; }
          budget -= step;
        }
      }
      if (leg >= route.length) route = null;
    },
    stop,
    clearRoute() { route = null; stop(); },
    reset() { route = null; [actor.x, actor.z] = actor.avatar ? storyStart : strolls[0]; stop(); },
  });
}

export function mascotControls(mascot, select, move) {
  const options = [["", "기본 구름송이"], ...invitationAvatars];
  const picker = el("select", { "aria-label": "걷는 캐릭터 선택" },
    ...options.map(([value, text]) => el("option", { value, text })));
  const status = el("div", { className: "mascot-feedback", role: "status" });
  const keys = el("fieldset", { className: "mascot-directions", "aria-label": "캐릭터 이동 방향" },
    ...steps.map(step => step ? el("button", { type: "button", text: step[2],
      "aria-label": step[3] + " 방향 한 걸음", onClick: () => {
        status.textContent = move(step[0], step[1]) ? "" : "이 방향으로 이동할 수 없습니다.";
      } }) : el("span", { "aria-hidden": "true" })));
  function refresh() { picker.value = mascot.avatar; keys.disabled = !mascot.avatar; }
  picker.onchange = () => { select(picker.value); status.textContent = ""; refresh(); };
  const panel = el("details", { className: "mascot-controls" },
    el("summary", { text: "캐릭터" }), el("div", { className: "mascot-picker" }, picker, keys, status));
  refresh();
  return { panel, refresh };
}
