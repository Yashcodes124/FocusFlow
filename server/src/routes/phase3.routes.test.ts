import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../../src/db/index.js";
import { taskAttachments, users } from "../../../src/db/schema.js";
import app from "../app.js";
import { resolveLocalObjectPath } from "../services/storage/objectStorage.js";
import { MAX_OBJECT_ATTACHMENT_BYTES } from "../validators/attachment.validator.js";

describe("Phase 3B Routes — Automations API & Object Storage Attachments", () => {
  let server: Server;
  let baseUrl: string;
  let tempStorageDir: string;
  let previousStorageDir: string | undefined;
  let previousStorageProvider: string | undefined;
  const createdUserIds: string[] = [];

  let tokenA: string;
  let tokenB: string;
  let taskIdA: string;

  async function registerUser(email: string, name: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/users/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        password: "Password123!",
      }),
    });
    const body = (await res.json()) as {
      token: string;
      user: { id: string };
    };
    expect(res.status).toBe(201);
    createdUserIds.push(body.user.id);
    return body.token;
  }

  beforeAll(async () => {
    previousStorageDir = process.env.STORAGE_LOCAL_DIR;
    previousStorageProvider = process.env.STORAGE_PROVIDER;
    tempStorageDir = await fsp.mkdtemp(
      path.join(os.tmpdir(), "focusflow-phase3b-uploads-"),
    );
    process.env.STORAGE_PROVIDER = "local";
    process.env.STORAGE_LOCAL_DIR = tempStorageDir;

    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    tokenA = await registerUser(`phase3b-a-${suffix}@example.com`, "Phase3B User A");
    tokenB = await registerUser(`phase3b-b-${suffix}@example.com`, "Phase3B User B");

    const taskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        title: "Phase 3B Attachment & Automation Test Task",
      }),
    });
    expect(taskRes.status).toBe(201);
    const taskBody = (await taskRes.json()) as { data: { id: string } };
    taskIdA = taskBody.data.id;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    if (previousStorageDir === undefined) {
      delete process.env.STORAGE_LOCAL_DIR;
    } else {
      process.env.STORAGE_LOCAL_DIR = previousStorageDir;
    }
    if (previousStorageProvider === undefined) {
      delete process.env.STORAGE_PROVIDER;
    } else {
      process.env.STORAGE_PROVIDER = previousStorageProvider;
    }
    if (tempStorageDir) {
      await fsp.rm(tempStorageDir, { recursive: true, force: true });
    }
  });

  describe("Automations REST API (/api/automations)", () => {
    it("returns built-in recipes catalog", async () => {
      const res = await fetch(`${baseUrl}/api/automations/recipes`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        success: boolean;
        data: Array<{ recipeKey: string }>;
      };
      expect(body.success).toBe(true);
      const keys = body.data.map((r) => r.recipeKey);
      expect(keys).toEqual([
        "focus_to_habit",
        "deep_work_webhook",
        "procrastination_breaker",
        "fatigue_circuit_breaker",
      ]);
    });

    it("supports full CRUD, ownership isolation, synthetic test, and runs audit log", async () => {
      // Create rule
      const createRes = await fetch(`${baseUrl}/api/automations/rules`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          name: "My Fatigue Guard",
          recipeKey: "fatigue_circuit_breaker",
          enabled: true,
          triggerType: "focus.abandoned",
          conditionsJson: { consecutiveAbandons: 2, maxCompletionRatio: 0.5 },
          actionType: "ui.fatigue_nudge",
          actionConfigJson: { breakMinutes: 15 },
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        data: { id: string; name: string; enabled: boolean };
      };
      const ruleId = created.data.id;
      expect(created.data.name).toBe("My Fatigue Guard");
      expect(created.data.enabled).toBe(true);

      // List rules
      const listRes = await fetch(`${baseUrl}/api/automations/rules`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as {
        data: Array<{ id: string }>;
      };
      expect(listed.data.some((r) => r.id === ruleId)).toBe(true);

      // User B cannot toggle or delete User A's rule
      const crossPatch = await fetch(
        `${baseUrl}/api/automations/rules/${ruleId}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenB}`,
          },
          body: JSON.stringify({ enabled: false }),
        },
      );
      expect(crossPatch.status).toBe(404);

      // Toggle rule off
      const patchRes = await fetch(
        `${baseUrl}/api/automations/rules/${ruleId}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            name: "Updated Fatigue Guard",
            enabled: false,
          }),
        },
      );
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        data: { name: string; enabled: boolean };
      };
      expect(patched.data.name).toBe("Updated Fatigue Guard");
      expect(patched.data.enabled).toBe(false);

      // Run synthetic test
      const testRes = await fetch(
        `${baseUrl}/api/automations/rules/${ruleId}/test`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(testRes.status).toBe(200);
      const testBody = (await testRes.json()) as {
        data: { ok: boolean; summary: string };
      };
      expect(testBody.data.ok).toBe(true);
      expect(testBody.data.summary).toContain("Updated Fatigue Guard");

      // Check runs audit log joined with ruleName
      const runsRes = await fetch(`${baseUrl}/api/automations/runs`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(runsRes.status).toBe(200);
      const runsBody = (await runsRes.json()) as {
        data: Array<{ ruleId: string; ruleName: string; status: string }>;
      };
      const matchedRun = runsBody.data.find((r) => r.ruleId === ruleId);
      expect(matchedRun).toBeDefined();
      expect(matchedRun?.ruleName).toBe("Updated Fatigue Guard");
      expect(matchedRun?.status).toBe("SUCCESS");

      // Delete rule
      const delRes = await fetch(
        `${baseUrl}/api/automations/rules/${ruleId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(delRes.status).toBe(200);

      const listAfterDel = await fetch(`${baseUrl}/api/automations/rules`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const listedAfter = (await listAfterDel.json()) as {
        data: Array<{ id: string }>;
      };
      expect(listedAfter.data.some((r) => r.id === ruleId)).toBe(false);
    });

    it("rejects SSRF / private / non-HTTPS webhook URLs with 400", async () => {
      const blockedUrls = [
        "http://169.254.169.254/latest/meta-data/",
        "https://192.168.1.10/webhook",
        "https://10.0.0.5/webhook",
        "https://127.0.0.1/webhook",
        "http://hooks.example.com/insecure",
      ];

      for (const badUrl of blockedUrls) {
        const res = await fetch(`${baseUrl}/api/automations/rules`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            name: "Blocked Webhook",
            recipeKey: "deep_work_webhook",
            triggerType: "focus.started",
            conditionsJson: {},
            actionType: "webhook.dispatch",
            actionConfigJson: {
              url: badUrl,
              format: "generic",
            },
          }),
        });
        expect(res.status, `Expected 400 for URL: ${badUrl}`).toBe(400);
      }
    });

    it("dispatches a signed synthetic test ping for webhook.dispatch rules", async () => {
      let receivedSignature: string | undefined;
      let receivedEventHeader: string | undefined;

      const receiver = http.createServer((req, res) => {
        receivedSignature = req.headers["x-focusflow-signature"] as
          | string
          | undefined;
        receivedEventHeader = req.headers["x-focusflow-event"] as
          | string
          | undefined;
        req.resume();
        res.statusCode = 200;
        res.end(JSON.stringify({ received: true }));
      });

      await new Promise<void>((resolve) => {
        receiver.listen(0, "127.0.0.1", () => resolve());
      });
      const receiverPort = (receiver.address() as AddressInfo).port;

      try {
        const createRes = await fetch(`${baseUrl}/api/automations/rules`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            name: "Local Webhook Ping Test",
            recipeKey: "deep_work_webhook",
            triggerType: "focus.started",
            conditionsJson: {},
            actionType: "webhook.dispatch",
            actionConfigJson: {
              url: `http://localhost:${receiverPort}/hook`,
              format: "generic",
              secret: "super-secret-signing-key",
            },
          }),
        });
        expect(createRes.status).toBe(201);
        const created = (await createRes.json()) as { data: { id: string } };

        const testRes = await fetch(
          `${baseUrl}/api/automations/rules/${created.data.id}/test`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenA}` },
          },
        );
        expect(testRes.status).toBe(200);
        const testBody = (await testRes.json()) as {
          data: { ok: boolean; statusCode: number; latencyMs: number };
        };
        expect(testBody.data.ok).toBe(true);
        expect(testBody.data.statusCode).toBe(200);
        expect(typeof testBody.data.latencyMs).toBe("number");
        expect(receivedEventHeader).toBe("focus.started");
        expect(receivedSignature).toMatch(/^sha256=[a-f0-9]{64}$/);
      } finally {
        await new Promise<void>((resolve) => receiver.close(() => resolve()));
      }
    });
  });

  describe("Object Storage Attachments (Local Disk presigned flow + guards)", () => {
    it("completes presign -> PUT binary -> confirm -> download URL & bytes -> delete removes file from disk", async () => {
      const payload = Buffer.from(
        "%PDF-1.4\nFocusFlow Phase 3B binary payload test\n%%EOF\n",
        "utf8",
      );
      const expectedSha256 = crypto
        .createHash("sha256")
        .update(payload)
        .digest("hex");

      // 1. Presign upload
      const presignRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/presign`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            fileName: "architecture-spec.pdf",
            mimeType: "application/pdf",
            sizeBytes: payload.length,
          }),
        },
      );
      expect(presignRes.status).toBe(201);
      const presignBody = (await presignRes.json()) as {
        attachmentId: string;
        uploadUrl: string;
        method: string;
        headers: Record<string, string>;
        expiresAt: string;
      };
      expect(presignBody.attachmentId).toBeTruthy();
      expect(presignBody.method).toBe("PUT");
      expect(presignBody.uploadUrl).toMatch(/^\/api\/attachments\/local-upload\//);

      // Pending attachment is not yet listed on task
      const taskBeforeConfirm = await fetch(`${baseUrl}/api/tasks/${taskIdA}`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const taskBeforeBody = (await taskBeforeConfirm.json()) as {
        data: { attachments: Array<{ id: string }> };
      };
      expect(
        taskBeforeBody.data.attachments.some(
          (a) => a.id === presignBody.attachmentId,
        ),
      ).toBe(false);

      // 2. PUT binary directly to signed local-upload URL
      const uploadRes = await fetch(`${baseUrl}${presignBody.uploadUrl}`, {
        method: "PUT",
        headers: presignBody.headers,
        body: payload,
      });
      expect(uploadRes.status).toBe(200);
      const uploadBody = (await uploadRes.json()) as {
        data: { sizeBytes: number; sha256: string };
      };
      expect(uploadBody.data.sizeBytes).toBe(payload.length);
      expect(uploadBody.data.sha256).toBe(expectedSha256);

      // 3. Confirm upload
      const confirmRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${presignBody.attachmentId}/confirm`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({ sha256: expectedSha256 }),
        },
      );
      expect(confirmRes.status).toBe(200);
      const confirmBody = (await confirmRes.json()) as {
        data: {
          id: string;
          storageProvider: string;
          uploadStatus: string;
          sha256: string;
          sizeBytes: number;
        };
      };
      expect(confirmBody.data.storageProvider).toBe("local");
      expect(confirmBody.data.uploadStatus).toBe("READY");
      expect(confirmBody.data.sha256).toBe(expectedSha256);
      expect(confirmBody.data.sizeBytes).toBe(payload.length);

      // Verify file exists on disk
      const [dbRow] = await db
        .select({ objectKey: taskAttachments.objectKey })
        .from(taskAttachments)
        .where(eq(taskAttachments.id, presignBody.attachmentId))
        .limit(1);
      expect(dbRow?.objectKey).toBeTruthy();
      const diskPath = resolveLocalObjectPath(dbRow!.objectKey!);
      expect(fs.existsSync(diskPath)).toBe(true);

      // 4. Request download URL (JSON mode)
      const downloadMetaRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${presignBody.attachmentId}/download`,
        {
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(downloadMetaRes.status).toBe(200);
      const downloadMeta = (await downloadMetaRes.json()) as {
        downloadUrl: string;
        expiresAt: string;
      };
      expect(downloadMeta.downloadUrl).toMatch(
        /^\/api\/attachments\/local-download\//,
      );
      expect(new Date(downloadMeta.expiresAt).getTime()).toBeGreaterThan(
        Date.now(),
      );

      // 4b. Request download with ?redirect=1 returns 302
      const redirectRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${presignBody.attachmentId}/download?redirect=1`,
        {
          headers: { Authorization: `Bearer ${tokenA}` },
          redirect: "manual",
        },
      );
      expect(redirectRes.status).toBe(302);
      expect(redirectRes.headers.get("location")).toMatch(
        /^\/api\/attachments\/local-download\//,
      );

      // 5. Fetch bytes from signed download URL and verify exact content
      const fileRes = await fetch(`${baseUrl}${downloadMeta.downloadUrl}`);
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get("content-disposition")).toContain("attachment");
      expect(fileRes.headers.get("content-disposition")).toContain(
        "architecture-spec.pdf",
      );
      const downloadedBytes = Buffer.from(await fileRes.arrayBuffer());
      expect(downloadedBytes.equals(payload)).toBe(true);

      // 6. Tampered signed download token is rejected with 401
      const tamperedRes = await fetch(
        `${baseUrl}${downloadMeta.downloadUrl}tampered`,
      );
      expect(tamperedRes.status).toBe(401);

      // 7. Delete attachment removes DB row AND deletes file from disk
      const deleteRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${presignBody.attachmentId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(deleteRes.status).toBe(200);
      expect(fs.existsSync(diskPath)).toBe(false);
    });

    it("supports raw JSON file uploads via local-upload without express.json interference", async () => {
      const jsonPayload = Buffer.from(
        JSON.stringify({ feature: "focusflow", version: 3 }),
        "utf8",
      );
      const presignRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/presign`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            fileName: "settings.json",
            mimeType: "application/json",
            sizeBytes: jsonPayload.length,
          }),
        },
      );
      expect(presignRes.status).toBe(201);
      const presignBody = (await presignRes.json()) as {
        attachmentId: string;
        uploadUrl: string;
      };

      const putRes = await fetch(`${baseUrl}${presignBody.uploadUrl}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: jsonPayload,
      });
      expect(putRes.status).toBe(200);

      const confirmRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${presignBody.attachmentId}/confirm`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({}),
        },
      );
      expect(confirmRes.status).toBe(200);

      // Cleanup
      const delRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${presignBody.attachmentId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(delRes.status).toBe(200);
    });

    it("maintains backward compatibility with legacy Postgres base64 attachments", async () => {
      const legacyText = "Legacy Postgres attachment bytes";
      const uploadRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            fileName: "legacy-note.txt",
            mimeType: "text/plain",
            dataBase64: Buffer.from(legacyText, "utf8").toString("base64"),
          }),
        },
      );
      expect(uploadRes.status).toBe(201);
      const created = (await uploadRes.json()) as { data: { id: string } };

      const dlRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${created.data.id}/download`,
        {
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(dlRes.status).toBe(200);
      expect(await dlRes.text()).toBe(legacyText);

      // Cleanup
      const delRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/${created.data.id}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenA}` },
        },
      );
      expect(delRes.status).toBe(200);
    });

    it("rejects files over 15 MB and disallowed MIME types / dangerous extensions with 400", async () => {
      // > 15 MB
      const oversizedRes = await fetch(
        `${baseUrl}/api/tasks/${taskIdA}/attachments/presign`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            fileName: "huge-archive.zip",
            mimeType: "application/zip",
            sizeBytes: MAX_OBJECT_ATTACHMENT_BYTES + 1,
          }),
        },
      );
      expect(oversizedRes.status).toBe(400);

      // Disallowed MIME types & blocked extensions
      const disallowedCases = [
        { fileName: "evil.html", mimeType: "text/html" },
        { fileName: "xss.svg", mimeType: "image/svg+xml" },
        { fileName: "installer.exe", mimeType: "application/octet-stream" },
        { fileName: "deploy.sh", mimeType: "text/plain" },
        { fileName: "sneaky.html", mimeType: "text/plain" },
      ];

      for (const badFile of disallowedCases) {
        const res = await fetch(
          `${baseUrl}/api/tasks/${taskIdA}/attachments/presign`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${tokenA}`,
            },
            body: JSON.stringify({
              fileName: badFile.fileName,
              mimeType: badFile.mimeType,
              sizeBytes: 128,
            }),
          },
        );
        expect(
          res.status,
          `Expected 400 for ${badFile.fileName} (${badFile.mimeType})`,
        ).toBe(400);
      }
    });
  });
});
