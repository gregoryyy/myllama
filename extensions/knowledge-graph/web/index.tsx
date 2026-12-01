// The knowledge graph in the browser: its page, the `graph` canvas document type, and a project's
// research basis (M17), and the entities answers name (M43).
import { defineWebExtension } from "@myllama/extension-api/web";
import { IconBranch } from "@myllama/ui/icons";
import { GraphPage } from "./GraphPage.tsx";
import { GraphView } from "./GraphView.tsx";
import { ProjectBasis } from "./ProjectBasis.tsx";
import { useGraphChat } from "./ChatMarks.tsx";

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
  // names the graph knows, marked in answers (M43)
  useChat: useGraphChat,
});
