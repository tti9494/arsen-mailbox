# Third-party notices

## Pretendard

Copyright © 2021 Kil Hyung-jin. Pretendard is a Reserved Font Name.

`public/fonts/PretendardVariable.woff2` and its copy in `public/public346/fonts/` are the unmodified variable font from
[Pretendard 1.3.9](https://github.com/orioncactus/pretendard/releases/tag/v1.3.9),
as distributed by [the Pretendard npm package](https://www.npmjs.com/package/pretendard/v/1.3.9).
The three `Pretendard-*.subset.woff2` files are modified subsets of Pretendard. Their internal font name is
"ARSEN Deck Sans", as the Reserved Font Name clause requires.
All of these fonts are distributed under the [SIL Open Font License 1.1](public/fonts/OFL-Pretendard-LICENSE.txt).
They remain under that license when bundled with this software.

## Jua

Copyright 2018 The Jua Project Authors. `public/fonts/Jua-title.subset.woff2` holds only the
letters of two fixed titles, cut from Jua Regular with fonttools. It is distributed under the
[SIL Open Font License 1.1](public/fonts/OFL-Jua.txt).

## Gowun Batang

Copyright 2021 The Gowun Batang Project Authors (https://github.com/yangheeryu/Gowun-Batang).
`GowunBatang-Bold.ttf` is distributed under the [SIL Open Font License 1.1](public/fonts/OFL-GowunBatang.txt).

## Icon

The envelope icon in `public/icons/icon.svg` is an original repository drawing. The `icon-*.png` and
`apple-touch-icon.png` files are rendered from it. These files are covered by the MIT license.

## Character artwork and store themes (not covered by the MIT license)

The ARSEN character artwork, including Gureumsongi, the assistant characters and the mailbox robots, is ARSEN brand
artwork. It is included so that this software can be run and developed as published. The MIT
license does not cover it, and no right to reuse it in another product or service is granted here. Replace it when you
operate your own service. It is in `public/assets/`, `public/icons/arsen-home.png` and the images under `public/space/`.
The theme manifest in `store-config/` states its own terms in `rights.asset_license`.

## Dependencies and service names

Runtime dependencies are `@noble/hashes` (MIT, Paul Miller) and `oauth4webapi` (MIT, Filip Skokan).
Dependencies installed by npm retain their respective licenses.
Cloudflare and the listed assistant products are identified for interoperability.
This distribution includes no third-party assistant logos. `public/icons/google-g.png` and `public/icons/kakao-symbol.svg`
are trademarks of Google LLC and Kakao Corp., used only on their sign-in buttons and not covered by the MIT license.

## Interface effects and layout references

PR #15 by leftdrawer includes eunho-fx 1.0.0 with thinking-orbs 0.3.2 and eunho-fx-plus 1.1.0. The local pointer light and integration have been modified. [Source contribution](https://github.com/tti9494/arsen-mailbox/pull/15)

- Thinking Orbs engine and Libraries.dev effect references, MIT, Jakub Antalik. [Upstream source](https://github.com/Jakubantalik/Libraries.dev/tree/5e7afad5fc8f3661e0bf0b4cd3f87de482ffcf16/packages) · [Bundled license](public/js/eunho-fx-LICENSE.txt)
- EasyUI, MIT, Suraj Maurya, and Morphin UI, MIT, Ivan Oliinyk, informed the sheet motion. [EasyUI](https://github.com/Surajmaurya1/easyui) · [Morphin UI](https://github.com/sikkeep/morphinui) · [Bundled license](public/js/eunho-fx-plus-LICENSE.txt)
- The landing illustration follows the Stageshow composition guidance by Benji Taylor. Footer alignment was checked with gridlines by Pritam Paul. [Stageshow MIT license](https://github.com/benjitaylor/skills/blob/299140fafd08df55a9c234e610c3f64af3f45531/stageshow/LICENSE) · [gridlines MIT license](https://github.com/pritamux/gridlines/blob/main/LICENSE)
