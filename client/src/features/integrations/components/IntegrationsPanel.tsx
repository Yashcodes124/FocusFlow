import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  GitBranch,
  KeyRound,
  Mail,
  Plus,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  integrationsService,
  type ApiKeySummary,
  type CreatedApiKey,
} from "../services/integrationsService";
import { extractApiErrorMessage } from "../../../lib/api";
import { useToast } from "../../../context/toastContextValue";
import { Button } from "../../../components/ui/Button";

const MCP_TOOLS = [
  { name: "get_today_capacity", desc: "Daily budget, meetings & utilization" },
  { name: "list_tasks", desc: "Query tasks by status, due date or search" },
  { name: "create_task", desc: "Add prioritized tasks straight from IDE" },
  { name: "start_focus_session", desc: "Start a server-synced focus block" },
  { name: "log_interruption_or_pause", desc: "Pause timer with interruption reason" },
  { name: "save_context_snapshot", desc: "Store breadcrumb & next micro-step" },
  { name: "mcp:health", desc: "Verify connection status, sessions & latency" },
] as const;

function formatKeyDate(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function IntegrationsPanel() {
  const toast = useToast();
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newKeyName, setNewKeyName] = useState("");
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<CreatedApiKey | null>(null);

  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  const origin = useMemo(() => {
    if (typeof window !== "undefined" && window.location?.origin) {
      return window.location.origin;
    }
    return "http://localhost:3000";
  }, []);

  const loadKeys = useCallback(async () => {
    setError(null);
    try {
      const list = await integrationsService.listApiKeys();
      setKeys(list);
    } catch (err) {
      setError(extractApiErrorMessage(err, "Unable to load API keys."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void integrationsService
      .listApiKeys()
      .then((list) => {
        if (active) {
          setKeys(list);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(extractApiErrorMessage(err, "Unable to load API keys."));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const copyText = async (id: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedToken(id);
      toast.success(`${label} copied`);
      window.setTimeout(() => {
        setCopiedToken((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      toast.error("Clipboard copy unavailable", {
        description: "Select and copy the snippet manually.",
      });
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newKeyName.trim();
    if (!trimmed) {
      toast.warning("Key name required", {
        description: 'Enter a label like "Cursor MCP" or "GitHub Webhook".',
      });
      return;
    }

    setCreating(true);
    setError(null);
    try {
      const created = await integrationsService.createApiKey(trimmed);
      setRevealedKey(created);
      setKeys((prev) => [
        {
          id: created.id,
          name: created.name,
          keyPrefix: created.keyPrefix,
          scopes: created.scopes,
          hasWebhookSecret: created.hasWebhookSecret,
          lastUsedAt: created.lastUsedAt,
          createdAt: created.createdAt,
        },
        ...prev,
      ]);
      setNewKeyName("");
      toast.success("API key created", {
        description: "Copy your key and webhook secret now — shown once.",
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not create API key.");
      setError(msg);
      toast.error("Could not create API key", { description: msg });
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeKey = async (keyItem: ApiKeySummary) => {
    setRevokingId(keyItem.id);
    setError(null);
    try {
      await integrationsService.revokeApiKey(keyItem.id);
      setKeys((prev) => prev.filter((k) => k.id !== keyItem.id));
      if (revealedKey?.id === keyItem.id) {
        setRevealedKey(null);
      }
      toast.info("API key revoked", {
        description: `${keyItem.name} (${keyItem.keyPrefix}…) can no longer authenticate.`,
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not revoke API key.");
      setError(msg);
      toast.error("Revocation failed", { description: msg });
    } finally {
      setRevokingId(null);
    }
  };

  const activeKeyPrefix = revealedKey?.keyPrefix ?? keys[0]?.keyPrefix ?? "<keyPrefix>";
  const mcpEndpointUrl = `${origin}/api/mcp`;
  const githubWebhookUrl = `${origin}/api/ingest/github/${activeKeyPrefix}`;
  const emailIngestUrl = `${origin}/api/ingest/email`;

  const mcpJsonConfig = useMemo(() => {
    const authToken = revealedKey?.rawKey ?? "<YOUR_FF_LIVE_API_KEY>";
    return JSON.stringify(
      {
        mcpServers: {
          focusflow: {
            type: "http",
            url: mcpEndpointUrl,
            headers: {
              Authorization: `Bearer ${authToken}`,
            },
          },
        },
      },
      null,
      2,
    );
  }, [mcpEndpointUrl, revealedKey?.rawKey]);

  const emailCurlExample = useMemo(() => {
    const authToken = revealedKey?.rawKey ?? "<YOUR_FF_LIVE_API_KEY>";
    return `curl -X POST "${emailIngestUrl}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${authToken}" \\
  -d '{
    "from": "client@acme.com",
    "subject": "[HIGH] Ship Q4 deployment checklist",
    "textBody": "Please review release notes before Friday.",
    "messageId": "<msg-001@acme.com>"
  }'`;
  }, [emailIngestUrl, revealedKey?.rawKey]);

  return (
    <section
      aria-labelledby="integrations-hub-heading"
      data-testid="integrations-panel"
      className="surface-card space-y-6 rounded-xl p-6"
    >
      {/* Header */}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-brand" aria-hidden="true" />
            <h2
              id="integrations-hub-heading"
              className="text-base font-semibold text-ink"
            >
              Developer &amp; Integrations Hub
            </h2>
          </div>
          <p className="mt-1 text-xs text-ink-secondary">
            Generate scoped API keys for Cursor / Claude Code / Gemini CLI via
            MCP, GitHub issue &amp; PR webhooks, and inbound email task capture.
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50/90 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadKeys()}
            className="cursor-pointer underline underline-offset-2 hover:opacity-80"
          >
            Retry
          </button>
        </div>
      )}

      {/* 1. API Keys Manager */}
      <div className="space-y-4 border-t border-line pt-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-ink-muted" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-ink">Scoped API Keys</h3>
        </div>

        <form onSubmit={handleCreateKey} className="flex flex-col gap-2 sm:flex-row">
          <label htmlFor="new-api-key-name" className="sr-only">
            API key name
          </label>
          <input
            id="new-api-key-name"
            type="text"
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder='e.g. "Cursor MCP" or "GitHub Webhook"'
            maxLength={80}
            data-testid="api-key-name-input"
            className="min-h-[40px] flex-1 rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-muted focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15 dark:focus:border-teal-400"
          />
          <Button
            type="submit"
            size="md"
            loading={creating}
            data-testid="create-api-key-btn"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Generate key
          </Button>
        </form>

        {/* One-Time Secret Reveal Banner */}
        {revealedKey && (
          <div
            role="status"
            data-testid="api-key-reveal-banner"
            className="space-y-3 rounded-xl border border-amber-300/90 bg-amber-50/80 p-4 dark:border-amber-800/70 dark:bg-amber-950/30"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
                  aria-hidden="true"
                />
                <div>
                  <p className="text-xs font-semibold text-amber-950 dark:text-amber-100">
                    Shown once — store safely before closing ({revealedKey.name})
                  </p>
                  <p className="mt-0.5 text-xs text-amber-900/80 dark:text-amber-200/80">
                    FocusFlow only stores a cryptographic hash of your API key.
                    You won&apos;t be able to view the full key again after
                    dismissing this banner.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRevealedKey(null)}
                aria-label="Dismiss one-time key banner"
                className="cursor-pointer rounded-md p-1 text-amber-800 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-900/50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                <span className="w-28 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-amber-900 dark:text-amber-200">
                  API Key
                </span>
                <code
                  data-testid="revealed-raw-key"
                  className="min-w-0 flex-1 overflow-x-auto rounded-md border border-amber-200 bg-surface px-2.5 py-1.5 font-mono text-xs text-ink dark:border-amber-900/60"
                >
                  {revealedKey.rawKey}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText("raw-key", revealedKey.rawKey, "API key")
                  }
                  data-testid="copy-raw-key-btn"
                  className="inline-flex min-h-[34px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-amber-300 bg-surface px-3 text-xs font-medium text-amber-950 hover:bg-amber-100/70 dark:border-amber-800 dark:text-amber-100 dark:hover:bg-surface-hover"
                >
                  {copiedToken === "raw-key" ? (
                    <>
                      <Check
                        className="h-3.5 w-3.5 text-emerald-600"
                        aria-hidden="true"
                      />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy Key
                    </>
                  )}
                </button>
              </div>

              {revealedKey.webhookSecret && (
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                  <span className="w-28 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-amber-900 dark:text-amber-200">
                    Webhook Secret
                  </span>
                  <code
                    data-testid="revealed-webhook-secret"
                    className="min-w-0 flex-1 overflow-x-auto rounded-md border border-amber-200 bg-surface px-2.5 py-1.5 font-mono text-xs text-ink dark:border-amber-900/60"
                  >
                    {revealedKey.webhookSecret}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        "webhook-secret",
                        revealedKey.webhookSecret!,
                        "Webhook secret",
                      )
                    }
                    data-testid="copy-webhook-secret-btn"
                    className="inline-flex min-h-[34px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-amber-300 bg-surface px-3 text-xs font-medium text-amber-950 hover:bg-amber-100/70 dark:border-amber-800 dark:text-amber-100 dark:hover:bg-surface-hover"
                  >
                    {copiedToken === "webhook-secret" ? (
                      <>
                        <Check
                          className="h-3.5 w-3.5 text-emerald-600"
                          aria-hidden="true"
                        />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy Secret
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Active Keys Table */}
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line bg-subtle/60 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                <th className="px-3.5 py-2.5">Name</th>
                <th className="px-3.5 py-2.5">Prefix</th>
                <th className="px-3.5 py-2.5">Last Used</th>
                <th className="px-3.5 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading ? (
                <tr>
                  <td colSpan={4} className="px-3.5 py-4 text-ink-muted">
                    Loading active keys…
                  </td>
                </tr>
              ) : keys.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="px-3.5 py-5 text-center text-ink-muted"
                  >
                    No active API keys yet. Generate one above to connect an IDE
                    or webhook.
                  </td>
                </tr>
              ) : (
                keys.map((keyItem) => (
                  <tr
                    key={keyItem.id}
                    data-testid={`api-key-row-${keyItem.keyPrefix}`}
                    className="transition-colors hover:bg-surface-hover/50"
                  >
                    <td className="px-3.5 py-2.5 font-medium text-ink">
                      {keyItem.name}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono tabular-nums text-ink-secondary">
                      {keyItem.keyPrefix}…
                    </td>
                    <td className="px-3.5 py-2.5 font-mono tabular-nums text-ink-muted">
                      {formatKeyDate(keyItem.lastUsedAt)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right">
                      <button
                        type="button"
                        disabled={revokingId === keyItem.id}
                        onClick={() => void handleRevokeKey(keyItem)}
                        data-testid={`revoke-api-key-${keyItem.keyPrefix}`}
                        className="inline-flex min-h-[30px] cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {revokingId === keyItem.id ? "Revoking…" : "Revoke"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Native MCP Server Setup Card */}
      <div className="space-y-3 border-t border-line pt-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-brand" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-ink">
                Native MCP Server (Cursor / Claude Code / Gemini CLI)
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Streamable HTTP MCP endpoint for controlling tasks, focus blocks,
              and capacity straight from your editor.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              void copyText("mcp-json", mcpJsonConfig, "MCP JSON config")
            }
            data-testid="copy-mcp-config-btn"
          >
            {copiedToken === "mcp-json" ? (
              <>
                <Check
                  className="h-3.5 w-3.5 text-emerald-600"
                  aria-hidden="true"
                />
                Copied JSON
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy MCP JSON Config
              </>
            )}
          </Button>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <span className="text-xs font-medium text-ink-muted">Endpoint:</span>
          <code
            data-testid="mcp-endpoint-url"
            className="flex-1 overflow-x-auto rounded-md border border-line bg-subtle px-2.5 py-1.5 font-mono text-xs text-ink"
          >
            {mcpEndpointUrl}
          </code>
          <button
            type="button"
            onClick={() =>
              void copyText("mcp-url", mcpEndpointUrl, "MCP endpoint URL")
            }
            className="inline-flex min-h-[32px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
          >
            {copiedToken === "mcp-url" ? (
              <Check
                className="h-3.5 w-3.5 text-emerald-600"
                aria-hidden="true"
              />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Copy URL
          </button>
        </div>

        <pre
          data-testid="mcp-json-snippet"
          className="overflow-x-auto rounded-lg border border-slate-800 bg-[#0D1117] p-3.5 font-mono text-xs leading-5 text-slate-100"
        >
          <code>{mcpJsonConfig}</code>
        </pre>

        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {MCP_TOOLS.map((tool) => (
            <div
              key={tool.name}
              className="flex items-baseline justify-between gap-2 rounded-md border border-line bg-subtle/60 px-2.5 py-1.5 text-xs"
            >
              <code className="font-mono font-medium text-brand">
                {tool.name}
              </code>
              <span className="truncate text-[11px] text-ink-muted">
                {tool.desc}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Omnichannel Capture (GitHub & Inbound Email) */}
      <div className="grid grid-cols-1 gap-4 border-t border-line pt-5 lg:grid-cols-2">
        {/* GitHub Webhook */}
        <div className="flex flex-col justify-between space-y-3 rounded-lg border border-line bg-subtle/50 p-4">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <GitBranch
                className="h-4 w-4 text-ink-secondary"
                aria-hidden="true"
              />
              <h3 className="text-sm font-semibold text-ink">
                GitHub Issues &amp; PR Webhook
              </h3>
            </div>
            <p className="text-xs leading-5 text-ink-secondary">
              Automatically creates deduplicated tasks when issues or PR reviews
              are assigned and completes them when closed.
            </p>
            <div>
              <span className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Payload URL
              </span>
              <div className="mt-1 flex items-center gap-1.5">
                <code
                  data-testid="github-webhook-url"
                  className="min-w-0 flex-1 overflow-x-auto rounded-md border border-line bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
                >
                  {githubWebhookUrl}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      "github-url",
                      githubWebhookUrl,
                      "GitHub webhook URL",
                    )
                  }
                  aria-label="Copy GitHub webhook URL"
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-line-strong bg-surface text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  {copiedToken === "github-url" ? (
                    <Check
                      className="h-3.5 w-3.5 text-emerald-600"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-2 pt-1 text-xs">
              <div>
                <dt className="text-[11px] text-ink-muted">Content type</dt>
                <dd className="font-mono text-ink">application/json</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-muted">Events</dt>
                <dd className="font-medium text-ink">Issues, Pull requests</dd>
              </div>
            </dl>
          </div>
          <p className="text-[11px] text-ink-muted">
            Paste your one-time <code className="font-mono">whsec_…</code>{" "}
            secret in GitHub&apos;s Webhook Secret field to verify{" "}
            <code className="font-mono">X-Hub-Signature-256</code>.
          </p>
        </div>

        {/* Inbound Email */}
        <div className="flex flex-col justify-between space-y-3 rounded-lg border border-line bg-subtle/50 p-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail
                  className="h-4 w-4 text-ink-secondary"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-ink">
                  Inbound Email Capture
                </h3>
              </div>
              <button
                type="button"
                onClick={() =>
                  void copyText(
                    "email-curl",
                    emailCurlExample,
                    "Inbound email curl",
                  )
                }
                data-testid="copy-email-curl-btn"
                className="inline-flex min-h-[28px] cursor-pointer items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
              >
                {copiedToken === "email-curl" ? (
                  <>
                    <Check
                      className="h-3 w-3 text-emerald-600"
                      aria-hidden="true"
                    />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    Copy curl
                  </>
                )}
              </button>
            </div>
            <p className="text-xs leading-5 text-ink-secondary">
              Forward Resend, Postmark, or Cloudflare Email Worker payloads to
              turn emails into tasks. Tag subjects with{" "}
              <code className="font-mono">[HIGH]</code> or{" "}
              <code className="font-mono">!urgent</code>.
            </p>
            <pre className="overflow-x-auto rounded-md border border-slate-800 bg-[#0D1117] p-2.5 font-mono text-[11px] leading-4 text-slate-100">
              <code>{emailCurlExample}</code>
            </pre>
          </div>
          <p className="text-[11px] text-ink-muted">
            Endpoint:{" "}
            <code className="font-mono text-ink-secondary">
              POST /api/ingest/email
            </code>{" "}
            (idempotent by <code className="font-mono">messageId</code>).
          </p>
        </div>
      </div>
    </section>
  );
}
