// 공간 코드: 색, 숫자, 정해진 이름만 담은 자료(JSON). 서버와 브라우저가 이 파일 하나로 똑같이 확인한다.
// 글자를 화면이나 스타일로 실행하는 칸이 없다. 모르는 칸이 하나라도 있으면 통째로 거절한다.
export const SPACE_FORMAT = "arsen-space";
export const SPACE_VERSION = 1;
export const SPACE_CODE_MAX = 4096;
export const SPACE_NAME_MAX = 24;
export const SPACE_LIMIT = 12;

/** 모델이 받는 색. 순서대로 꾸미기 화면에 나온다. */
export const PALETTE = {
  oak: ["#cb9561", "책상과 창틀 나무"], birch: ["#e1c293", "밝은 나무"], walnut: ["#704938", "진한 나무"],
  leather: ["#855544", "의자"], sage: ["#71978b", "소파와 깔개"], ivory: ["#eddfbf", "바 상판과 밝은 소품"],
  brass: ["#b99154", "벽 테두리와 금속"], lit: ["#ffe1a0", "켜진 등"], signal: ["#84dfc0", "신호등과 선"],
  leaf: ["#73915f", "잎"], pine: ["#52765d", "나무와 화분"], iron: ["#25323b", "바깥 틀"],
  edge: ["#435463", "의자 다리와 모서리"], ink: ["#263840", "어두운 소품"], glass: ["#64969e", "창문"],
  screen: ["#294c5b", "모니터"], paper: ["#e5d7bc", "종이"],
};
export const FLOORS = { oak: "작업실 바닥", slate: "대회의실 바닥", walnut: "지휘실 바닥", tile: "라운지 바닥" };
export const PROPS = { library: "책장", blossom: "꽃등", neon: "네온 벽", blocks: "블록", grove: "나무숲", none: "없음" };
export const BASES = { study: "구름송이 서재", pastel: "분홍 파스텔", dark: "다크 오피스", pixel: "픽셀 사무실", forest: "숲 속 오피스" };
export const LIGHT = { min: 0.4, max: 1.6 };
const LIBRARY_FLOOR = { oak: "#b58862", walnut: "#8b6251", slate: "#977957", tile: "#998a73" };

/** 기본 공간 자료(themes/*.json)를 빠진 칸 없는 공간 코드로 옮긴다. 보이는 모습은 그대로다. */
export function codeFromTheme(base, theme) {
  const palette = Object.fromEntries(Object.entries(PALETTE).map(([key, [color]]) => [key, (theme.palette?.[key] ?? color).toLowerCase()]));
  const floor = theme.props === "library" || !theme.props ? { ...LIBRARY_FLOOR }
    : { oak: palette.oak, walnut: palette.walnut, slate: palette.edge, tile: palette.sage };
  return { format: SPACE_FORMAT, version: SPACE_VERSION, base, props: theme.props ?? "none", light: [...theme.light ?? [1, 1, 1]],
    floor, back: (theme.swatch?.[1] ?? palette.iron).toLowerCase(), palette };
}

/** 공간 코드를 3D 모델이 읽는 자료로. */
export const sceneFromCode = (code) => ({ palette: code.palette, floor: code.floor, light: code.light, props: code.props,
  swatch: [code.floor.oak, code.back, code.palette.signal] });

const quoted = (key) => `‘${String(key).replace(/[^\p{L}\p{N}_ .-]/gu, "?").slice(0, 24)}’`;
const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function shape(value, keys, where) {
  if (!isMap(value)) return `${where} 칸이 { } 묶음이 아닙니다.`;
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) return `${where}에 모르는 칸 ${quoted(extra)}이 있습니다. 색, 숫자, 정해진 이름만 넣을 수 있습니다.`;
  const missing = keys.find((key) => !Object.hasOwn(value, key));
  return missing === undefined ? "" : `${where}에 ${quoted(missing)} 칸이 빠졌습니다.`;
}
const color = (value, where) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? ""
  : `${where} 색이 올바르지 않습니다. #a1b2c3처럼 #과 여섯 글자로 적어 주세요.`;

/** { code } 또는 { error }. 통과한 코드는 정해진 칸만, 정해진 순서로 새로 만든다. */
export function checkSpaceCode(input) {
  let value = input;
  if (typeof input === "string") {
    if (input.length > SPACE_CODE_MAX * 2) return { error: "공간 코드가 너무 깁니다. 공간 코드만 붙여 넣었는지 봐 주세요." };
    try { value = JSON.parse(input); } catch { return { error: "공간 코드를 읽지 못했습니다. 처음 { 부터 마지막 } 까지 모두 복사했는지 봐 주세요." }; }
  }
  if (isMap(value) && Object.hasOwn(value, "format") && value.format !== SPACE_FORMAT) return { error: "우편함 공간 코드가 아닙니다. 첫 칸 format이 arsen-space여야 합니다." };
  if (isMap(value) && Object.hasOwn(value, "version") && value.version !== SPACE_VERSION)
    return { error: `모르는 판의 공간 코드입니다. 지금 우편함은 version ${SPACE_VERSION}만 읽습니다.` };
  const wrong = shape(value, ["format", "version", "base", "props", "light", "floor", "back", "palette"], "공간 코드") ||
    (Object.hasOwn(BASES, value.base) && typeof value.base === "string" ? "" : `base는 ${Object.keys(BASES).join(", ")} 가운데 하나여야 합니다.`) ||
    (Object.hasOwn(PROPS, value.props) && typeof value.props === "string" ? "" : `props(소품)는 ${Object.keys(PROPS).join(", ")} 가운데 하나여야 합니다.`) ||
    (Array.isArray(value.light) && value.light.length === 3 && value.light.every((n) => typeof n === "number" && n >= LIGHT.min && n <= LIGHT.max)
      ? "" : `light(조명)는 ${LIGHT.min}부터 ${LIGHT.max} 사이 숫자 세 개여야 합니다.`) ||
    color(value.back, "back(배경)") ||
    shape(value.floor, Object.keys(FLOORS), "floor(바닥)") || shape(value.palette, Object.keys(PALETTE), "palette(색)") ||
    Object.keys(FLOORS).map((key) => color(value.floor[key], `floor의 ${key}`)).find(Boolean) ||
    Object.keys(PALETTE).map((key) => color(value.palette[key], `palette의 ${key}`)).find(Boolean);
  if (wrong) return { error: wrong };
  const pick = (from, keys) => Object.fromEntries(keys.map((key) => [key, from[key].toLowerCase()]));
  return { code: { format: SPACE_FORMAT, version: SPACE_VERSION, base: value.base, props: value.props,
    light: value.light.map((n) => Math.round(n * 1000) / 1000), floor: pick(value.floor, Object.keys(FLOORS)),
    back: value.back.toLowerCase(), palette: pick(value.palette, Object.keys(PALETTE)) } };
}

/** 남이 준 글이나 AI 답에서 공간 코드 부분만 고른다. 읽기는 늘 JSON.parse로만 한다. */
export function readPastedSpace(text) {
  const from = text.indexOf("{"), to = text.lastIndexOf("}");
  if (from < 0 || to < from) return { error: "공간 코드가 보이지 않습니다. { 로 시작해 } 로 끝나는 글을 붙여 넣어 주세요." };
  return checkSpaceCode(text.slice(from, to + 1));
}

export const spaceText = (code) => JSON.stringify(code, null, 2);

/** AI 비서에게 그대로 주는 부탁 문구. 방 이름, 대화, 열쇠는 들어가지 않는다. */
export function spaceRequest(wish, example) {
  return ["우편함의 3D 사무실 공간을 꾸미는 자료를 만들어 주세요.", "",
    `원하는 느낌: ${wish.trim() || "따뜻하고 차분한 작업실"}`, "",
    "아래 예시와 똑같은 칸으로 된 JSON 하나만 답해 주세요. 설명, 주소, 코드, 새 칸은 넣지 마세요.",
    "- format과 version은 그대로 둡니다.",
    `- base: ${Object.entries(BASES).map(([id, name]) => `${id}(${name})`).join(", ")} 중 하나`,
    `- props(소품): ${Object.entries(PROPS).map(([id, name]) => `${id}(${name})`).join(", ")} 중 하나`,
    `- light(조명): 빨강, 초록, 파랑 빛의 세기. ${LIGHT.min}부터 ${LIGHT.max} 사이 숫자 세 개. 1이 보통, 앞이 크면 따뜻하고 뒤가 크면 차갑습니다.`,
    `- floor(바닥 색): ${Object.entries(FLOORS).map(([id, name]) => `${id}=${name}`).join(", ")}`,
    "- back: 공간 뒤 배경 색",
    `- palette(색): ${Object.entries(PALETTE).map(([id, [, name]]) => `${id}=${name}`).join(", ")}`,
    "- 색은 모두 #과 여섯 글자(#a1b2c3)로 적습니다. 바닥과 가구가 구분되게 밝기를 다르게 해 주세요.", "",
    "예시:", spaceText(example)].join("\n");
}
