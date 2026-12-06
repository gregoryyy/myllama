# myllama: tasks around the code. Node tasks stay pnpm scripts (pnpm dev, test, typecheck, metrics);
# recipes here call them, and add what pnpm doesn't cover: instances, services, documents, releases.
#   just setup           a fresh clone: check tools, install, list optional tools
#   just extension add NAME   an optional extension at your own risk (claude-code, codex, vibe, pymupdf)
#   just check           typecheck + lint/format + tests + code metrics + dependency audits (before a commit)
#   just instance NAME   a separate myllama with its own data folder and ports (test, demo, …)
#   just worker [EXTRA]  install the Python worker's packages (ner: GLiNER, tts: Kokoro)
#   just searxng-up      local web search in Docker (searxng-down stops it)
#   just pdfs [PATHS]    a PDF next to every Markdown document (just pdf FILE for one; just clean)
#   just release V MSG   tag main as vV with message MSG and push the tag (checks RELEASE.md first)

# List recipes
default:
    @just --list

# --- Code ------------------------------------------------------------------------------------------

# Prepare a fresh clone: check the required tools, install packages, report the optional ones
setup:
    #!/usr/bin/env bash
    set -euo pipefail
    fail=0
    major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
    if [ "$major" -ge 24 ]; then echo "ok    node $(node -v)"; else echo "MISSING node 24 or newer (brew install node)"; fail=1; fi
    if command -v pnpm >/dev/null; then echo "ok    pnpm $(pnpm -v)"; else echo "MISSING pnpm (corepack enable pnpm, or brew install pnpm)"; fail=1; fi
    [ "$fail" = 0 ] || exit 1
    pnpm install
    echo
    echo "Models (at least one is needed):"
    for t in ollama claude codex vibe; do
      if command -v $t >/dev/null; then echo "  ok    $t"; else echo "  -     $t"; fi
    done
    echo "  API keys are added in Settings → Providers."
    echo "Optional:"
    for t in uv whisper-cli ffmpeg docker pandoc; do
      if command -v $t >/dev/null; then echo "  ok    $t"; else echo "  -     $t"; fi
    done
    echo "  uv: just worker (PDF tables, Office, OCR); whisper-cli + ffmpeg: dictation;"
    echo "  docker: just searxng-up (web search); pandoc: just pdfs and DOCX export."
    echo
    echo "Next: just check, then just dev (http://127.0.0.1:5173)."

# Add or remove an optional extension, at your own risk (extensions/optional): claude-code, codex, vibe, pymupdf
extension action name:
    #!/usr/bin/env bash
    set -euo pipefail
    src="{{justfile_directory()}}/extensions/optional/{{name}}"
    dir="${MYLLAMA_HOME:-$HOME/.myllama}/extensions"
    [ -d "$src" ] || { echo "no extension '{{name}}' (have: $(ls {{justfile_directory()}}/extensions/optional | grep -v README | tr '\n' ' '))" >&2; exit 1; }
    case "{{action}}" in
      add)
        mkdir -p "$dir"
        ln -sfn "$src" "$dir/{{name}}"
        node -e 'const r=require(process.argv[1]).myllama.risk; if(r){console.log("\nAt your own risk: "+r.note); console.log("Terms: "+r.terms); r.needs.forEach(n=>console.log("  - "+n))}' "$src/package.json"
        echo; echo "Added {{name}}. Restart myllama (providers: then accept their terms in Settings → Providers)." ;;
      remove)
        rm -f "$dir/{{name}}"; echo "Removed {{name}}. Restart myllama." ;;
      *) echo "use: just extension add|remove NAME" >&2; exit 1 ;;
    esac

# Licenses of the npm packages (--notice: a third-party notice in Markdown)
licenses *ARGS:
    @node utils/licenses.mjs {{ARGS}}

# Install the workspace's packages
install:
    pnpm install

# Server and UI with hot reload (~/.myllama), UI on http://127.0.0.1:5173
dev:
    pnpm dev

# Open myllama in the default browser, signed in, e.g. `just open` or `just open 5203`. The server opens
# a link with a one-time code (the token never goes on a command line, where others could read it).
open port="":
    #!/usr/bin/env bash
    set -euo pipefail
    server="${MYLLAMA_PORT:-7331}"
    port="{{port}}"
    if [[ -z "$port" ]]; then
      # the dev UI if it runs, else the server that serves the built UI
      if nc -z 127.0.0.1 "${MYLLAMA_WEB_PORT:-5173}" 2>/dev/null; then port="${MYLLAMA_WEB_PORT:-5173}"; else port="$server"; fi
    fi
    curl -sf -X POST -H "content-type: application/json" -d "{\"port\":$port}" "http://127.0.0.1:$server/api/session/open" >/dev/null \
      || { echo "myllama doesn't answer on port $server (start it first, or set MYLLAMA_PORT)" >&2; exit 1; }
    echo "opened http://localhost:$port in the default browser"

# Build the UI and serve it from the server on http://127.0.0.1:7331
start:
    pnpm start

# Run the tests, e.g. `just test apps/backend/src/voice.test.ts`
test *ARGS:
    pnpm -s vitest run {{ARGS}}

# Type check every package
typecheck:
    pnpm -s typecheck

# Lint and check the formatting with Biome (biome.json); FILES narrows it, --write applies the safe fixes
lint *ARGS:
    pnpm -s lint {{ARGS}}

# Format the code with Biome
format *FILES:
    pnpm -s format {{FILES}}

# Static code metrics (docs/static-analysis.md)
metrics *ARGS:
    pnpm -s metrics {{ARGS}}

# Everything to run before a commit: types, lint, tests (including the metrics limits), the docs' wording, audits
check: typecheck lint test unslop audit

# Known vulnerabilities in the npm packages and the Python worker's (OSV); skipped without a network
audit:
    #!/usr/bin/env bash
    set -uo pipefail
    cd "{{justfile_directory()}}"
    if ! curl -sf --max-time 5 -o /dev/null https://registry.npmjs.org/; then echo "audit skipped: no network"; exit 0; fi
    fail=0
    pnpm audit || fail=1
    if command -v uv >/dev/null; then
      (cd services/py-worker && uv audit --preview-features audit-command --frozen) || fail=1
    else
      echo "uv missing: the Python worker's packages were not audited"
    fi
    exit $fail

# Headings and stock phrases of generated text in the docs (.claude/skills/unslop/SKILL.md)
unslop *FILES:
    @cd "{{justfile_directory()}}" && node utils/unslop.mjs {{FILES}}

# Needs ~/.cache/longmemeval/longmemeval_oracle.json; the report goes to .instances/memeval/run/report.md.
# Example: `just memeval --models ollama:llama3.1:8b --per-type 5`; `--replay-only` replays the history
# and counts how the kept memories are dated (replay.md), without asking or judging.
# Memory evaluation (M38): LongMemEval questions with memory on, against a long-context control and no history
memeval *ARGS:
    @cd "{{justfile_directory()}}/apps/memeval" && ../backend/node_modules/.bin/tsx src/run.ts {{ARGS}}

# Retrieval eval (M31): 30 questions over the docs at a git ref, the library search with and without
# each reranker. Needs Ollama with an embedding model; the report goes to .instances/rageval/run/report.md.
# Example: `just rageval --rerank off,BAAI/bge-reranker-v2-m3`
rageval *ARGS:
    @cd "{{justfile_directory()}}/apps/rageval" && ../backend/node_modules/.bin/tsx src/run.ts {{ARGS}}

# --- Instances --------------------------------------------------------------------------------------
# A separate myllama with its own data folder, so testing never touches ~/.myllama. The server port
# is 7331 + OFFSET, the UI 5173 + OFFSET. API keys go to a file in the instance's folder, not the
# Keychain. Example: `just instance test 30` → data in .instances/test, UI on http://127.0.0.1:5203

# Start an instance with its own data folder (in .instances/NAME) and ports
instance name="test" offset="30":
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}"
    home="$PWD/.instances/{{name}}"
    mkdir -p "$home"
    port=$((7331 + {{offset}})); web=$((5173 + {{offset}}))
    echo "instance {{name}}: data $home, server :$port, UI http://127.0.0.1:$web"
    export MYLLAMA_HOME="$home" MYLLAMA_SECRETS=file MYLLAMA_PORT=$port MYLLAMA_WEB_PORT=$web
    pnpm --filter @myllama/backend run dev & server=$!
    trap 'kill $server 2>/dev/null' EXIT
    pnpm --filter @myllama/frontend exec vite --bypass-lock

# Delete an instance's data folder
instance-reset name:
    rm -rf "{{justfile_directory()}}/.instances/{{name}}"

# --- Services -----------------------------------------------------------------------------------------

# Install the Python worker (uv); extras: ocr (default), ner (GLiNER, ~1 GB), tts (Kokoro)
worker *EXTRAS="ocr":
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}/services/py-worker"
    args=(); for e in {{EXTRAS}}; do args+=(--extra "$e"); done
    unset VIRTUAL_ENV
    uv sync "${args[@]}"

# Start local web search (SearXNG in Docker, http://127.0.0.1:8888)
searxng-up:
    docker compose -f "{{justfile_directory()}}/services/searxng/docker-compose.yml" up -d

# Stop local web search
searxng-down:
    docker compose -f "{{justfile_directory()}}/services/searxng/docker-compose.yml" down

# --- Releases -----------------------------------------------------------------------------------------
# Versions are tags on main (docs/RELEASE.md): vX.Y.0 starts a line of work, patch versions follow.

# Tag main as vVERSION and push the tag, e.g. `just release 0.4.6 "M25: images"`
release version message:
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}"
    v="v{{version}}"
    [[ "{{version}}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "version must be X.Y.Z" >&2; exit 1; }
    [[ "$(git branch --show-current)" == main ]] || { echo "not on main" >&2; exit 1; }
    [[ -z "$(git status --porcelain)" ]] || { echo "uncommitted changes" >&2; exit 1; }
    git fetch --quiet origin main --tags
    [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || { echo "main differs from origin/main: push or pull first" >&2; exit 1; }
    ! git rev-parse -q --verify "refs/tags/$v" >/dev/null || { echo "tag $v exists" >&2; exit 1; }
    grep -q "^## $v " docs/RELEASE.md || { echo "docs/RELEASE.md has no '## $v' entry yet" >&2; exit 1; }
    [[ "$(node -p 'require("./package.json").version')" == "{{version}}" ]] || { echo "package.json's version isn't {{version}}: set it and commit first" >&2; exit 1; }
    git tag -a "$v" -m "{{message}}"
    git push origin "$v"
    echo "tagged $v on $(git rev-parse --short HEAD)"

# The version tags with their messages, newest last
versions:
    @git -C "{{justfile_directory()}}" tag -n1 --sort=v:refname

# --- Documents: Markdown → PDF (from ../lakeshore, adapted from ../propeller and kibitz) -------------
# pandoc (Markdown → standalone HTML, images and scripts embedded) + headless Chrome (HTML → A4 PDF),
# typography from utils/pdf/style.css. Documents with ```mermaid blocks get utils/pdf/mermaid.html,
# which draws the diagrams (pandoc downloads Mermaid once per build).
# LaTeX: math in $…$, $$…$$, $`…`$ and ```math blocks becomes MathML. A ```latex block is typeset by
# utils/pdf/latex.lua (latex → dvisvgm) and embedded as SVG; that needs TeX Live
# (brew install --cask mactex-no-gui). Math written as \[ … \] and \( … \) is rewritten to $$ … $$
# and $…$ by utils/pdf/texmath.py on a temporary copy; the source is never changed.
# Needs `brew install pandoc` and Google Chrome (CHROME=/path/to/chrome to use another).
# Incremental: .pdfstamps/ records a hash of (source + build inputs) and of the output produced, so an
# unchanged file is skipped; images are not hashed: after editing only an image, delete the PDF.

chrome   := env_var_or_default("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
css      := justfile_directory() / "utils/pdf/style.css"
mermaid  := justfile_directory() / "utils/pdf/mermaid.html"
latex    := justfile_directory() / "utils/pdf/latex.lua"
texmath  := justfile_directory() / "utils/pdf/texmath.py"
stampdir := justfile_directory() / ".pdfstamps"

# Every Markdown file under PATHS (default: the whole repo), except agent instructions (AGENTS.md,
# CLAUDE.md, SKILL.md), .github/, .claude/ and the example config. Uses git, so ignored files are skipped.
[private]
sources *PATHS:
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}"
    git ls-files --cached --others --exclude-standard -- {{PATHS}} \
        | grep -E '\.md$' | grep -Ev '(^|/)(AGENTS|CLAUDE|SKILL)\.md$' | grep -Ev '^(\.github|\.claude|config\.example)/' | sort

# PDF next to a Markdown file, e.g. docs/user-guide.md → docs/user-guide.md.pdf
pdf file:
    #!/usr/bin/env bash
    set -euo pipefail
    src="{{file}}"
    case "$src" in *.md) ;; *) echo "ERROR: not a .md file: $src" >&2; exit 2 ;; esac
    dir="$(cd "$(dirname "$src")" && pwd)"
    base="$(basename "$src")"
    out="$dir/$base.pdf"
    # Rebuild only outdated PDFs. The stamp is a hash of (source + build inputs) and of the PDF that
    # build produced: it survives git's mtime changes, and both halves matter, since git can replace
    # the PDF under an unchanged source. Without a stamp, a PDF newer than its inputs is adopted.
    mkdir -p "{{stampdir}}"
    hash="$(cat "$src" "{{css}}" "{{mermaid}}" "{{latex}}" "{{texmath}}" | shasum -a 256 | cut -d' ' -f1)"
    stamp="{{stampdir}}/$(printf '%s' "$out" | shasum -a 256 | cut -c1-16).sha"
    if [ -f "$out" ]; then
        outhash="$(shasum -a 256 "$out" | cut -d' ' -f1)"
        if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$hash $outhash" ]; then
            echo "up to date: $out"; exit 0
        fi
        if [ ! -f "$stamp" ] && [ "$out" -nt "$src" ] && [ "$out" -nt "{{css}}" ] && [ "$out" -nt "{{mermaid}}" ] && [ "$out" -nt "{{latex}}" ] && [ "$out" -nt "{{texmath}}" ]; then
            printf '%s %s\n' "$hash" "$outhash" > "$stamp"
            echo "up to date: $out"; exit 0
        fi
    fi
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    extra=()
    if grep -q '^```mermaid' "$src"; then extra=(--include-in-header "{{mermaid}}"); fi
    python3 -I "{{texmath}}" "$src" > "$tmp/src.md"
    LATEX_CACHE="{{stampdir}}/latex" pandoc "$tmp/src.md" -f gfm+tex_math_dollars+tex_math_gfm -o "$tmp/doc.html" \
        --standalone --embed-resources --math-method=mathml --lua-filter "{{latex}}" \
        --resource-path "$dir" --css "{{css}}" --metadata pagetitle="$base" ${extra[@]+"${extra[@]}"}
    # Chrome headless sometimes finishes the PDF but never exits: run it in the background, wait for
    # the output file (or for it to exit), then stop it.
    "{{chrome}}" --headless --disable-gpu --no-first-run --no-default-browser-check --disable-extensions \
        --virtual-time-budget=15000 --timeout=20000 --user-data-dir="$tmp/chrome-profile" \
        --no-pdf-header-footer --print-to-pdf="$tmp/out.pdf" "$tmp/doc.html" >"$tmp/chrome.log" 2>&1 &
    pid=$!
    done=""
    for _ in $(seq 1 120); do
        if ! kill -0 "$pid" 2>/dev/null; then done=1; break; fi
        if [ -s "$tmp/out.pdf" ]; then
            s1=$(wc -c < "$tmp/out.pdf"); sleep 0.5; s2=$(wc -c < "$tmp/out.pdf" 2>/dev/null || echo 0)
            if [ "$s1" = "$s2" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; done=1; break; fi
        fi
        sleep 0.5
    done
    if [ -z "$done" ]; then kill -9 "$pid" 2>/dev/null || true; echo "ERROR: Chrome timed out after 60 s" >&2; cat "$tmp/chrome.log" >&2; exit 1; fi
    if [ ! -s "$tmp/out.pdf" ]; then echo "ERROR: Chrome produced no PDF" >&2; cat "$tmp/chrome.log" >&2; exit 1; fi
    mv "$tmp/out.pdf" "$out"
    printf '%s %s\n' "$hash" "$(shasum -a 256 "$out" | cut -d' ' -f1)" > "$stamp"
    echo "wrote $out"

# PDF for every Markdown file under PATHS, e.g. `just pdfs docs`
pdfs *PATHS:
    #!/usr/bin/env bash
    set -uo pipefail
    cd "{{justfile_directory()}}"
    fail=0
    while IFS= read -r f; do
        echo "── $f"
        just pdf "$f" || { echo "FAILED: $f" >&2; fail=1; }
    done < <(just sources {{PATHS}})
    exit $fail

# PDF for every Markdown file under PATHS (same as pdfs)
docs *PATHS: (pdfs PATHS)

# Remove the generated PDFs and build stamps
clean:
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}"
    find . -type f \( -name '*.md.html' -o -name '*.md.pdf' \) -not -path '*/node_modules/*' -not -path '*/.venv/*' -not -path './.instances/*' -delete
    rm -rf .pdfstamps
