export const AVATAR_PRESETS = ["chatgpt", "claude", "cue", "gemini", "hark", "instinct", "keyring", "muse", "pickle", "vooy"];
export const PARTICIPANT_FILTERS = [
  ["all", "전체"], ["human", "사람"], ["llm", "LLM"], ["assistant", "비서"],
];

export function participantRole(p) {
  if (p.kind === "human" || p.is_owner) return "human";
  return ["claude", "chatgpt", "gemini"].includes(p.ai_type) ? "llm" : "assistant";
}
export function participantRoleLabel(p) {
  return PARTICIPANT_FILTERS.find(([key]) => key === participantRole(p))[1];
}

export function participantNotes(p) {
  if (!p?.device_label && !p?.role_note) return null;
  return el("span", { className: "participant-notes" },
    p.device_label ? el("span", { className: "chip participant-device", text: p.device_label }) : null,
    p.role_note ? el("span", { className: "participant-role-note", text: p.role_note }) : null,
  );
}

// Some browsers add a color profile to canvas WebP output. Keep only the opaque raster frame.
function rasterFrame(bytes) {
  const view = new DataView(bytes.buffer);
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = String.fromCharCode(...bytes.slice(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size;
    if (end > bytes.length) break;
    if (name === "VP8 " || name === "VP8L") {
      const image = new Uint8Array(20 + size + (size % 2));
      image.set([82, 73, 70, 70]);
      new DataView(image.buffer).setUint32(4, image.length - 8, true);
      image.set([87, 69, 66, 80], 8);
      image.set(bytes.subarray(offset, end), 12);
      return image;
    }
    offset = end + (size % 2);
  }
  return null;
}

/** 고른 사진을 지금의 크기·형식 기준으로 확인하고 그림으로 연다. 다 쓰면 close() 한다. */
export async function openAvatarImage(file) {
  if (!file || file.size < 12 || file.size > 2 * 1024 * 1024) throw new Error("2MB 이하의 이미지를 선택하세요.");
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = (start, end) => String.fromCharCode(...header.slice(start, end));
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => byte === header[i]);
  const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255;
  const webp = ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  if (!png && !jpeg && !webp) throw new Error("실제 PNG, JPEG 또는 WebP 이미지만 사용할 수 있습니다.");
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("이 이미지를 읽을 수 없습니다."); }
  if (bitmap.width > 4096 || bitmap.height > 4096) {
    bitmap.close();
    throw new Error("가로와 세로는 각각 4096px 이하여야 합니다.");
  }
  return bitmap;
}

/** 점 자료만 다시 그려 저장하므로 원본 사진의 위치·기기 정보는 남지 않는다. */
export async function encodeAvatar(canvas) {
  for (const quality of [0.72, 0.45, 0.25]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (blob?.type !== "image/webp") break; // 사파리는 WebP로 저장하지 못한다
    const frame = rasterFrame(new Uint8Array(await blob.arrayBuffer()));
    if (frame && frame.length <= 8_192) return btoa(String.fromCharCode(...frame));
  }
  const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  const file = losslessWebp(data, canvas.width, canvas.height, 8_192);
  if (!file) throw new Error("이 사진은 작게 만들 수 없습니다. 다른 사진을 골라 주세요.");
  return btoa(String.fromCharCode(...file));
}

export function avatarCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error("이 브라우저에서 작은 이미지를 만들 수 없습니다.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 96, 96);
  return { canvas, ctx };
}

const RING = ["#2F5D62", "#B4552D", "#5E5A8A", "#6F7A3E", "#985656", "#34598A", "#886B38"];
/** 같은 종류의 두 번째부터 쓰는 얼굴: 같은 캐릭터에 다른 색 테두리와 번호. */
export async function numberedAvatar(source, number) {
  const { canvas, ctx } = avatarCanvas();
  const image = new Image();
  image.src = source;
  await image.decode();
  const color = RING[(number - 1) % RING.length];
  ctx.drawImage(image, 0, 0, 96, 96);
  ctx.strokeStyle = color;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(48, 48, 43.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(70, 72, 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 26px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(number), 70, 73);
  return encodeAvatar(canvas);
}
import { el } from "./dom.js?v=2.3.0";
import { losslessWebp } from "./webp-lossless.js";
