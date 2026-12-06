// The tests of every package, app and extension (`just test`). Claude Code's worktrees are other
// checkouts of the repo, with their own dependencies: their tests run there, not here.
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ".claude/worktrees/**"] },
});
