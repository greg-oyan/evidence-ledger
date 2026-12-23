export const BACKGROUND_JOB_KEY = "el-background-job";

export function clearBackgroundJobId(storage: Pick<Storage, "getItem" | "removeItem">, jobId: string): void {
  if (storage.getItem(BACKGROUND_JOB_KEY) === jobId) storage.removeItem(BACKGROUND_JOB_KEY);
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
