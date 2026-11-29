// Agent memory in the browser: the Memory graph page.
import { defineWebExtension } from "@myllama/extension-api/web";
import { IconLayers } from "@myllama/ui/icons";
import { MemoryGraphPage } from "./MemoryGraphPage.tsx";

export default defineWebExtension({
  pages: [{ path: "memory-graph", title: () => "Memory graph", Component: MemoryGraphPage, nav: { label: "Memory graph", icon: IconLayers } }],
});
