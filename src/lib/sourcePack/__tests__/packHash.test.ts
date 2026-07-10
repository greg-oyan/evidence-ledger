import { describe, expect, it } from "vitest";

import { computeSourcePackHash } from "../packHash";

const memo = {
  filename: "memo.txt",
  mimeType: "text/plain",
  text: "Primary memo claim text",
};

const sources = [
  {
    filename: "metrics.csv",
    mimeType: "text/csv",
    bytes: new TextEncoder().encode("month,revenue\nJan,100"),
  },
  {
    filename: "notes.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("Research notes"),
  },
];

describe("computeSourcePackHash", () => {
  it("is deterministic and returns a lowercase SHA-256 digest", () => {
    const first = computeSourcePackHash(memo, sources);
    const second = computeSourcePackHash(memo, sources);

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("is independent of source upload order", () => {
    expect(computeSourcePackHash(memo, sources)).toBe(
      computeSourcePackHash(memo, [...sources].reverse()),
    );
  });

  it.each([
    ["memo text", { ...memo, text: `${memo.text}!` }, sources],
    ["memo filename", { ...memo, filename: "other.txt" }, sources],
    ["memo media type", { ...memo, mimeType: "text/csv" }, sources],
    [
      "source filename",
      memo,
      [{ ...sources[0], filename: "renamed.csv" }, sources[1]],
    ],
    [
      "source media type",
      memo,
      [{ ...sources[0], mimeType: "application/csv" }, sources[1]],
    ],
    [
      "source bytes",
      memo,
      [
        { ...sources[0], bytes: new TextEncoder().encode("month,revenue\nJan,101") },
        sources[1],
      ],
    ],
  ])("changes when %s changes", (_label, changedMemo, changedSources) => {
    expect(computeSourcePackHash(memo, sources)).not.toBe(
      computeSourcePackHash(changedMemo, changedSources),
    );
  });

  it("normalizes Unicode filenames and MIME formatting canonically", () => {
    const decomposed = {
      ...memo,
      filename: "me\u0301mo.txt",
      mimeType: "TEXT/PLAIN; charset=utf-8",
    };
    const composed = {
      ...memo,
      filename: "m\u00e9mo.txt",
      mimeType: "text/plain",
    };

    expect(computeSourcePackHash(decomposed, sources)).toBe(
      computeSourcePackHash(composed, sources),
    );
  });

  it("hashes only the selected bytes of an ArrayBuffer view", () => {
    const backing = new Uint8Array([99, 1, 2, 3, 99]);
    const view = backing.subarray(1, 4);
    const exact = new Uint8Array([1, 2, 3]);

    expect(
      computeSourcePackHash(memo, [
        { filename: "bytes.txt", mimeType: "text/plain", bytes: view },
      ]),
    ).toBe(
      computeSourcePackHash(memo, [
        { filename: "bytes.txt", mimeType: "text/plain", bytes: exact },
      ]),
    );
  });

  it("uses length-prefixing so field-boundary changes cannot collide", () => {
    const left = computeSourcePackHash(
      { filename: "ab.txt", mimeType: "text/plain", text: "c" },
      [],
    );
    const right = computeSourcePackHash(
      { filename: "a.txt", mimeType: "text/plain", text: "bc" },
      [],
    );

    expect(left).not.toBe(right);
  });
});
