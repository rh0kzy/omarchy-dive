import { spawn } from "node:child_process";

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

export interface BinaryExecResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

export interface RunOptions {
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  cwd?: string;
  input?: string;
  signal?: AbortSignal;
}

export type RunCommand = (
  cmd: string,
  args: string[],
  options?: RunOptions,
) => Promise<ExecResult>;

export type RunBinaryCommand = (
  cmd: string,
  args: string[],
  options?: RunOptions,
) => Promise<BinaryExecResult>;

export const runCommand: RunCommand = (cmd, args, options = {}) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let child: ReturnType<typeof spawn> | null = null;

    const onAbort = () => {
      aborted = true;
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
    };

    const finish = (result: ExecResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

    if (options.signal?.aborted) {
      finish({ code: null, stdout: "", stderr: "", timedOut: false, error: "Aborted" });
      return;
    }

    try {
      child = spawn(cmd, args, {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      finish({
        code: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    if (options.signal) options.signal.addEventListener("abort", onAbort, { once: true });

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child?.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, options.timeoutMs);
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ code: null, stdout, stderr, timedOut, error: aborted ? "Aborted" : error.message });
    });
    child.on("close", (code) => {
      finish({ code, stdout, stderr, timedOut, ...(aborted ? { error: "Aborted" } : {}) });
    });

    if (options.input !== undefined) {
      child.stdin?.write(options.input);
    }
    child.stdin?.end();
  });

export const runBinaryCommand: RunBinaryCommand = (cmd, args, options = {}) =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let child: ReturnType<typeof spawn> | null = null;

    const onAbort = () => {
      aborted = true;
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
    };

    const finish = (result: BinaryExecResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

    if (options.signal?.aborted) {
      finish({ code: null, stdout: Buffer.alloc(0), stderr: "", timedOut: false, error: "Aborted" });
      return;
    }

    try {
      child = spawn(cmd, args, {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      finish({
        code: null,
        stdout: Buffer.alloc(0),
        stderr: "",
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    if (options.signal) options.signal.addEventListener("abort", onAbort, { once: true });

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child?.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, options.timeoutMs);
    }

    child.stdout?.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({
        code: null,
        stdout: Buffer.concat(chunks),
        stderr,
        timedOut,
        error: aborted ? "Aborted" : error.message,
      });
    });
    child.on("close", (code) => {
      finish({ code, stdout: Buffer.concat(chunks), stderr, timedOut, ...(aborted ? { error: "Aborted" } : {}) });
    });

    if (options.input !== undefined) {
      child.stdin?.write(options.input);
    }
    child.stdin?.end();
  });
