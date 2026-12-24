import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_JOB_KEY, clearBackgroundJobId, waitForNextJobPoll } from "../backgroundJobClient";

describe("clearBackgroundJobId", () => {
  it.each(["other-tab-job", null])("keeps storage intact when it contains %s", (value) => {
    const storage = { getItem: vi.fn().mockReturnValue(value), removeItem: vi.fn() };
    clearBackgroundJobId(storage, "this-tab-job");
    expect(storage.getItem).toHaveBeenCalledWith(BACKGROUND_JOB_KEY);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("removes the key when it still belongs to this tab's job", () => {
    const storage = { getItem: vi.fn().mockReturnValue("this-tab-job"), removeItem: vi.fn() };
    clearBackgroundJobId(storage, "this-tab-job");
    expect(storage.removeItem).toHaveBeenCalledExactlyOnceWith(BACKGROUND_JOB_KEY);
  });
});

describe("waitForNextJobPoll", () => {
  it("releases the polling wait immediately on abort without touching storage", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const next = waitForNextJobPoll(controller.signal);
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();
      expect(vi.getTimerCount()).toBe(0);
      await next;
      await waitForNextJobPoll(controller.signal);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows polling to continue after the normal interval", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const next = waitForNextJobPoll(controller.signal);
      await vi.advanceTimersByTimeAsync(1500);
      await next;
      expect(controller.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
