import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_JOB_KEY, clearBackgroundJobId } from "../backgroundJobClient";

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
