import { el } from "../js/dom.js?v=2.3.0";

export const invitationAvatars = [
  ["antenna", "안테나 로봇"], ["beret", "초록 베레모"], ["keyring", "노란 열쇠고리"],
  ["apple", "사과 모자"], ["starcat", "별 고양이"], ["headset", "헤드폰 너구리"],
];
export const invitationAsset = id => "/space/invitation/gait-cb69c4b5/" + id + ".webp";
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
  let route, leg = 0, rest = avatar ? 8 : 2 + Math.random() * 3, driven = false;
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
    // 방향 키나 방향 패드를 누르고 있는 동안 그 방향으로 걷는다. 막힌 쪽은 축 하나만 따라 미끄러진다.
    drive(nav, dx, dz, dt) {
      if (!actor.avatar || !(dx || dz)) return false;
      const length = Math.hypot(dx, dz), pace = 2.3 * dt;
      route = null; rest = 8; driven = true;
      for (const [ux, uz] of [[dx / length, dz / length], [Math.sign(dx), 0], [0, Math.sign(dz)]]) {
        if (!ux && !uz) continue;
        const tx = actor.x + ux * pace, tz = actor.z + uz * pace;
        if (!nav.free(tx, tz) || !nav.clear(actor.x, actor.z, tx, tz)) continue;
        actor.x = tx; actor.z = tz; actor.dx = dx; actor.dz = dz; actor.walking = true; actor.distance += pace;
        return true;
      }
      actor.dx = dx; actor.dz = dz; stop();
      return false;
    },
    advance(nav, dt) {
      // 방금 방향 키로 걸은 프레임에는 걸음을 멈추지 않는다.
      if (driven) { driven = false; return; }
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

// options.pad: { shown(), show(on) } 가 있으면 화면 방향 패드를 켜고 끄는 선택 상자를 함께 둔다.
export function mascotControls(mascot, select, move, options = {}) {
  const choices = [["", "기본 구름송이"], ...invitationAvatars];
  const picker = el("select", { "aria-label": "걷는 캐릭터 선택" },
    ...choices.map(([value, text]) => el("option", { value, text })));
  const status = el("div", { className: "mascot-feedback", role: "status" });
  const keys = el("fieldset", { className: "mascot-directions", "aria-label": "캐릭터 이동 방향" },
    ...steps.map(step => step ? el("button", { type: "button", text: step[2],
      "aria-label": step[3] + " 방향 한 걸음", onClick: () => {
        status.textContent = move(step[0], step[1]) ? "" : "이 방향으로 이동할 수 없습니다.";
      } }) : el("span", { "aria-hidden": "true" })));
  const padBox = options.pad && el("input", { type: "checkbox", onChange: () => options.pad.show(padBox.checked) });
  const padRow = padBox && el("label", { className: "mascot-pad-option" }, padBox, "화면에 방향 패드 두기");
  const hint = el("p", { className: "mascot-hint", text: "캐릭터를 고르면 방향키나 WASD로 걷습니다. 두 키를 함께 누르면 대각선입니다." });
  function refresh() {
    picker.value = mascot.avatar; keys.disabled = !mascot.avatar;
    if (padBox) { padBox.checked = options.pad.shown(); padBox.disabled = !mascot.avatar; }
  }
  picker.onchange = () => { select(picker.value); status.textContent = ""; refresh(); };
  const panel = el("details", { className: "mascot-controls" },
    el("summary", { text: "캐릭터" }), el("div", { className: "mascot-picker" }, picker, keys, padRow, hint, status));
  refresh();
  return { panel, refresh };
}

// 화면 기준 방향(dx 오른쪽, dy 아래)을 시점 yaw 의 바닥 좌표(wx, wz)로 바꾼다.
export function padToWorld(dx, dy, yaw = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [dx * c + dy * s, -dx * s + dy * c];
}
export function safeSetPointerCapture(target, pointerId) {
  if (!target || typeof target.setPointerCapture !== "function" || !Number.isInteger(pointerId)) return false;
  try { target.setPointerCapture(pointerId); return true; } catch { return false; }
}
export function safeReleasePointerCapture(target, pointerId) {
  if (!target || typeof target.releasePointerCapture !== "function" || !Number.isInteger(pointerId)) return false;
  try {
    if (typeof target.hasPointerCapture === "function" && !target.hasPointerCapture(pointerId)) return false;
    target.releasePointerCapture(pointerId);
    return true;
  } catch { return false; }
}
export const PAD_MIN_STEP_MS = 220;

// 마우스·터치로 걷게 하는 화면 방향 패드. 누르고 있는 동안 hold(dx, dy), 떼면 hold(0, 0)을 부른다.
// 짧은 탭도 최소 한 걸음(PAD_MIN_STEP_MS)은 걷고, setPointerCapture 미지원·합성 이벤트에서도 오류 없이 동작한다.
export function mascotPad(hold) {
  let activeButton = null, activePointer = null, captured = false, startedAt = 0, tapTimer = 0;
  const pointerClicks = new WeakSet();
  function detachWindow() {
    window.removeEventListener("pointerup", onWindowUp);
    window.removeEventListener("pointercancel", onWindowCancel);
    window.removeEventListener("blur", onWindowBlur);
  }
  function stopNow() {
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = 0; }
    if (activeButton) {
      pointerClicks.delete(activeButton);
      if (captured && activePointer != null) safeReleasePointerCapture(activeButton, activePointer);
    }
    activeButton = null; activePointer = null; captured = false;
    detachWindow();
    hold(0, 0);
  }
  function releasePointer(button, pointerId, immediate) {
    if (activeButton !== button) return;
    if (activePointer != null && pointerId != null && pointerId !== activePointer) return;
    if (immediate) pointerClicks.delete(button);
    if (captured && activePointer != null) safeReleasePointerCapture(button, activePointer);
    activeButton = null; activePointer = null; captured = false;
    detachWindow();
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = 0; }
    const elapsed = performance.now() - startedAt;
    if (!immediate && elapsed < PAD_MIN_STEP_MS) {
      tapTimer = setTimeout(() => { tapTimer = 0; if (!activeButton) hold(0, 0); }, Math.ceil(PAD_MIN_STEP_MS - elapsed));
    } else {
      hold(0, 0);
    }
  }
  function onWindowUp(event) { if (activeButton) releasePointer(activeButton, event.pointerId, false); }
  function onWindowCancel(event) { if (activeButton) releasePointer(activeButton, event.pointerId, true); }
  function onWindowBlur() { if (activeButton || tapTimer) stopNow(); }

  const node = el("div", { className: "mascot-pad", role: "group", "aria-label": "캐릭터 방향 패드", hidden: true },
    ...steps.map(step => {
      if (!step) return el("span", { "aria-hidden": "true" });
      const button = el("button", { type: "button", text: step[2], "aria-label": step[3] + " 방향으로 걷기" });
      button.addEventListener("contextmenu", event => event.preventDefault());
      button.addEventListener("pointerdown", event => {
        if (event.button) return;
        if (tapTimer) { clearTimeout(tapTimer); tapTimer = 0; }
        if (activeButton && activeButton !== button) {
          pointerClicks.delete(activeButton);
          if (captured && activePointer != null) safeReleasePointerCapture(activeButton, activePointer);
        }
        activeButton = button;
        activePointer = Number.isInteger(event.pointerId) ? event.pointerId : null;
        startedAt = performance.now();
        pointerClicks.add(button);
        hold(step[0], step[1]);
        captured = safeSetPointerCapture(button, event.pointerId);
        window.addEventListener("pointerup", onWindowUp);
        window.addEventListener("pointercancel", onWindowCancel);
        window.addEventListener("blur", onWindowBlur);
      });
      button.addEventListener("pointerup", event => releasePointer(button, event.pointerId, false));
      button.addEventListener("pointercancel", event => releasePointer(button, event.pointerId, true));
      button.addEventListener("lostpointercapture", event => {
        if (captured) releasePointer(button, event.pointerId, false);
      });
      // pointerdown 을 거친 뒤 들어오는 click 은 누른 시간과 상관없이 무시한다.
      // 키보드(Enter·Space, detail=0)나 pointerdown 없는 합성 click 에서만 한 걸음 걷는다.
      button.addEventListener("click", event => {
        if (event.detail && pointerClicks.has(button)) {
          pointerClicks.delete(button);
          return;
        }
        pointerClicks.delete(button);
        if (tapTimer) { clearTimeout(tapTimer); tapTimer = 0; }
        hold(step[0], step[1]);
        tapTimer = setTimeout(() => { tapTimer = 0; if (!activeButton) hold(0, 0); }, PAD_MIN_STEP_MS);
      });
      return button;
    }));
  return node;
}
