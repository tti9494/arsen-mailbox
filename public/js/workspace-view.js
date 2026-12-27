const viewKey = (id) => "arsen.mailbox.v2.room-views." + id;
const layoutKey = (id) => "arsen.mailbox.v2.workspace." + id;

function read(storage, key) {
  try { return JSON.parse(window[storage].getItem(key)) ?? {}; }
  catch { return {}; }
}

function write(storage, key, value) {
  try { window[storage].setItem(key, JSON.stringify(value)); return true; }
  catch { /* keep the in-memory view when storage is unavailable */ }
}

export function loadOwnerWorkspace(id, membersDefault) {
  const prefs = read("localStorage", layoutKey(id));
  const views = read("sessionStorage", viewKey(id));
  return {
    id, archived: new Set(Array.isArray(prefs.archived) ? prefs.archived.filter(v => typeof v === "string") : []),
    active: typeof prefs.active === "string" ? prefs.active : "",
    memberShare: Number.isFinite(prefs.memberShare) ? Math.max(35, Math.min(65, prefs.memberShare)) : 50,
    roomListOpen: prefs.roomListOpen !== false,
    // 예전에 접어 둔 사람은 좁은 띠를 보고 있었으므로 얼굴만 보이는 상태로 잇는다.
    sidebar: ["open", "rail", "hidden"].includes(prefs.sidebar) ? prefs.sidebar : prefs.sidebarOpen === false ? "rail" : "open",
    membersOpen: typeof prefs.membersOpen === "boolean" ? prefs.membersOpen : membersDefault,
    groups: { open: prefs.groups?.open !== false, archive: prefs.groups?.archive === true },
    views: new Map(Object.entries(views).filter(([, view]) =>
      typeof view?.text === "string" && view.text.length <= 2000)),
    attachments: new Map(),
  };
}

export function saveOwnerLayout(workspace) {
  const { id, archived, active, roomListOpen, sidebar, membersOpen, memberShare, groups } = workspace;
  write("localStorage", layoutKey(id), { archived: [...archived], active, roomListOpen, sidebar, membersOpen, memberShare, groups });
}

export function saveOwnerRoomViews(workspace) {
  write("sessionStorage", viewKey(workspace.id), Object.fromEntries(workspace.views));
}

export function clearOwnerRoomViews(workspace) {
  try { window.sessionStorage.removeItem(viewKey(workspace.id)); }
  catch { /* the current owner view is also cleared from memory */ }
}

const spaceViews = new Map();
const spaceKey = id => "arsen.mailbox.v2.room-space." + id;

export function roomSpaceView(id) {
  if (spaceViews.has(id)) return spaceViews.get(id);
  return read("localStorage", spaceKey(id));
}

export function saveSpaceChoice(id, choice) {
  const prefs = { ...roomSpaceView(id), ...choice };
  if (write("localStorage", spaceKey(id), prefs)) spaceViews.delete(id);
  else spaceViews.set(id, prefs);
}
