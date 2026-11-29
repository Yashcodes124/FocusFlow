import express, {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import {
  addTaskAttachmentController,
  confirmTaskAttachmentController,
  createTaskController,
  createTasksBulkController,
  deleteTaskAttachmentController,
  deleteTaskController,
  downloadTaskAttachmentController,
  downloadTaskInviteIcsController,
  getTaskByIdController,
  listTasksController,
  presignTaskAttachmentController,
  toggleTaskCompleteController,
  updateTaskController,
} from "../controllers/task.controller.js";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import {
  createLocalObjectReadStream,
  getObjectStorageAdapter,
  verifyLocalStorageToken,
  writeLocalObjectBuffer,
} from "../services/storage/objectStorage.js";
import {
  MAX_OBJECT_ATTACHMENT_BYTES,
  sanitizeAttachmentFileName,
} from "../validators/attachment.validator.js";

const router: ExpressRouter = Router();

router.use(authMiddleware);

router.get("/", listTasksController);
router.post("/", createTaskController);
router.post("/bulk", createTasksBulkController);
router.get("/:id/invite.ics", downloadTaskInviteIcsController);
router.get("/:id", getTaskByIdController);
router.patch("/:id", updateTaskController);
router.patch("/:id/toggle", toggleTaskCompleteController);
router.delete("/:id", deleteTaskController);
router.post("/:id/attachments", addTaskAttachmentController);
router.post("/:id/attachments/presign", presignTaskAttachmentController);
router.post(
  "/:id/attachments/:attachmentId/confirm",
  confirmTaskAttachmentController,
);
router.get(
  "/:id/attachments/:attachmentId/download",
  downloadTaskAttachmentController,
);
router.delete("/:id/attachments/:attachmentId", deleteTaskAttachmentController);

// Signed Local Disk Storage Routes (mounted at /api/attachments)
export const localAttachmentRoutes: ExpressRouter = Router();

localAttachmentRoutes.put(
  "/local-upload/:token",
  express.raw({
    type: () => true,
    limit: MAX_OBJECT_ATTACHMENT_BYTES + 1024,
  }),
  async (
    req: Request<{ token: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const payload = verifyLocalStorageToken(req.params.token, "upload");
      if (!payload) {
        throw Errors.unauthorized("Invalid or expired upload token");
      }

      const bodyBuffer = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(req.body ?? "");

      if (bodyBuffer.length === 0) {
        throw Errors.badRequest("Upload body cannot be empty");
      }
      if (bodyBuffer.length > MAX_OBJECT_ATTACHMENT_BYTES) {
        throw Errors.badRequest("Uploaded file exceeds the 15 MB size limit");
      }
      if (
        payload.sizeBytes !== undefined &&
        bodyBuffer.length > payload.sizeBytes + 1024
      ) {
        throw Errors.badRequest(
          "Uploaded file size exceeds the presigned size limit",
        );
      }

      const written = await writeLocalObjectBuffer(
        payload.objectKey,
        bodyBuffer,
      );

      return res.status(200).json({
        success: true,
        data: {
          sizeBytes: written.sizeBytes,
          sha256: written.sha256,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

localAttachmentRoutes.get(
  "/local-download/:token",
  async (
    req: Request<{ token: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const payload = verifyLocalStorageToken(req.params.token, "download");
      if (!payload) {
        throw Errors.unauthorized("Invalid or expired download token");
      }

      const adapter = getObjectStorageAdapter();
      const exists = await adapter.objectExists(payload.objectKey);
      if (!exists.exists) {
        throw Errors.notFound("Attachment object not found");
      }

      const safeFileName = sanitizeAttachmentFileName(
        payload.fileName || "attachment",
      );
      const encodedFileName = encodeURIComponent(safeFileName);
      res.setHeader(
        "Content-Type",
        payload.mimeType || "application/octet-stream",
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeFileName.replace(/"/g, "")}"; filename*=UTF-8''${encodedFileName}`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      if (exists.sizeBytes !== undefined) {
        res.setHeader("Content-Length", String(exists.sizeBytes));
      }

      const { stream } = createLocalObjectReadStream(payload.objectKey);
      stream.on("error", (err) => {
        if (!res.headersSent) {
          next(err);
        } else {
          res.destroy(err);
        }
      });
      stream.pipe(res);
      return;
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
