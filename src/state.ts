import { mkdirSync, renameSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { createConnection, createServer, Socket } from "node:net";

export type Phase = "idle" | "listening" | "working" | "confirming" | "error";

export interface ConfirmationRequest {
  id: string;
  kind: "task" | "action";
  title: string;
  detail: string;
  createdAt: string;
}

export interface Annotation {
  type: "circle" | "arrow" | "text";
  x: number;
  y: number;
  radius?: number;
  x2?: number;
  y2?: number;
  text?: string;
  color?: string;
}

export interface CaptureMonitorInfo {
  name: string;
  x: number;
  y: number;
  scale: number;
}

export interface DiveState {
  version: 1;
  phase: Phase;
  transcript?: string;
  message?: string;
  action?: string;
  error?: string;
  annotations?: Annotation[];
  hideHud?: boolean;
  captureMonitor?: CaptureMonitorInfo;
  confirmation?: ConfirmationRequest;
  updatedAt: string;
}

export type StatePatch = Partial<Omit<DiveState, "version" | "updatedAt">>;

export interface ControlRequest {
  cmd: "listen" | "hold" | "release" | "stop" | "status" | "ask" | "confirm" | "deny" | "quick";
  text?: string;
  id?: string;
  mode?: "dictate" | "rewrite";
  raw?: boolean;
}

export interface ControlResponse {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface ControlServer {
  path: string;
  close: () => Promise<void>;
}

export function makeState(phase: Phase, patch: StatePatch = {}): DiveState {
  return {
    version: 1,
    phase,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
}

export function writeState(path: string, state: DiveState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const payload: DiveState = {
    ...state,
    version: 1,
    updatedAt: state.updatedAt || new Date().toISOString(),
  };
  const tmp = path + "." + String(process.pid) + "." + String(Date.now()) + ".tmp";
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export function readState(path: string): DiveState | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as DiveState;
    if (!parsed || typeof parsed !== "object" || typeof parsed.phase !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function startControlServer(
  socketPath: string,
  handler: (request: ControlRequest) => Promise<ControlResponse> | ControlResponse,
  options: { onError?: (error: Error) => void } = {},
): Promise<ControlServer> {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  try {
    unlinkSync(socketPath);
  } catch {
    // no stale socket
  }

  const server = createServer((socket: Socket) => {
    let buffer = "";
    let handled = false;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (handled) return;
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      handled = true;
      const line = buffer.slice(0, newline).trim();
      void (async () => {
        let response: ControlResponse;
        try {
          const request = JSON.parse(line) as ControlRequest;
          if (
            !request ||
            (request.cmd !== "listen" &&
              request.cmd !== "hold" &&
              request.cmd !== "release" &&
              request.cmd !== "stop" &&
              request.cmd !== "status" &&
              request.cmd !== "ask" &&
              request.cmd !== "confirm" &&
              request.cmd !== "deny" &&
              request.cmd !== "quick")
          ) {
            response = { ok: false, error: "invalid command" };
          } else {
            response = await handler(request);
          }
        } catch (error) {
          response = { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        try {
          socket.write(JSON.stringify(response) + "\n");
          socket.end();
        } catch {
          // client went away
        }
      })().catch((error) => options.onError?.(error instanceof Error ? error : new Error(String(error))));
    });
    socket.on("error", (error) => {
      options.onError?.(error);
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(socketPath, () => {
      server.removeListener("error", onError);
      resolve();
    });
  });

  return {
    path: socketPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          try {
            unlinkSync(socketPath);
          } catch {
            // ignore
          }
          resolve();
        });
      }),
  };
}

export function sendControlCommand(
  socketPath: string,
  command: ControlRequest["cmd"] | ControlRequest,
  timeoutMs = 5000,
): Promise<ControlResponse> {
  const request: ControlRequest = typeof command === "string" ? { cmd: command } : command;
  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;
    const socket = createConnection(socketPath);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error("timed out waiting for Omarchy Dive daemon"));
    }, timeoutMs);
    const finish = (error: Error | null, response?: ControlResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(response as ControlResponse);
    };
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(JSON.stringify(request) + "\n");
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      try {
        finish(null, JSON.parse(buffer.slice(0, newline)) as ControlResponse);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.on("end", () => {
      if (settled) return;
      if (buffer.trim()) {
        try {
          finish(null, JSON.parse(buffer.trim()) as ControlResponse);
          return;
        } catch {
          // fall through
        }
      }
      finish(new Error("connection closed before response"));
    });
    socket.on("error", (error) => finish(error));
  });
}
