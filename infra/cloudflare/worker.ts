/**
 * Free-plan Living Studio Worker.
 *
 * Workers Static Assets serve the built SPA from `apps/studio/dist`. Requests
 * under `/api/*` are forwarded to the Python sidecar (`apps/studio-api`), which
 * runs on the developer's machine and is published by a free Cloudflare Quick
 * Tunnel. (Running the sidecar inside Cloudflare requires Workers Containers,
 * which is a paid-plan feature.)
 *
 * The Worker answers three `/api/*` routes itself, before the sidecar is
 * consulted: `GET /api/build` reports the release tag, `GET /api/deploy` reports
 * which commit and which bundle this artifact is, and `/api/capabilities`
 * falls back to a local-only manifest when `SIDECAR_URL` is absent so the
 * browser BFF can run fully offline. Every other `/api/*` request returns a 502
 * carrying the shared `{"error": StudioError}` shape, so a dead tunnel reads as
 * a recoverable, actionable failure instead of a blank page or a legacy
 * `{"detail": ...}` blob. The browser BFF then serves canvas data, memory,
 * conversations, and the deterministic assistant from IndexedDB.
 */

interface Env {
  ASSETS: Fetcher;
  /** Public origin of the sidecar, e.g. https://random.trycloudflare.com */
  SIDECAR_URL?: string;
  /** Comma/space-separated extra origins the browser may call directly for a
   * model endpoint, e.g. "https://api.myprovider.com". Curated defaults are
   * always included. */
  LLM_ORIGINS?: string;
  /** Set to "1" to omit HuggingFace/GitHub on-device model origins from connect-src. */
  DISABLE_HOSTED_WEBLLM?: string;
  /** The tag this Worker was deployed from, declared in `wrangler.jsonc`.
   * Answers `GET /api/build`; nothing else about the deployment. */
  RELEASE_VERSION?: string;
  /** The commit this artifact was built from, passed by the deploy command
   * (`wrangler deploy --var COMMIT_SHA:$(git rev-parse HEAD)`). Answers
   * `GET /api/deploy`, which is the route that can say whether a merge reached
   * the branch that deploys — a release tag cannot. */
  COMMIT_SHA?: string;
  /** The Cloudflare deployment id, passed the same way as `COMMIT_SHA`. */
  BUILD_ID?: string;
}

const API_PREFIX = "/api/";

/** Module-scope cache so the entry is resolved once per isolate. */
let entryCache: string | null = null;

/** Resolve the entry bundle name from the asset shelf. */
async function resolveEntry(env: Env): Promise<string> {
  const page = await env.ASSETS.fetch(new Request("https://assets/"));
  if (page.status !== 200) {
    return "unknown";
  }
  const text = await page.text();
  const match = text.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
  return match?.[0] ?? "unresolved";
}

/**
 * Capabilities the Worker can guarantee without any sidecar: local-only data,
 * memory, and the deterministic assistant. Everything that needs a sidecar
 * (connectors, MCP, model proxy, import) is unavailable until one is reachable.
 */
const LOCAL_CAPABILITIES = {
  capabilities: [
    {
      id: "local-data",
      label: "Local canvas data",
      description: "Jobs, steps, and outcomes stored in your browser.",
      available: true,
    },
    {
      id: "local-memory",
      label: "Local memory and conversations",
      description: "Observations, conversation history, and context stored locally.",
      available: true,
    },
    {
      id: "deterministic-assistant",
      label: "Deterministic assistant",
      description: "Answers about your canvas and updates it without a model.",
      available: true,
    },
    {
      id: "browser-model",
      label: "Browser built-in model",
      description: "Uses the browser's built-in large language model when present.",
      available: false,
    },
    {
      id: "endpoint-model",
      label: "Configured model endpoint",
      description: "Calls the model endpoint you configured in Settings directly.",
      available: false,
    },
    {
      id: "sidecar-llm",
      label: "Sidecar model proxy",
      description: "Streams model responses through the local Python sidecar.",
      available: false,
    },
    {
      id: "sidecar-connectors",
      label: "Sidecar connectors",
      description: "Adds third-party data sources through the sidecar.",
      available: false,
    },
    {
      id: "sidecar-mcp",
      label: "Sidecar MCP",
      description: "Runs MCP servers through the sidecar.",
      available: false,
    },
    {
      id: "sidecar-import",
      label: "Sidecar import",
      description: "Imports canvas data and memory from a reachable sidecar.",
      available: false,
    },
  ],
} satisfies Record<string, unknown>;

/** Curated provider origins the browser may call directly in hosted mode. */
const DEFAULT_LLM_ORIGINS = [
  "https://api.openai.com",
  "https://api.anthropic.com",
  "https://generativelanguage.googleapis.com",
  "http://localhost:*",
  "http://127.0.0.1:*",
];

/** The exact source list `connect-src` carries. One function answers both the
 * header and the `/api/capabilities` manifest, so the page's pre-flight cannot
 * disagree with the policy the browser enforces (#1295). */
function connectSrcSources(env: Env): string[] {
  const configured = env.LLM_ORIGINS
    ? String(env.LLM_ORIGINS)
        .split(/[,;\s]+/)
        .filter(Boolean)
    : [];
  return [...DEFAULT_LLM_ORIGINS, ...configured];
}

function buildConnectSrc(env: Env): string {
  return connectSrcSources(env).join(" ");
}

/** On-device WebGPU model weight/WASM origins (kept separate from LLM_ORIGINS). */
const ON_DEVICE_MODEL_ORIGINS = [
  "https://huggingface.co",
  "https://*.hf.co",
  "https://raw.githubusercontent.com",
];

function buildHeaderConnectSrc(env: Env): string {
  const base = connectSrcSources(env);
  const extra = env.DISABLE_HOSTED_WEBLLM === "1" ? [] : ON_DEVICE_MODEL_ORIGINS;
  return [...base, ...extra].join(" ");
}

function securityHeaders(env: Env): Record<string, string> {
  // `style-src 'unsafe-inline'` is required by React's `style` prop, which the
  // Studio uses for a handful of one-off layout values (see EvidenceStream,
  // SkeletonCard). Removing it means moving every one of those into a class in
  // theme.css first. Scripts allow `'wasm-unsafe-eval'` only for lazy
  // `@mlc-ai/web-llm` WebAssembly compilation; `'unsafe-inline'` and
  // `'unsafe-eval'` remain forbidden.
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      `connect-src 'self' ${buildHeaderConnectSrc(env)}`.replace(/\s+/g, " ").trim(),
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
    // The hosted Studio is served over HTTPS only, and a first visit over a
    // hostile network can be downgraded before the redirect lands. HSTS tells
    // the browser to refuse plaintext for a year, including subdomains.
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    // Isolate the Studio from cross-origin windows and resources. No
    // `Cross-Origin-Embedder-Policy`: the model-endpoint fetches allowed by
    // `connect-src` and the blob/image handling in `img-src` require embedding
    // external content, which `require-corp` would break. This absence is
    // deliberate; do not "finish the job" by adding it.
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

function secure(response: Response, env: Env): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders(env))) {
    headers.set(name, value);
  }
  // Reuse the body stream so SSE (`/api/chat`) keeps streaming.
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The one error body every Worker-generated failure carries. */
interface StudioError {
  code: string;
  message: string;
  suggestion?: string;
  retryable?: boolean;
  request_id?: string | null;
  /**
   * Always `"proxy"`: this body was produced by the Worker, not the sidecar.
   * The client uses it to tell a Worker-originated transport failure from a
   * sidecar's own structured application error, even when both are a 502.
   */
  origin?: "proxy";
}

/**
 * Build a Worker-originated failure as the shared `{"error": StudioError}` the
 * sidecar returns, so a dead tunnel reads as a recoverable, actionable failure
 * instead of a blank page or a legacy `{"detail": ...}` blob. The default
 * status is the 502 that means "downstream unreachable"; a route the Worker
 * answers itself passes its own. The returned Response is wrapped with
 * `secure(...)` by its callers.
 */
function sidecarError(
  error: StudioError,
  requestId: string | null,
  init: ResponseInit = { status: 502 },
): Response {
  return Response.json(
    {
      error: {
        code: error.code,
        message: error.message,
        suggestion: error.suggestion ?? null,
        retryable: error.retryable ?? false,
        request_id: requestId,
        origin: "proxy",
      },
    },
    init,
  );
}

function localCapabilitiesResponse(env: Env): Response {
  // The manifest states the origins the header allows, so the SPA can explain a
  // refusal before the first call fails instead of after a silent block (#1295).
  return secure(
    Response.json({ ...LOCAL_CAPABILITIES, llm_origins: connectSrcSources(env) }),
    env,
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("X-Request-ID");

    if (!url.pathname.startsWith(API_PREFIX)) {
      return secure(await env.ASSETS.fetch(request), env);
    }

    // Release identity is the Worker's own answer, so it responds whether or
    // not a sidecar is configured, and before the proxy branch does. It exposes
    // nothing but the declared tag: no env dump, and never a timestamp, because
    // two deploys of one release must report the same string.
    if (url.pathname === "/api/build") {
      if (request.method !== "GET") {
        return secure(
          sidecarError(
            {
              code: "method_not_allowed",
              message: "The build route only answers GET.",
              suggestion: "Read /api/build with GET.",
              retryable: false,
            },
            requestId,
            { status: 405, headers: { Allow: "GET" } },
          ),
          env,
        );
      }
      return secure(
        Response.json(
          { version: env.RELEASE_VERSION ?? "unknown" },
          { headers: { "Cache-Control": "no-store" } },
        ),
        env,
      );
    }

    // The deploy identity, which is not the release identity: a tag shared by two
    // deploys cannot tell a visitor that the merge they are waiting for never
    // landed, and a Worker that moved while its page stayed cached cannot tell
    // either. `entry` is read from this Worker's own asset shelf, so the answer
    // describes the artifact rather than the configuration that named it.
    if (url.pathname === "/api/deploy") {
      if (request.method !== "GET") {
        return secure(
          sidecarError(
            {
              code: "method_not_allowed",
              message: "The deploy route only answers GET.",
              suggestion: "Read /api/deploy with GET.",
              retryable: false,
            },
            requestId,
            { status: 405, headers: { Allow: "GET" } },
          ),
          env,
        );
      }
      const entry = entryCache ?? (await resolveEntry(env));
      entryCache = entry;
      return secure(
        Response.json(
          {
            build_id: env.BUILD_ID ?? "unknown",
            commit: env.COMMIT_SHA ?? "unknown",
            entry,
          },
          { headers: { "Cache-Control": "no-store" } },
        ),
        env,
      );
    }

    const sidecar = env.SIDECAR_URL?.trim().replace(/\/+$/, "");

    // Without a sidecar the Worker can still serve a local-only capabilities
    // manifest so the browser BFF knows what works offline. Anything else
    // under /api needs the sidecar. Like `/api/build` and `/api/deploy`, the
    // route answers only GET, so a probe that guesses the verb is told so
    // rather than handed a manifest that reads as accepted.
    if (!sidecar) {
      if (url.pathname === "/api/capabilities" || url.pathname === "/api/capabilities/") {
        if (request.method !== "GET") {
          return secure(
            sidecarError(
              {
                code: "method_not_allowed",
                message: "The capabilities route only answers GET.",
                suggestion: "Read /api/capabilities with GET.",
                retryable: false,
              },
              requestId,
              { status: 405, headers: { Allow: "GET" } },
            ),
            env,
          );
        }
        return localCapabilitiesResponse(env);
      }
      console.error(
        "sidecar proxy: SIDECAR_URL is not configured (request_id=%s)",
        requestId ?? "-",
      );
      return secure(
        sidecarError(
          {
            code: "mcp_unreachable",
            message: "The studio sidecar isn't configured.",
            suggestion: "Set SIDECAR_URL and redeploy.",
            retryable: false,
          },
          requestId,
        ),
        env,
      );
    }

    // The Quick Tunnel routes by hostname, so the Worker's Host must not leak.
    // The allowlist is the point: the sidecar asks for Authorization, Content-Type,
    // Accept, Accept-Language, Last-Event-ID and the request id, and nothing else
    // crosses the tunnel. Copying the client's headers wholesale would forward
    // cookies, origin, referer, and any browser-extension header to a machine the
    // person owns, where they are useless and logged by anything that logs headers.
    // `accept-encoding` is deliberately excluded: the Worker's own fetch
    // negotiates encoding, and copying it can produce a double-encoded stream.
    const FORWARDED_HEADERS = [
      "authorization",
      "content-type",
      "accept",
      "accept-language",
      "last-event-id",
      "x-request-id",
    ] as const;
    const headers = new Headers();
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }

    const target = new URL(`${url.pathname}${url.search}`, `${sidecar}/`);

    try {
      // Returning the upstream Response directly preserves SSE streaming for
      // `/api/chat`.
      return secure(
        await fetch(
          new Request(target, {
            method: request.method,
            headers,
            body: request.body,
            redirect: "manual",
          }),
        ),
        env,
      );
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      console.error(
        "sidecar proxy: sidecar unreachable at %s (request_id=%s): %s",
        sidecar,
        requestId ?? "-",
        cause,
      );
      return secure(
        sidecarError(
          {
            code: "mcp_unreachable",
            message: "The studio sidecar isn't reachable.",
            suggestion: "Start the sidecar locally (python scripts/dev.py), then try again.",
            retryable: true,
          },
          requestId,
        ),
        env,
      );
    }
  },
} satisfies ExportedHandler<Env>;
