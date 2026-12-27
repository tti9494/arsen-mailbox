// 새 디자인 첫 방문 때 한 번만, 예전에 고른 색과 밝기를 테마 가 + 어둡게로 옮긴다.
// 옛 값은 이 기기에 따로 남겨 "예전 모습으로"에 쓴다. 글자 크기, 줄 간격, 보내기 키, 알림은 건드리지 않는다.
const PREFS = "arsen.mailbox.v2.chat_prefs", THEME = "arsen.mailbox.v2.theme", LAYOUT = "arsen.mailbox.v2.workspace.", MOVED = "arsen.mailbox.v2.look_moved";
const parse = (text) => { try { const v = JSON.parse(text); return v && typeof v === "object" ? v : {}; } catch { return {}; } };

export function moveToNewLook(storage = window.localStorage) {
  if (storage.getItem(MOVED) !== null) return;
  const prefs = parse(storage.getItem(PREFS)), theme = storage.getItem(THEME), sides = {};
  // 나, 다는 새 디자인에서만 고를 수 있으므로 이미 직접 고른 사람이다.
  if (prefs.look === "na" || prefs.look === "da") { storage.setItem(MOVED, "{}"); return; }
  for (const key of Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k) => k?.startsWith(LAYOUT))) {
    const layout = parse(storage.getItem(key)), side = layout.sidebar ?? (layout.sidebarOpen === false ? "rail" : "open");
    if (side !== "open") sides[key.slice(LAYOUT.length)] = side;
  }
  const skin = prefs.skin ?? "arsen", accent = prefs.accent ?? "teal";
  const changed = skin !== "arsen" || accent !== "teal" || (theme !== null && theme !== "dark") || Object.keys(sides).length > 0;
  // 옛 값을 먼저 남긴다. 남기지 못하면 아무것도 바꾸지 않는다.
  storage.setItem(MOVED, JSON.stringify(changed ? { old: { skin, accent, theme, sides }, tell: true } : {}));
  if (!changed) return;
  if (storage.getItem(PREFS) !== null) storage.setItem(PREFS, JSON.stringify({ ...prefs, look: "ga", skin: "arsen", accent: "teal" }));
  if (theme !== null) storage.setItem(THEME, "dark");
  for (const id of Object.keys(sides)) storage.setItem(LAYOUT + id, JSON.stringify({ ...parse(storage.getItem(LAYOUT + id)), sidebar: "open" }));
}

/** 옮기기 전 모습 { skin, accent, theme, sides }. 옮긴 적이 없으면 null. */
export function oldLook(storage) {
  try { return parse((storage ?? window.localStorage).getItem(MOVED)).old ?? null; } catch { return null; }
}

/** 바뀌었다는 안내를 보일 차례인가. 한 번 묻고 나면 다시 보이지 않는다. */
export function takeLookNotice(storage) {
  try {
    storage ??= window.localStorage;
    const { tell, ...rest } = parse(storage.getItem(MOVED));
    if (tell) storage.setItem(MOVED, JSON.stringify(rest));
    return tell === true;
  } catch { return false; }
}

/** "이 기기 지우기": 옛 옆 목록 값에는 공간 번호가 들어 있어 함께 비운다. 옮겼다는 표시와 옛 색은 남긴다. */
export function forgetOldSides(storage = window.localStorage) {
  const moved = parse(storage.getItem(MOVED));
  if (moved.old?.sides) storage.setItem(MOVED, JSON.stringify({ ...moved, old: { ...moved.old, sides: {} } }));
}
