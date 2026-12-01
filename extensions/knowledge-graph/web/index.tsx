// The knowledge graph in the browser: its page, the `graph` canvas document type, and a project's
// research basis (M17).
import { defineWebExtension } from "@myllama/extension-api/web";
import { IconBranch } from "@myllama/ui/icons";
import { GraphPage } from "./GraphPage.tsx";
import { GraphView } from "./GraphView.tsx";
import { ProjectBasis } from "./ProjectBasis.tsx";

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
  projectSection: ProjectBasis,
});
