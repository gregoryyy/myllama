// Notebooks in the browser: the canvas shows a notebook document with runnable Python cells.
import { defineWebExtension } from "@myllama/extension-api/web";
import { NotebookView } from "./NotebookView.tsx";

export default defineWebExtension({
  documentViews: { notebook: NotebookView },
});
