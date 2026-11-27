# SearXNG for myllama

A private meta-search instance: free, no API keys, queries several engines at once.

```bash
export SEARXNG_SECRET=$(openssl rand -hex 32)
docker compose up -d
```

Without the Compose plugin, the same container with plain Docker (run from this folder):

```bash
docker run -d --name myllama-searxng --restart unless-stopped \
  -p 127.0.0.1:8888:8080 \
  -v "$PWD/settings.yml:/etc/searxng/settings.yml:ro" \
  -e SEARXNG_SECRET="$(openssl rand -hex 32)" \
  searxng/searxng:latest
```

Check it: `curl -s "http://127.0.0.1:8888/search?q=test&format=json" | head -c 200`
(HTTP 403 means JSON output is off; 429 means the rate limiter is on.)

Then in `~/.myllama/config.yaml`:

```yaml
search:
  backend: searxng
  searxng:
    url: http://127.0.0.1:8888
    categories: [general]
    # engines: [duckduckgo, brave, wikipedia, startpage]
    # blockedDomains: [pinterest.com]
```

All `searxng` keys are defined in `packages/search/src/searxng.ts` (`SearxngConfig`).
`settings.yml` here turns on JSON output and turns off the rate limiter, the two settings a default
SearXNG install gets wrong for API use.
