import type { App } from "vue";
import vClickOutside from "./modules/click-outside";

export function setupGlobDirectives(app: App) {
  vClickOutside(app);
}
