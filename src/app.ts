import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { ok } from "./common/response.js";
import { notFound } from "./common/middleware/notFound.js";
import { errorHandler } from "./common/middleware/errorHandler.js";

export const app = express();

app.use(helmet());
app.use(cors());
app.use(morgan("dev"));
app.use(express.json());

const api = express.Router();

api.get("/health", (_req, res) => {
  res.json(ok({ status: "up" }));
});

// Feature module routers will be mounted here, e.g. api.use("/auth", authRouter);

app.use("/api/v1", api);

app.use(notFound);
app.use(errorHandler);
