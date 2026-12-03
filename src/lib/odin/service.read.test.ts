import assert from "node:assert/strict";
import test from "node:test";
import { makeScenario } from "./scenario.ts";
import {
  NOT_READ_MESSAGE,
  picture,
  setRawReaderForTest,
  setWorldWriterForTest,
  stepExercise,
} from "./service.server.ts";
import type { World } from "./types.ts";

// A stored picture that cannot be read must never be replaced by a new seed.
// Each test uses its own exercise id, so the in-process slot cache cannot mix them.

function stored(tick: number): string {
  const world: World = { ...makeScenario("harbor", 77), tick };
  return JSON.stringify(world);
}

function recordWrites(): { writes: string[] } {
  const writes: string[] = [];
  setWorldWriterForTest(async (id) => {
    writes.push(id);
  });
  return { writes };
}

test.afterEach(() => {
  setRawReaderForTest(null);
  setWorldWriterForTest(null);
});

test("a read that fails refuses the request and does not seed over the stored picture", async () => {
  const { writes } = recordWrites();
  setRawReaderForTest(async () => {
    throw new Error("connection reset");
  });
  await assert.rejects(() => picture("read-probe-fail"), { message: NOT_READ_MESSAGE });
  assert.deepEqual(writes, []);

  // The database is back: the stored picture is what the caller gets, not a fresh seed.
  setRawReaderForTest(async () => stored(42));
  const world = await picture("read-probe-fail");
  assert.equal(world.tick, 42);
  assert.deepEqual(writes, []);
});

test("a stored row that does not parse is refused, not replaced", async () => {
  const { writes } = recordWrites();
  setRawReaderForTest(async () => "{not json");
  await assert.rejects(() => picture("read-probe-garbage"));
  assert.deepEqual(writes, []);
});

test("a stored row with the wrong shape is refused, not replaced", async () => {
  const { writes } = recordWrites();
  setRawReaderForTest(async () => JSON.stringify({ tick: "soon", assets: "none" }));
  await assert.rejects(() => picture("read-probe-shape"), /malformed/);
  assert.deepEqual(writes, []);
});

test("no stored row seeds a new exercise and saves it once", async () => {
  const { writes } = recordWrites();
  setRawReaderForTest(async () => null);
  const world = await picture("read-probe-new");
  assert.equal(world.tick, 0);
  assert.deepEqual(writes, ["read-probe-new"]);
});

test("requests that race to open a new exercise share one picture", async () => {
  recordWrites();
  setRawReaderForTest(async () => {
    // Hold the read open so both requests miss the in-process cache before either opens the slot.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return null;
  });
  const id = "read-probe-race";
  const [stepped] = await Promise.all([
    stepExercise(id, { role: "observer", subject: null }, 3, []),
    picture(id),
  ]);
  assert.equal(stepped.tick, 3);
  // The step must not be lost to a second slot that replaced the first one.
  const later = await picture(id);
  assert.equal(later.tick, 3);
});

test("a stored row is served as it is", async () => {
  const { writes } = recordWrites();
  setRawReaderForTest(async () => stored(9));
  const world = await picture("read-probe-stored");
  assert.equal(world.tick, 9);
  assert.deepEqual(writes, []);
});
