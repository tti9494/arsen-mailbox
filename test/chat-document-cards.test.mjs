import { expect, it } from "vitest";
import { env } from "cloudflare:test";
import { documentCards, documentLink, namedDocumentLine } from "../public/js/chat-document-cards.js";
import { openBody, sealBody } from "../src/body-crypto";

it("accepts provider links and renders user-provided titles as data", () => {
  const url = "https://drive.google.com/file/d/test/view?resourcekey=example";
  expect(namedDocumentLine(`문서 · ${url} | <원본>`)).toMatchObject({ href: url, title: "<원본>", provider: "Google Drive" });
  expect(documentCards(`${url}.\n문서 · ${url} | 팀 문서\n` + "```txt\nhttps://github.com/example/hidden\n```"))
    .toMatchObject([{ href: url, title: "팀 문서" }]);
  expect(documentLink("https://docs.google.com/document/d/test/edit")?.provider).toBe("Google Drive");
  expect(documentLink("https://team.notion.site/Plan")?.provider).toBe("Notion");
});

it("rejects untrusted hosts, credentials, non-HTTPS and alternate ports", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,x", "http://notion.so/test",
    "https://notion.so.evil.test/test", "https://fakenotion.so/Test", "https://drive.google.com@evil.test/test",
    "https://x:pw@drive.google.com/test", "https://notion.so:8443/test", "https://notion.so\\@other.test/test",
    "https://docs.google.com/"]) expect(documentLink(url)).toBeNull();
});

it("uses the existing room-bound message seal for both title and URL", async () => {
  const card = "문서 · https://notion.so/synthetic-room-bound | 검토용 문서";
  const hash = "test-body-hash";
  const seal = await sealBody(env, "fixture-room", hash, card);
  expect(seal).not.toContain("notion.so");
  expect(seal).not.toContain("검토용");
  const own = await openBody(env, "fixture-room", hash, seal, "");
  expect(documentCards(own)).toMatchObject([{ title: "검토용 문서", provider: "Notion" }]);
  await expect(openBody(env, "different-fixture-room", hash, seal, "")).rejects.toMatchObject({ code: "body_unavailable" });
});
