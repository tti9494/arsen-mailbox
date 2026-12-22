import assert from "node:assert/strict";
import { test } from "vitest";
import account from "../public/js/account.js?raw";
import landing from "../public/js/app-room-519.js?raw";
import page from "../public/account/index.html?raw";

// 733: the mailbox first screen passes the chosen provider as a fragment so the shared login screen
// does not ask again. The fragment is a fixed name, never a URL, and the account page drops it at once.
test("landing login links carry only a fixed provider hint", () => {
  assert.equal((landing.match(/\/api\/sso\/start\?destination=rooms#with=kakao"/g) || []).length, 1);
  assert.equal((landing.match(/\/api\/sso\/start\?destination=rooms#with=google"/g) || []).length, 1);
  // every other mention is the /my-rooms clean-up of the same two names (and its comment)
  assert.equal((landing.match(/#with=/g) || []).length, 4);
  assert.match(landing, /if \(\/\^#with=\(\?:kakao\|google\)\$\/\.test\(window\.location\.hash\)\) window\.history\.replaceState/);
});
test("account page accepts only kakao or google from the hint and removes it", () => {
  assert.match(account, /return v === "kakao" \|\| v === "google" \? v : "";/);
  assert.match(account, /if \(\/\^#with=\/\.test\(location\.hash\)\) history\.replaceState\(null, "", "\/account"\);/);
  // the hint only picks which button to press; it is never navigated to
  assert.doesNotMatch(account, /location\.(assign|replace|href)\s*\(?\s*=?\s*chosen/);
  assert.match(account, /chosen && order\.includes\(chosen\) && !testEntry && !confirmToken/);
  // return targets stay a fixed table (731)
  assert.match(account, /const returnTargets = \{ home: "https:\/\/arsen-ai\.com\/" \};/);
});
test("the shared login screen uses the mailbox first-screen pieces and the ARSEN AI name", () => {
  assert.match(page, /<title>로그인 · ARSEN AI<\/title>/);
  assert.match(page, /class="hero-mascot account-mascot"/);
  assert.match(page, /onboarding-695\.css/);
  assert.match(account, /className: "theme-menu-item"/);
});
