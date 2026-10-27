import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { ok } from "./common/response.js";
import { notFound } from "./common/middleware/notFound.js";
import { errorHandler } from "./common/middleware/errorHandler.js";
import { authenticate } from "./common/middleware/authenticate.js";
import { requirePermission } from "./common/middleware/rbac.js";
import { authRouter } from "./modules/auth/auth.router.js";
import { usersRouter } from "./modules/users/users.router.js";

export const app = express();

app.use(helmet());
app.use(cors());
app.use(morgan("dev"));
app.use(express.json());

const api = express.Router();

api.get("/health", (_req, res) => {
  res.json(ok({ status: "up" }));
});

// Auth & Users routes
api.use("/auth", authRouter);
api.use("/users", usersRouter);

// Test/Demonstration RBAC route requiring specific permission slug
api.get("/admin/ping", authenticate, requirePermission("admin.users.manage"), (req, res) => {
  res.json(ok({ ping: "pong", user: req.user }));
});

app.use("/api/v1", api);

app.use(notFound);
app.use(errorHandler);
