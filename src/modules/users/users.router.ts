import { Router } from "express";
import { authenticate } from "../../common/middleware/authenticate.js";
import { getMe, updateMe } from "./users.controller.js";

export const usersRouter = Router();

usersRouter.use(authenticate);

usersRouter.get("/me", getMe);
usersRouter.patch("/me", updateMe);
