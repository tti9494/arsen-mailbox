// Pixel walkers for the 2D seat map. Each sheet is 512×320: one column per direction, rows 0–3 the walk cycle
// and row 4 standing. A cell is 64px and the floor point under the body is at (32, 56).
import { portraitFor, types } from "./layout.js";
import { el } from "../js/dom.js?v=2.3.0";
import { invitationAsset } from "./mascot-gait-cb69c4b5.js?v=1";

export const avatars = [["gureumsongi", "구름송이"], ["noeul", "노을송이"], ["bi", "비송이"], ["saessak", "새싹송이"], ["byeol", "별송이"]];
// Column order of every sheet.
export const directions = ["down", "downRight", "right", "upRight", "up", "upLeft", "left", "downLeft"];
const floor = 56 / 64;
// The feet are 8.8 sheet pixels apart at full stride. One cycle is two steps; the pace is eased a little past that
// so the beat stays readable at walking speed.
const cycle = 17.6 / 64 * 1.4;

// The mascot portrait walks as itself. Assistant kinds without a sticker sheet borrow one of the cloud family.
export function avatarFor(person) {
  const { tile } = portraitFor(person);
  return tile === 10 ? avatars[0][0] : avatars[1 + tile % 4][0];
}

// 비서 종류마다 걷기 시트 하나가 정해져 있다(1536×960, 칸 192px, 열·행은 구름 가족 시트와 같다).
// 피클·부이·키링은 초대장 시트를 쓰고, 하크·아르센·인스팅트는 비서 전용 시트를 쓴다.
const assistantSheets = "/space/assistants/sticker-3cd12cae/";
const stickers = { pickle: "beret", vooy: "apple", keyring: "keyring", hark: "hark", claude: "claude", instinct: "instinct" };
const ownSheets = new Set(["hark", "claude", "instinct"]);
export const sheetAsset = id => ownSheets.has(id) ? assistantSheets + id + ".webp" : invitationAsset(id);
export function sheetFor(person) {
  // 초상 칸 번호가 곧 종류 순서(types)다. 이름으로 읽는 하크·부이·피클도 portraitFor 가 같은 칸으로 돌려준다.
  const sticker = stickers[types[portraitFor(person).tile]];
  return sticker ? { id: sticker, illustrated: true } : { id: avatarFor(person), illustrated: false };
}

// Screen vector (x right, y down) to a sheet column. A heading keeps its column until it leaves it by 8° more than half
// a sector, so a route along a sector edge does not flicker between two columns.
export function facing(dx, dy, current) {
  const turn = Math.atan2(dx, dy) / (Math.PI / 4);
  if (current != null) {
    let off = Math.abs(turn - current) % 8;
    if (off > 4) off = 8 - off;
    if (off < .5 + 8 / 45) return current;
  }
  return (Math.round(turn) + 8) % 8;
}

// A 64px cell is drawn at a whole multiple of 32 CSS pixels, so the pixels stay even.
export function spriteSize(scale) {
  const wanted = scale * 2.1;
  return wanted < 46 ? 32 : wanted < 80 ? 64 : wanted < 112 ? 96 : 128;
}

export function createWalker(button) {
  const figure = el("span", { className: "plan-sprite", "aria-hidden": "true" });
  const name = el("span", { className: "plan-name" });
  const node = el(button ? "button" : "span", button ? { type: "button", className: "plan-walker" } : { className: "plan-walker", "aria-hidden": "true" }, figure);
  if (button) node.append(name);
  let avatar = "", smooth = false, column = 0, travelled = 0, row = 4, size = 0, drawn = "", reversal = null, held = 0, since = 0;
  function sampling() { figure.style.imageRendering = smooth || size * (window.devicePixelRatio || 1) < 64 ? "auto" : "pixelated"; }
  return {
    node, name,
    get column() { return column; },
    pose(next, beat) { column = next; row = beat; },
    wear(next, illustrated = false) {
      if (next === avatar && illustrated === smooth) return;
      avatar = next; smooth = illustrated;
      figure.style.backgroundImage = "url(" + (smooth ? sheetAsset(next) : "/space/sprites/" + next + ".png") + ")";
      sampling();
    },
    // heading: the screen direction of this frame's movement, or null while standing. distance is in cells.
    step(heading, distance) {
      if (!heading) {
        // A heading walked for less than one beat just before stopping is a last nudge onto a seat or a route end, so
        // the walker stands facing the way it was walking before it.
        if (row !== 4 && since < cycle / 4) column = held;
        row = 4; travelled = 0; reversal = null; since = 0; return;
      }
      const next = facing(heading[0], heading[1], row === 4 ? null : column);
      // A sharp reversal (3 or more sectors) while walking must last two frames. A one-frame snap onto a seat or a
      // route end then leaves the walker facing the way it walked, and it stands that way.
      const off = Math.min((next - column + 8) % 8, (column - next + 8) % 8);
      if (row === 4) { column = held = next; reversal = null; }
      else if (next === column) reversal = null;
      else if (off < 3 || reversal === next) { if (since >= cycle / 4) held = column; column = next; since = 0; reversal = null; }
      else reversal = next;
      since += distance;
      travelled += distance;
      row = Math.floor(travelled / cycle * 4) % 4;
    },
    place(x, y, next) {
      if (next !== size) {
        size = next; node.style.width = node.style.height = next + "px";
        sampling();
      }
      node.style.transform = "translate(" + Math.round(x - next / 2) + "px," + Math.round(y - next * floor) + "px)";
      const cell = column + "/" + row;
      if (cell !== drawn) { drawn = cell; figure.style.backgroundPosition = column * 100 / 7 + "% " + row * 25 + "%"; }
    },
  };
}
