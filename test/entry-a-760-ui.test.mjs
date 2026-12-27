import assert from "node:assert/strict";
import { test } from "vitest";
import landing from "../public/js/app-room-519.js?raw";
import synced from "../public/js/synced-rooms.js?raw";
import account from "../public/js/account.js?raw";
import help from "../public/help.html?raw";
import faq from "../public/js/help-faq.json?raw";
import guide from "../public/community-guide.html?raw";

// Start and the key come first, the account login is a separate page that says it is an add-on.
test("first screen puts starting and the key above the account login", () => {
  const home = landing.slice(landing.indexOf('if (state.landingStep === "home")'), landing.indexOf('} else if (state.landingStep === "login")'));
  const login = landing.slice(landing.indexOf('} else if (state.landingStep === "login")'), landing.indexOf('} else if (state.landingStep === "create")'));
  const at = (s) => { const i = home.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at('"시작하기"') < at('"쓰던 방 열기"') && at('"쓰던 방 열기"') < at('"계정으로 로그인"'));
  assert.match(home, /saved \? el\("button", [^\n]+navigateTo\("\/app"\) \}, "내 방으로 들어가기"\) : startForm/);
  assert.doesNotMatch(home, /초대 코드·열쇠로 입장|카카오로 시작|Google로 시작|이미 있어요/);
  assert.match(login, /방을 열 때는 공간 열쇠가 따로 필요합니다/);
  assert.match(login, /"공간 열쇠로 열기"/);
  // same labels as the shared login screen (account.js socialLabel)
  assert.match(login, /"카카오 로그인"/);
  assert.match(login, /"Google 계정으로 로그인"/);
});
test("signed-in browsers only hide login buttons; the check is the boolean service endpoint", () => {
  assert.match(landing, /fetch\("\/api\/service\/me", \{ credentials: "same-origin", cache: "no-store" \}\)/);
  assert.match(landing, /\.signed_in === true;/);
  assert.match(landing, /if \(accountSignedIn\) node\.hidden = true;/);
  assert.match(synced, /fetch\("\/api\/service\/me", \{credentials:"same-origin", cache:"no-store"\}\)/);
  assert.match(synced, /account\.hidden = signedIn = true/);
  // the room list still asks for the space key; login never stores or sends it
  assert.match(synced, /apiRequest\("\/api\/room-store\/rooms",\{spaceKey:proof\}\)/);
});
test("key-only continue goes to the key input page, not back to the first screen", () => {
  assert.match(synced, /text:"열쇠만으로 계속",onClick:\(\)=>navigate\("\/app"\)/);
  assert.match(account, /href: "\/api\/account\/key-only", text: "공간 열쇠로 우편함 열기"/);
});
test("the owner key has one name on screens, help and guide", () => {
  assert.doesNotMatch(guide, /이미 있어요/);
  for (const [name, text] of [["landing", landing], ["synced", synced], ["account", account], ["help", help], ["faq", faq], ["guide", guide]]) {
    assert.doesNotMatch(text, /공간 관리 열쇠|"[^"\n]*(?<!초대 )열쇠 링크[^"\n]*"|내 열쇠 링크/, name);
  }
});
test("losing both the key and the recovery codes leaves only a deletion request, said in every place", () => {
  const line = /공간 열쇠와 복구 코드를 모두 잃으면 계정으로 로그인해도 공간을 다시 열 수 없고/;
  assert.equal((landing.match(new RegExp(line.source, "g")) || []).length, 2);
  assert.match(help, line);
  assert.match(faq, /계정으로 로그인해도 공간을 다시 열 수 없고, 분실 문의로 공간 삭제만 요청할 수 있어요/);
});
test("kept: #k= is consumed at once and remembering the key stays off by default", () => {
  assert.match(landing, /const consumed = takeUrlFragmentKey\(null\);/);
  assert.match(landing, /const rememberBox = el\("input", \{ type: "checkbox" \}\);/);
});
