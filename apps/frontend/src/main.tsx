import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { provideHost } from "@myllama/ui/host";
import { App } from "./App.tsx";
import { FileEditor } from "./components/canvas/FileEditor.tsx";
import { loadExtensions } from "./extensions.ts";
import { signIn, SignInNeeded } from "./session.tsx";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// what extensions use of the app
provideHost({ FileEditor });

const root = createRoot(document.getElementById("root")!);
const showSignIn = () => root.render(<SignInNeeded />);
// signed out while the page is open (the token was renewed elsewhere)
window.addEventListener("myllama:signed-out", showSignIn);

void signIn().then((state) =>
  state === "needed"
    ? showSignIn()
    : loadExtensions().finally(() =>
        root.render(
          <StrictMode>
            <QueryClientProvider client={queryClient}>
              <App />
            </QueryClientProvider>
          </StrictMode>,
        ),
      ),
);
