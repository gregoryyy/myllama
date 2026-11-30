// The knowledge graph in the browser: its page, and the `graph` canvas document type.
import { defineWebExtension } from "@myllama/extension-api/web";
import { IconBranch } from "@myllama/ui/icons";
import { GraphPage } from "./GraphPage.tsx";
import { GraphView } from "./GraphView.tsx";

export default defineWebExtension({
  pages: [
    {
      path: "knowledge-graph",
      title: () => "Knowledge graph",
      Component: GraphPage,
      nav: { label: "Knowledge graph", icon: IconBranch },
    },
  ],
  documentViews: { graph: GraphView },
});
