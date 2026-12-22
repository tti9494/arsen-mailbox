import { argon2id } from "@noble/hashes/argon2.js";

// Fixed wire format shared by the original portable and explicitly selected native binding.
export function privateKdf(hash) {
  return async function derive(request) {
    if (
      request.url !== "https://kdf.internal/argon2id" ||
      request.method !== "POST"
    ) {
      return new Response(null, { status: 403 });
    }
    let input;
    try {
      input = await request.json();
    } catch {
      return new Response(null, { status: 400 });
    }
    const { password, salt } = input || {};
    if (
      typeof password !== "string" || password.length < 12 ||
      password.length > 128 ||
      typeof salt !== "string" || !/^[A-Za-z0-9+/]{22}$/.test(salt)
    ) {
      return new Response(null, { status: 400 });
    }
    const bytes = Uint8Array.from(atob(salt), (c) => c.charCodeAt(0));
    try {
      const digest = await hash(password, bytes);
      if (!(digest instanceof Uint8Array) || digest.length !== 32) {
        throw Error();
      }
      return new Response(
        btoa(String.fromCharCode(...digest)).replace(/=+$/, ""),
        {
          headers: { "cache-control": "no-store" },
        },
      );
    } catch {
      return new Response(null, { status: 503 });
    }
  };
}

export const derive = privateKdf((password, salt) =>
  argon2id(password, salt, { m: 19456, t: 2, p: 1, dkLen: 32 })
);
