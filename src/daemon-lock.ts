import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

const STALE_EMPTY_GRACE_MS = 5000;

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

function lockAgeMs(lockPath: string): number {
  try {
    return Date.now() - statSync(lockPath).mtimeMs;
  } catch {
    return 0;
  }
}

export function acquireDaemonLock(runtimeDir: string): DaemonLock {
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  const lockPath = join(runtimeDir, "daemon.lock");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const tempPath = `${lockPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    let created = false;
    try {
      const fd = openSync(tempPath, "wx", 0o600);
      try {
        writeSync(fd, String(process.pid) + "\n");
      } finally {
        closeSync(fd);
      }
      try {
        // Atomic hard-link publication: the lock path either does not exist
        // or already points at a complete lock file with our PID.
        linkSync(tempPath, lockPath);
        created = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } finally {
      try {
        unlinkSync(tempPath);
      } catch {
        // temp file already removed or never created
      }
    }

    if (created) {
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
    }

    const pid = readPid(lockPath);
    if (pid > 0 && livePid(pid)) throw new DaemonAlreadyRunningError(pid);
    if (pid <= 0 && lockAgeMs(lockPath) < STALE_EMPTY_GRACE_MS) {
      // Another starter may be between creating and publishing the lock.
      throw new DaemonAlreadyRunningError(0);
    }
    // Stale lock: atomically move it aside so only one racer can replace it.
    const stalePath = `${lockPath}.stale.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
    try {
      renameSync(lockPath, stalePath);
      try {
        unlinkSync(stalePath);
      } catch {
        // ignore
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new DaemonAlreadyRunningError(readPid(lockPath));
}
