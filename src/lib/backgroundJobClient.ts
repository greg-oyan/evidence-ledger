export const BACKGROUND_JOB_KEY = "el-background-job";

export function clearBackgroundJobId(storage: Pick<Storage, "getItem" | "removeItem">, jobId: string): void {
  if (storage.getItem(BACKGROUND_JOB_KEY) === jobId) storage.removeItem(BACKGROUND_JOB_KEY);
}

export function waitForNextJobPoll(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 1500);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function withBackgroundJobLock(jobId: string, run: () => Promise<void>): Promise<boolean> {
  if (!navigator.locks) {
    await run();
    return true;
  }
  return navigator.locks.request(`${BACKGROUND_JOB_KEY}:${jobId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await run();
    return true;
  });
}
