import { buildThemeSelector } from "./dom.js?v=2.3.0";
import { initTheme } from "./theme.js?v=2.3.0";

initTheme();
document.getElementById("guide-theme")?.append(buildThemeSelector("화면 테마"));
