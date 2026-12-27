// 새 디자인 화면 시험과 그림에 쓰는 시험 자료: 방 다섯(공간이 저마다 다름), 피클 둘을 포함한 비서 넷, 손님, 일하는 중·답 기다림·끝난 일.
import assert from "node:assert/strict";

export async function seed(server) {
  const headers = (key) => ({ "content-type": "application/json", ...(key ? key.startsWith("ams_") ? { authorization: "Bearer " + key } : { "x-mailbox-key": key } : {}) });
  const ask = async (path, key, method = "GET", body) => {
    const r = await fetch(server.base + path, { method, headers: headers(key), body: body && JSON.stringify(body) });
    assert.equal(r.status, 200, `${method} ${path.replace(/[\w-]{12,}/g, "…")}`);
    return r.json();
  };
  const { key } = await ask("/api/spaces", null, "POST", { invite: server.invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
  const themes = await (await fetch(server.base + "/space/themes.json")).json(), rooms = [];
  for (const [name, scene] of [["글쓰기 방", "gureumsongi-study"], ["가게 이야기", "pink-pastel"], ["여행 준비", "forest"], ["아주 길고 길어서 한 줄에 다 들어가지 않는 방 이름", "dark"], ["사진 정리", "pixel"]]) {
    const { room_id } = await ask("/api/rooms", key, "POST", { name });
    rooms.push(room_id);
    const { room_scene } = await ask(`/api/rooms/${room_id}/room_scene`, key), pick = themes.find((t) => t.room_scene === scene || t.id === scene);
    assert.ok(pick, scene);
    if (pick.id !== room_scene) await ask(`/api/rooms/${room_id}/room_scene`, key, "PATCH", { product_id: pick.id, version: pick.version, expected_scene: room_scene });
  }
  const [room, shop, trip, long] = rooms, at = `/api/rooms/${room}`;
  const add = async (target, name, ai_type, kind = "assistant") => ({ name, ...(await ask(`/api/rooms/${target}/participants`, key, "POST", { name, kind, ...(ai_type ? { ai_type } : {}) })) });
  const pickle = await add(room, "피클", "pickle"), pickle2 = await add(room, "피클 2", "pickle"), muse = await add(room, "뮤즈", "muse"), claude = await add(room, "클로드", "claude");
  const guest = await add(room, "민지", null, "human");
  await add(shop, "피클", "pickle"); await add(shop, "챗지피티", "chatgpt"); const tripBot = await add(trip, "제미나이", "gemini");
  const say = (who, text, more = {}, target = room) => ask(`/r/${target}/send`, who.key, "POST", { text, ...more });
  const owner = (text, target = room) => ask(`/api/rooms/${target}/messages`, key, "POST", { text });
  const read = (who, target = room) => ask(`/r/${target}/messages`, who.key);
  const last = async () => (await ask(`${at}/messages`, key)).messages.at(-1).id;
  await owner("주말 장터에 낼 안내 글을 같이 써 봐요.");
  await say(guest, "좋아요! 저는 사진을 골라 볼게요.");
  await owner("@피클 장터 안내 글 첫 문단을 써 줘");
  const first = await last();
  await ask(`${at}/questions/${first}/start`, pickle.key, "POST", {});
  await say(pickle, "첫 문단을 써 보았습니다.\n\n이번 토요일, 동네 놀이터 옆에서 작은 장터가 열립니다. 직접 구운 빵과 손으로 만든 소품을 들고 나옵니다. 아이와 함께 천천히 둘러보고, 마음에 드는 것이 있으면 만든 사람에게 이야기도 들어 보세요.", { reply_to: first });
  await say(guest, "👍");
  await owner("네");
  await owner("@뮤즈 이 글에 어울리는 제목 세 개만 뽑아 줘");
  const title = await last();
  await say(muse, "세 가지를 골랐습니다.\n1. 토요일, 놀이터 옆 작은 장터\n2. 직접 만든 것만 파는 날\n3. 천천히 둘러보는 동네 장터", { reply_to: title });
  await new Promise((done) => setTimeout(done, 1100)); // 읽은 시각은 초 단위라, 쓴 글보다 1초 뒤에 읽어야 읽음으로 보인다
  for (const who of [pickle, pickle2, muse, claude, guest]) await read(who);
  await owner("@피클 2 장터에 올 가게 명단을 표로 정리해 줘");
  const list = await last();
  await ask(`${at}/questions/${list}/start`, pickle2.key, "POST", {});
  await owner("@클로드 지난 장터 글을 새 글로 바꿔 줘");
  const swap = await last();
  await ask(`${at}/actions`, claude.key, "POST", { kind: "publish", summary: "지난 장터 안내 글을 새 글로 바꿉니다", question_id: swap });
  await owner("빵 가격 다시 확인하기", shop);
  await owner("@제미나이 부산 1박 2일 일정을 짜 줘", trip);
  await say(tripBot, "첫날은 바다, 둘째 날은 시장으로 나눠 보았습니다.", {}, trip);
  await owner("회의 때 나온 이야기 모아 두기", long);
  await ask(`${at}/messages`, key);
  return { key, room, shop, trip, long, guest, pickle, pickle2, muse, claude, ask, say, owner };
}

/** 열쇠가 든 주소로 처음 열면 나오는 "들어가기"를 누른다. */
export const enter = (c) => c.until(`(()=>{if(document.querySelector("[data-open-spaces]"))return true;[...document.querySelectorAll("button")].find(n=>!n.disabled&&/들어가기$/.test(n.textContent.trim()))?.click();return false})()`);
