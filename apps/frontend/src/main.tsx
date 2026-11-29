import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { provideHost } from "@myllama/ui/host";
import { App } from "./App.tsx";
import { FileEditor } from "./components/canvas/FileEditor.tsx";
import { loadExtensions } from "./extensions.ts";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// what extensions use of the app
provideHost({ FileEditor });

void loadExtensions().finally(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  ),
);
