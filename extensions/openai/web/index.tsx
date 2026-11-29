// The OpenAI-compatible API in the browser: Settings → Other apps, to add apps and their keys.
import { defineWebExtension } from "@myllama/extension-api/web";
import { AppsTab } from "./AppsTab.tsx";

export default defineWebExtension({
  settingsTabs: [{ id: "apps", label: "Other apps", after: "apis", Component: AppsTab }],
});
