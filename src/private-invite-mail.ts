type MailEnvironment = {
  VERIFIED_TEST_RECIPIENT?: string;
  VERIFIED_SENDER?: string;
  EMAIL?: { send(message: { from: string; to: string; subject: string; text: string }): Promise<unknown> };
};

export default {
  async fetch(request: Request, env: MailEnvironment): Promise<Response> {
    const verify = request.url === "https://mail.internal/verification";
    if (request.method !== "POST" || (!verify && request.url !== "https://mail.internal/notice"))
      return new Response(null, { status: 404 });
    if (!env.EMAIL || !env.VERIFIED_SENDER || !env.VERIFIED_TEST_RECIPIENT)
      return new Response(null, { status: 503 });
    try {
      const { email, link, kind } = await request.json<{ email?: string; link?: string; kind?: string }>();
      if (email !== env.VERIFIED_TEST_RECIPIENT) return new Response(null, { status: 403 });
      if (verify ? typeof link !== "string" || !/^https:\/\/account\.arsen-ai\.com\/account#confirm=[a-f0-9]{64}$/.test(link)
                 : kind !== "space_key_replaced") return new Response(null, { status: 400 });
      await env.EMAIL.send({
        from: env.VERIFIED_SENDER, to: env.VERIFIED_TEST_RECIPIENT,
        subject: verify ? "ARSEN AI 이메일 확인" : "ARSEN AI 공간 열쇠 변경",
        text: verify ? "요청한 계정 작업을 확인하려면 5분 안에 다음 링크를 여세요.\n" + link
                     : "공간 열쇠가 변경되었습니다. 내 계정에서 변경 알림을 확인하세요.",
      });
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
