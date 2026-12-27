#!/usr/bin/env node
// Asks one room "is anything new?" and, only if so, runs the command you give after "--".
// Node 22+. Settings come from the environment, never from arguments: MAILBOX_ORIGIN, MAILBOX_ROOM, MAILBOX_KEY.
// Exit code: 0 = nothing new, or the command's own result; 10 = something new and no command given;
// 2 = settings wrong; 3 = key refused (stop the schedule); 4 = try again later. The key is never printed.

export async function peek(env, fetcher = fetch) {
  let origin;
  try { origin = new URL(env.MAILBOX_ORIGIN); } catch { return { code: 2 }; }
  const local = origin.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(origin.hostname);
  if ((!local && origin.protocol !== "https:") || origin.username || origin.password || origin.search || origin.hash ||
      origin.pathname !== "/" || !/^[\w-]{1,100}$/.test(env.MAILBOX_ROOM ?? "") || !/^amk_[\w-]{32}$/.test(env.MAILBOX_KEY ?? ""))
    return { code: 2 };
  let response;
  try {
    response = await fetcher(origin.origin + "/r/" + env.MAILBOX_ROOM + "/new",
      { headers: { "x-mailbox-key": env.MAILBOX_KEY }, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch { return { code: 4 }; }
  if (response.status === 401 || response.status === 403) return { code: 3 };
  if (!response.ok) return { code: 4 };
  const body = await response.json().catch(() => null);
  return typeof body?.new === "boolean" ? { code: body.new ? 10 : 0 } : { code: 4 };
}

const SAY = { 0: "새 글이 없습니다.", 2: "MAILBOX_ORIGIN, MAILBOX_ROOM, MAILBOX_KEY 설정을 확인해 주세요.",
  3: "열쇠가 거절됐습니다. 예약한 확인을 멈추고 우편함에서 다시 연결해 주세요.", 4: "지금은 확인하지 못했습니다. 다음 확인 때 다시 봅니다.", 10: "새 글이 있습니다." };

if (globalThis.process?.argv[1]?.endsWith("mailbox-peek.mjs")) {
  const { spawn } = await import("node:child_process");
  const { code } = await peek(process.env);
  console.error(SAY[code]);
  const at = process.argv.indexOf("--");
  const command = at > 0 ? process.argv.slice(at + 1) : [];
  if (code !== 10 || !command.length) process.exitCode = code;
  else spawn(command[0], command.slice(1), { stdio: "inherit" })
    .on("error", () => { console.error("뒤에 적은 프로그램을 켜지 못했습니다."); process.exitCode = 2; })
    .on("exit", (status) => { process.exitCode = status ?? 1; });
}
