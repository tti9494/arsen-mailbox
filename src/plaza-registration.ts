import type { Env } from "./app";

export function registeredPlazaCallback(env: Env) {
  return env.PLAZA_LOGIN_ENABLED === "on" && env.SSO_LOCAL !== "on" &&
      env.ACCOUNT_ORIGIN === "https://account.arsen-ai.com" && env.MAILBOX_ORIGIN === "https://mailbox.arsen-ai.com"
    ? "https://arsen-ai.com/api/community/callback"
    : null;
}
