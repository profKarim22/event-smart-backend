import type { Server } from "node:http";

/**
 * Close an HTTP server cleanly, terminating any idle keep-alive connections.
 */
export async function closeHttpServer(server: Server | undefined | null): Promise<void> {
  if (!server) return;
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * Flush stdout and stderr pipe buffers before setting process.exitCode
 * so piped runs (`2>&1 | tee`) never truncate trailing output.
 */
export async function flushAndSetExitCode(code: number): Promise<void> {
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
  process.exitCode = code;
}
