import crypto from "node:crypto";
import { privateKdf } from "./private-kdf.mjs";

// Node/OpenSSL private service only. An unavailable native implementation refuses the request.
export const deriveNative = privateKdf((password, salt) =>
  new Promise((resolve, reject) => {
    crypto.argon2("argon2id", {
      message: password,
      nonce: salt,
      memory: 19456,
      passes: 2,
      parallelism: 1,
      tagLength: 32,
    }, (error, result) => error ? reject(error) : resolve(result));
  })
);
export default { fetch: deriveNative };
