// The knowledge graph in the browser: its page, the `graph` canvas document type, and a project's
// research basis (M17), the entities answers name (M43) and the wiki (M44).
import { defineWebExtension } from "@myllama/extension-api/web";
import { IconBooks, IconBranch } from "@myllama/ui/icons";
import { GraphPage } from "./GraphPage.tsx";
import { GraphView } from "./GraphView.tsx";
import { ProjectBasis } from "./ProjectBasis.tsx";
import { useGraphChat } from "./ChatMarks.tsx";
import { ProjectWiki } from "./Wiki.tsx";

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
  // the wiki of the project's graph (M44)
  projectViews: [{ id: "wiki", label: "Wiki", icon: IconBooks, Component: ProjectWiki }],
  // names the graph knows, marked in answers (M43)
  useChat: useGraphChat,
});
