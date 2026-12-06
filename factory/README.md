# Software Factory — Next 3 Actions

Decoupled, maintainer-only visual queue consuming `factory-queue-v1` JSON from [`scripts/factory_queue.py`](../scripts/factory_queue.py).

- **Hosted URL:** `https://alehar9320.github.io/agentic-odi/factory/` (unlinked, `noindex, nofollow`).
- **Local preview:**

```bash
uv run python scripts/factory_queue.py --live --out factory/factory-queue.json
python3 -m http.server 8765 --directory factory
```

- **Migration path:** Copy `factory/` into any standalone repository and point `./factory-queue.json` at any repo running `scripts/factory_queue.py`.
