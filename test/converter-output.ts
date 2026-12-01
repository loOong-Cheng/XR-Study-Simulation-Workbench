// What an example suite's converter writes again, compared with the committed file.
import assert from "node:assert/strict";

const NUMBER = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/**
 * Whether a human.json the converter wrote again is the committed one. Geometric means come from
 * exp and log, whose last digits differ between the math libraries of macOS, Linux and Windows
 * (the generators' raw files do not: they are compared byte for byte). So the text must be the
 * same apart from its numbers (keys, their order, IDs, records, formatting), and each number the
 * same to 1e-12, relative.
 */
export function sameConverterOutput(written: string, committed: string, what: string) {
  assert.equal(written.replace(NUMBER, "#"), committed.replace(NUMBER, "#"), `${what} differs after rerunning the scripts, not only in the last digits of numbers`);
  const a = written.match(NUMBER) ?? [];
  const b = committed.match(NUMBER) ?? [];
  a.forEach((x, i) => {
    const [p, q] = [Number(x), Number(b[i])];
    assert.ok(p === q || Math.abs(p - q) <= 1e-12 * Math.max(Math.abs(p), Math.abs(q)), `${what}: number ${i + 1} differs after rerunning the scripts by more than the last digits`);
  });
}
