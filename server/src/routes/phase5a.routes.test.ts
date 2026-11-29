import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../../src/db/index.js";
import { tasks, users } from "../../../src/db/schema.js";
import app from "../app.js";
import {
  injectTaskMarkerIntoLine,
  parseSyncedCheckboxesFromNote,
  syncTaskStatusToNoteContent,
} from "../services/notes/noteTaskSync.js";
import {
  parseSubjectPriorityAndTitle,
  stripHtmlToPlainText,
  verifyGithubHmacSignature,
} from "./ingest.routes.js";

describe("Phase 5A — Bidirectional Note <-> Task Sync, Scoped API Keys & Webhook Ingestion", () => {
  let server: Server;
  let baseUrl: string;
  const createdUserIds: string[] = [];

  async function registerUser(
    emailPrefix: string,
    name: string,
  ): Promise<{ token: string; userId: string }> {
    const email = `${emailPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const res = await fetch(`${baseUrl}/api/users/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        password: "Password123!",
        timezone: "UTC",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      token: string;
      user: { id: string };
    };
    createdUserIds.push(body.user.id);
    return { token: body.token, userId: body.user.id };
  }

  function signGithubPayload(rawBody: string, secret: string): string {
    const digest = crypto
      .createHmac("sha256", secret)
      .update(Buffer.from(rawBody, "utf8"))
      .digest("hex");
    return `sha256=${digest}`;
  }

  beforeAll(async () => {
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("handles pure Markdown sync, email parsing, HTML stripping, and GitHub HMAC helpers deterministically", () => {
    const initial = "# Notes\n- [ ] Draft spec\n  TODO: Review PR #42";
    const marked1 = injectTaskMarkerIntoLine(initial, 1, "task-111");
    const marked2 = injectTaskMarkerIntoLine(marked1, 2, "task-222");
    expect(marked2).toContain("- [ ] Draft spec <!-- ff:task:task-111 -->");
    expect(marked2).toContain("  - [ ] Review PR #42 <!-- ff:task:task-222 -->");

    // Idempotent: re-injecting on an already-marked line is a no-op
    expect(injectTaskMarkerIntoLine(marked2, 1, "task-999")).toBe(marked2);

    // Flip checkbox on -> off -> unchanged
    const checked = syncTaskStatusToNoteContent(marked2, "task-111", true);
    expect(checked.changed).toBe(true);
    expect(checked.updatedContent).toContain(
      "- [x] Draft spec <!-- ff:task:task-111 -->",
    );
    const unchanged = syncTaskStatusToNoteContent(
      checked.updatedContent,
      "task-111",
      true,
    );
    expect(unchanged.changed).toBe(false);

    const parsed = parseSyncedCheckboxesFromNote(checked.updatedContent);
    expect(parsed).toEqual([
      { taskId: "task-111", isCompleted: true, title: "Draft spec" },
      { taskId: "task-222", isCompleted: false, title: "Review PR #42" },
    ]);

    // Email subject priority parser
    expect(
      parseSubjectPriorityAndTitle("[high] Ship Phase 5A !urgent"),
    ).toEqual({
      title: "Ship Phase 5A",
      priority: "HIGH",
    });
    expect(parseSubjectPriorityAndTitle("[p3] Clean up old branches")).toEqual({
      title: "Clean up old branches",
      priority: "LOW",
    });

    // HTML stripper removes scripts/styles and tags
    const plain = stripHtmlToPlainText(
      "<style>body{color:red}</style><script>alert(1)</script><p>Hello <b>FocusFlow</b> &amp; team</p>",
    );
    expect(plain).toBe("Hello FocusFlow & team");
    expect(plain).not.toContain("alert");

    // GitHub HMAC verifier
    const buf = Buffer.from('{"zen":"Keep it logically awesome."}', "utf8");
    const secret = "whsec_test_secret_123";
    const validSig = signGithubPayload(buf.toString("utf8"), secret);
    expect(verifyGithubHmacSignature(buf, secret, validSig)).toBe(true);
    expect(verifyGithubHmacSignature(buf, "wrong_secret", validSig)).toBe(
      false,
    );
    expect(verifyGithubHmacSignature(buf, secret, "invalid-header")).toBe(
      false,
    );
  });

  it("syncs Note -> Task and Task -> Note bidirectionally without loops and enforces user ownership", async () => {
    const userA = await registerUser("p5a-sync-a", "Sync Alice");
    const userB = await registerUser("p5a-sync-b", "Sync Bob");

    // 1. User A creates a note with checkbox + TODO prefix
    const createNoteRes = await fetch(`${baseUrl}/api/notes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({
        title: "Sprint Checklist",
        content:
          "# Plan\n- [ ] Finalize bidirectional sync\nTODO: Publish API key guide",
      }),
    });
    expect(createNoteRes.status).toBe(201);
    const createdNoteBody = (await createNoteRes.json()) as {
      data: { id: string; content: string };
    };
    const noteId = createdNoteBody.data.id;

    // 2. Extract tasks from note -> injects <!-- ff:task:<id> --> markers and sets sourceNoteId
    const extractRes = await fetch(
      `${baseUrl}/api/notes/${noteId}/extract-tasks`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userA.token}`,
        },
        body: JSON.stringify({}),
      },
    );
    expect(extractRes.status).toBe(201);
    const extractBody = (await extractRes.json()) as {
      data: {
        extractedCount: number;
        createdTasks: Array<{ id: string; title: string; sourceNoteId: string | null }>;
        updatedContent: string;
      };
    };
    expect(extractBody.data.extractedCount).toBe(2);
    const task1 = extractBody.data.createdTasks[0]!;
    const task2 = extractBody.data.createdTasks[1]!;
    expect(task1.sourceNoteId).toBe(noteId);
    expect(task2.sourceNoteId).toBe(noteId);
    expect(extractBody.data.updatedContent).toContain(
      `- [ ] Finalize bidirectional sync <!-- ff:task:${task1.id} -->`,
    );
    expect(extractBody.data.updatedContent).toContain(
      `- [ ] Publish API key guide <!-- ff:task:${task2.id} -->`,
    );

    // 3. Re-running extract on the same note does NOT duplicate already-linked tasks
    const secondExtractRes = await fetch(
      `${baseUrl}/api/notes/${noteId}/extract-tasks`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userA.token}`,
        },
        body: JSON.stringify({}),
      },
    );
    expect(secondExtractRes.status).toBe(201);
    const secondExtractBody = (await secondExtractRes.json()) as {
      data: { extractedCount: number };
    };
    expect(secondExtractBody.data.extractedCount).toBe(0);

    // 4. Task -> Note: toggle task1 complete -> note line flips to `- [x]`
    const toggleRes = await fetch(`${baseUrl}/api/tasks/${task1.id}/toggle`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    expect(toggleRes.status).toBe(200);

    const noteAfterToggleRes = await fetch(`${baseUrl}/api/notes/${noteId}`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    expect(noteAfterToggleRes.status).toBe(200);
    const noteAfterToggle = (await noteAfterToggleRes.json()) as {
      data: { content: string };
    };
    expect(noteAfterToggle.data.content).toContain(
      `- [x] Finalize bidirectional sync <!-- ff:task:${task1.id} -->`,
    );
    expect(noteAfterToggle.data.content).toContain(
      `- [ ] Publish API key guide <!-- ff:task:${task2.id} -->`,
    );

    // 5. Ownership check: create a task for User B and try embedding its ID in User A's note
    const bobTaskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userB.token}`,
      },
      body: JSON.stringify({ title: "Bob private task" }),
    });
    expect(bobTaskRes.status).toBe(201);
    const bobTask = (
      (await bobTaskRes.json()) as { data: { id: string; status: string } }
    ).data;

    // 6. Note -> Task via PUT /api/notes/:id: uncheck task1, check task2, attempt to check Bob's task
    const editedContent = [
      "# Plan",
      `- [ ] Finalize bidirectional sync <!-- ff:task:${task1.id} -->`,
      `- [x] Publish API key guide <!-- ff:task:${task2.id} -->`,
      `- [x] Sneaky cross-user edit <!-- ff:task:${bobTask.id} -->`,
    ].join("\n");

    const putNoteRes = await fetch(`${baseUrl}/api/notes/${noteId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ content: editedContent }),
    });
    expect(putNoteRes.status).toBe(200);

    // Verify task1 reopened to TODO, task2 completed to COMPLETED, Bob's task untouched
    const [t1Res, t2Res, bobCheckRes] = await Promise.all([
      fetch(`${baseUrl}/api/tasks/${task1.id}`, {
        headers: { Authorization: `Bearer ${userA.token}` },
      }),
      fetch(`${baseUrl}/api/tasks/${task2.id}`, {
        headers: { Authorization: `Bearer ${userA.token}` },
      }),
      fetch(`${baseUrl}/api/tasks/${bobTask.id}`, {
        headers: { Authorization: `Bearer ${userB.token}` },
      }),
    ]);
    const t1Data = ((await t1Res.json()) as { data: { status: string } }).data;
    const t2Data = ((await t2Res.json()) as { data: { status: string } }).data;
    const bobData = (
      (await bobCheckRes.json()) as { data: { status: string } }
    ).data;

    expect(t1Data.status).toBe("TODO");
    expect(t2Data.status).toBe("COMPLETED");
    expect(bobData.status).toBe("TODO");
  });

  it("manages API key lifecycle, hides secrets on list, enforces scopes, and blocks revoked keys", async () => {
    const { token } = await registerUser("p5a-keys", "Key Owner");

    // 1. Create default full-scope API key
    const createRes = await fetch(`${baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: "Automation Key" }),
    });
    expect(createRes.status).toBe(201);
    const created = (
      (await createRes.json()) as {
        data: {
          id: string;
          name: string;
          keyPrefix: string;
          rawKey: string;
          webhookSecret: string | null;
          hasWebhookSecret: boolean;
          scopes: string[];
        };
      }
    ).data;

    expect(created.rawKey.startsWith("ff_live_")).toBe(true);
    expect(created.keyPrefix).toBe(created.rawKey.slice(0, 12));
    expect(created.webhookSecret?.startsWith("whsec_")).toBe(true);
    expect(created.hasWebhookSecret).toBe(true);

    // 2. List keys must NOT expose keyHash, rawKey, or webhookSecret
    const listRes = await fetch(`${baseUrl}/api/api-keys`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data: Array<Record<string, unknown>>;
    };
    expect(listBody.data.length).toBe(1);
    expect(listBody.data[0]?.hasWebhookSecret).toBe(true);
    expect(listBody.data[0]?.rawKey).toBeUndefined();
    expect(listBody.data[0]?.keyHash).toBeUndefined();
    expect(listBody.data[0]?.webhookSecret).toBeUndefined();

    // 3. Read-only key cannot call /api/ingest/email (403)
    const readOnlyRes = await fetch(`${baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: "MCP Read Only",
        scopes: ["mcp:read"],
        generateWebhookSecret: false,
      }),
    });
    expect(readOnlyRes.status).toBe(201);
    const readOnlyKey = (
      (await readOnlyRes.json()) as { data: { rawKey: string } }
    ).data.rawKey;

    const forbiddenEmailRes = await fetch(`${baseUrl}/api/ingest/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": readOnlyKey,
      },
      body: JSON.stringify({
        from: "boss@example.com",
        subject: "Should be blocked by scope",
      }),
    });
    expect(forbiddenEmailRes.status).toBe(403);

    // 4. Revoke primary key and confirm 401 afterward
    const revokeRes = await fetch(`${baseUrl}/api/api-keys/${created.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(revokeRes.status).toBe(200);

    const afterRevokeRes = await fetch(`${baseUrl}/api/ingest/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${created.rawKey}`,
      },
      body: JSON.stringify({
        from: "boss@example.com",
        subject: "Should fail after revoke",
      }),
    });
    expect(afterRevokeRes.status).toBe(401);
  });

  it("ingests GitHub PR & issue webhooks with HMAC-SHA256 verification, idempotency, and auto-completion", async () => {
    const { token, userId } = await registerUser("p5a-gh", "GitHub Dev");

    const keyRes = await fetch(`${baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: "GitHub Webhook" }),
    });
    expect(keyRes.status).toBe(201);
    const keyData = (
      (await keyRes.json()) as {
        data: { keyPrefix: string; webhookSecret: string };
      }
    ).data;

    const endpoint = `${baseUrl}/api/ingest/github/${keyData.keyPrefix}`;

    // 1. Ping event with valid HMAC
    const pingRaw = JSON.stringify({ zen: "Responsive is better than fast." });
    const pingRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "ping",
        "X-Hub-Signature-256": signGithubPayload(pingRaw, keyData.webhookSecret),
      },
      body: pingRaw,
    });
    expect(pingRes.status).toBe(200);
    const pingBody = (await pingRes.json()) as { ok: boolean };
    expect(pingBody.ok).toBe(true);

    // 2. Invalid signature rejected with 401
    const prOpenPayload = {
      action: "review_requested",
      repository: { full_name: "acme/focusflow" },
      pull_request: {
        number: 42,
        title: "Add bidirectional note sync",
        html_url: "https://github.com/acme/focusflow/pull/42",
        body: "Please review the sync hooks.",
      },
    };
    const prOpenRaw = JSON.stringify(prOpenPayload);

    const badSigRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "pull_request",
        "X-Hub-Signature-256": signGithubPayload(prOpenRaw, "wrong_secret"),
      },
      body: prOpenRaw,
    });
    expect(badSigRes.status).toBe(401);

    // 3. Valid PR review_requested creates linked task
    const validPrRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "pull_request",
        "X-Hub-Signature-256": signGithubPayload(
          prOpenRaw,
          keyData.webhookSecret,
        ),
      },
      body: prOpenRaw,
    });
    expect(validPrRes.status).toBe(201);
    const prCreatedBody = (await validPrRes.json()) as {
      data: {
        deduplicated: boolean;
        task: {
          id: string;
          title: string;
          status: string;
          externalSource: string;
          externalId: string;
          externalUrl: string;
        };
      };
    };
    expect(prCreatedBody.data.deduplicated).toBe(false);
    expect(prCreatedBody.data.task.title).toBe(
      "Review PR #42: Add bidirectional note sync",
    );
    expect(prCreatedBody.data.task.externalSource).toBe("github");
    expect(prCreatedBody.data.task.externalId).toBe(
      "github:acme/focusflow#42",
    );
    expect(prCreatedBody.data.task.externalUrl).toBe(
      "https://github.com/acme/focusflow/pull/42",
    );

    // 4. Duplicate PR delivery is strictly idempotent
    const dupPrRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "pull_request",
        "X-Hub-Signature-256": signGithubPayload(
          prOpenRaw,
          keyData.webhookSecret,
        ),
      },
      body: prOpenRaw,
    });
    expect(dupPrRes.status).toBe(200);
    const dupPrBody = (await dupPrRes.json()) as {
      data: { deduplicated: boolean; task: { id: string } };
    };
    expect(dupPrBody.data.deduplicated).toBe(true);
    expect(dupPrBody.data.task.id).toBe(prCreatedBody.data.task.id);

    // 5. PR closed (merged: true) auto-completes that exact task
    const prClosedRaw = JSON.stringify({
      action: "closed",
      repository: { full_name: "acme/focusflow" },
      pull_request: {
        number: 42,
        title: "Add bidirectional note sync",
        html_url: "https://github.com/acme/focusflow/pull/42",
        merged: true,
      },
    });
    const closedRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "pull_request",
        "X-Hub-Signature-256": signGithubPayload(
          prClosedRaw,
          keyData.webhookSecret,
        ),
      },
      body: prClosedRaw,
    });
    expect(closedRes.status).toBe(200);
    const closedBody = (await closedRes.json()) as {
      data: {
        completed: boolean;
        merged: boolean;
        task: { id: string; status: string };
      };
    };
    expect(closedBody.data.completed).toBe(true);
    expect(closedBody.data.merged).toBe(true);
    expect(closedBody.data.task.id).toBe(prCreatedBody.data.task.id);
    expect(closedBody.data.task.status).toBe("COMPLETED");

    // Verify only 1 task row exists in DB for github:acme/focusflow#42
    const dbRows = await db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.userId, userId),
          eq(tasks.externalId, "github:acme/focusflow#42"),
        ),
      );
    expect(dbRows.length).toBe(1);
    expect(dbRows[0]?.status).toBe("COMPLETED");

    // 6. Issue webhook rejects javascript: URL
    const issueRaw = JSON.stringify({
      action: "opened",
      repository: { full_name: "acme/focusflow" },
      issue: {
        number: 99,
        title: "Harden URL parser",
        html_url: "javascript:alert(1)",
      },
    });
    const issueRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": "issues",
        "X-Hub-Signature-256": signGithubPayload(
          issueRaw,
          keyData.webhookSecret,
        ),
      },
      body: issueRaw,
    });
    expect(issueRes.status).toBe(201);
    const issueBody = (await issueRes.json()) as {
      data: { task: { externalUrl: string | null } };
    };
    expect(issueBody.data.task.externalUrl).toBeNull();
  });

  it("ingests inbound emails with priority tokens, strips HTML safely, and deduplicates by messageId", async () => {
    const { token, userId } = await registerUser("p5a-email", "Email User");

    const keyRes = await fetch(`${baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: "Email Bridge" }),
    });
    expect(keyRes.status).toBe(201);
    const rawKey = (
      (await keyRes.json()) as { data: { rawKey: string } }
    ).data.rawKey;

    const payload = {
      from: "alerts@stripe.com",
      subject: "[high] Verify webhook retry queue !urgent",
      htmlBody:
        "<script>evil()</script><div><p>Please check <strong>retry queue</strong> ASAP.</p></div>",
      messageId: "<msg-phase5a-001@stripe.com>",
    };

    const res1 = await fetch(`${baseUrl}/api/ingest/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": rawKey,
      },
      body: JSON.stringify(payload),
    });
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as {
      data: {
        deduplicated: boolean;
        task: {
          id: string;
          title: string;
          priority: string;
          description: string | null;
          externalSource: string | null;
          externalId: string | null;
        };
      };
    };
    expect(body1.data.deduplicated).toBe(false);
    expect(body1.data.task.title).toBe("Verify webhook retry queue");
    expect(body1.data.task.priority).toBe("HIGH");
    expect(body1.data.task.externalSource).toBe("email");
    expect(body1.data.task.externalId).toBe("<msg-phase5a-001@stripe.com>");
    expect(body1.data.task.description).toContain("From: alerts@stripe.com");
    expect(body1.data.task.description).toContain(
      "Please check retry queue ASAP.",
    );
    expect(body1.data.task.description).not.toContain("<script>");
    expect(body1.data.task.description).not.toContain("evil()");

    // Duplicate delivery with same messageId returns 200 deduplicated
    const res2 = await fetch(`${baseUrl}/api/ingest/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify(payload),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as {
      data: { deduplicated: boolean; task: { id: string } };
    };
    expect(body2.data.deduplicated).toBe(true);
    expect(body2.data.task.id).toBe(body1.data.task.id);

    const dbRows = await db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.userId, userId),
          eq(tasks.externalId, "<msg-phase5a-001@stripe.com>"),
        ),
      );
    expect(dbRows.length).toBe(1);
  });
});
