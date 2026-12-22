import theme from "../store-config/theme-gureumsongi-study.json";
import { MAILBOX_FEATURE_VERSION } from "./brand";

const capabilities = new Set(["chat_skin_tokens_v1", "character_slots_v1", "composer_actions_v1",
  "structured_cards_v1", "participant_picker_v1"]);
export const hostVersion = MAILBOX_FEATURE_VERSION;

type Compatibility = { min_mailbox_version: string; max_mailbox_version: string | null; required_capabilities: string[] };
export function compatible(c: Compatibility, host: string = hostVersion) {
  function compare(left: string, right: string) {
    const a = left.split(".").map(Number), b = right.split(".").map(Number);
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  }
  return /^\d+\.\d+\.\d+$/.test(host) && compare(host, c.min_mailbox_version) >= 0
    && (!c.max_mailbox_version || compare(host, c.max_mailbox_version) <= 0)
    && c.required_capabilities.every(cap => capabilities.has(cap));
}

// The earlier revision is the supplied design sample. The update keeps its data and changes one presentation choice.
const themeUpdate = { ...theme, version: "1.0.1", theme: { ...theme.theme, tokens: { ...theme.theme.tokens,
  light: { ...theme.theme.tokens.light, "--chat-canvas-line": "#C8BFA9" } } } };
export const catalog = [theme, themeUpdate];
export const currentProducts = [themeUpdate];
export const findRelease = (id: string, version: string) => catalog.find(p => p.id === id && p.version === version);

export function listing() {
  return currentProducts.map(p => ({
    id: p.id, kind: p.kind, name: p.name, summary: p.summary, creator: p.creator.display_name,
    tier: p.pricing.tier, version: p.version, available: compatible(p.compatibility),
    minimum: p.compatibility.min_mailbox_version, capabilities: p.compatibility.required_capabilities,
    versions: catalog.filter(item => item.id === p.id && compatible(item.compatibility)).map(item => item.version),
    preview: p.preview, badge: p.theme.character_slots.store_preview_badge.asset,
  }));
}
