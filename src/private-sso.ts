import { exchange } from "./home-sso";

// This Worker is reachable only through the mailbox service binding.
export default { fetch: exchange };
