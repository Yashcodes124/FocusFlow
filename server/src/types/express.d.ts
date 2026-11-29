// Declaration augmentation for Express Request

import type {} from "express";

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      user?: {
        userId: string;
        email: string;
        authProvider: "jwt" | "firebase" | "api_key";
        apiKeyId?: string;
        scopes?: string[];
      };
    }
  }
}
