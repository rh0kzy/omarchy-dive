import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export class DaemonAlreadyRunningError extends Error {
  readonly pid: number;

  constructor(pid: number) {
    super("Omarchy Dive daemon is already running (pid " + String(pid) + ")");
    this.name = "DaemonAlreadyRunningError";
    this.pid = pid;
  }
}

export interface DaemonLock {
  lockPath: string;
  release: () => void;
}

function livePid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readPid(lockPath: string): number {
  try {
    const pid = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
    return Number.isInteger(pid) ? pid : 0;
  } catch {
    return 0;
  }
}

export function acquireDaemonLock(runtimeDir: string): DaemonLock {
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  const lockPath = join(runtimeDir, "daemon.lock");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeSync(fd, String(process.pid) + "\n");
      } finally {
        closeSync(fd);
      }
      return {
        lockPath,
        release: () => {
          if (readPid(lockPath) === process.pid) {
            try {
              unlinkSync(lockPath);
            } catch {
              // already gone
            }
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = readPid(lockPath);
      if (pid > 0 && livePid(pid)) throw new DaemonAlreadyRunningError(pid);
      try {
        unlinkSync(lockPath);
      } catch {
        // raced with another starter; loop retries atomic create once
      }
    }
  }
  throw new DaemonAlreadyRunningError(readPid(lockPath));
}
