import test from "node:test";
import assert from "node:assert/strict";
import {
  transitionSpaceAbort,
  transitionSpaceHoldTimer,
  transitionSpaceKeyDown,
  transitionSpaceKeyUp,
  type SpaceKeyMeta,
} from "./spaceHold";

const spaceDown: SpaceKeyMeta = {
  key: " ",
  code: "Space",
  repeat: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
};

test("quick Space tap inserts a single space without starting hold", () => {
  const down = transitionSpaceKeyDown("idle", spaceDown);
  assert.equal(down.phase, "arming");
  assert.equal(down.action, "schedule-hold");
  assert.equal(down.preventDefault, true);

  const up = transitionSpaceKeyUp(down.phase, { key: " ", code: "Space" });
  assert.equal(up.phase, "idle");
  assert.equal(up.action, "cancel-and-insert-space");
  assert.equal(up.preventDefault, true);
});

test("fast rollover onto next letter flushes space first and ignores delayed Space keyup", () => {
  const down = transitionSpaceKeyDown("idle", spaceDown);
  const nextKey = transitionSpaceKeyDown(down.phase, {
    ...spaceDown,
    key: "w",
    code: "KeyW",
  });
  assert.equal(nextKey.phase, "idle");
  assert.equal(nextKey.action, "cancel-and-insert-space");
  assert.equal(nextKey.preventDefault, false);

  const delayedUp = transitionSpaceKeyUp(nextKey.phase, { key: " ", code: "Space" });
  assert.equal(delayedUp.phase, "idle");
  assert.equal(delayedUp.action, "none");
});

test("holding Shift briefly while arming Space does not prematurely cancel arming", () => {
  const shift = transitionSpaceKeyDown("arming", {
    ...spaceDown,
    key: "Shift",
    code: "ShiftLeft",
  });
  assert.equal(shift.phase, "arming");
  assert.equal(shift.action, "none");
});

test("holding Space past threshold starts hold, suppresses repeat events, and stops on release", () => {
  const down = transitionSpaceKeyDown("idle", spaceDown);
  const held = transitionSpaceHoldTimer(down.phase);
  assert.equal(held.phase, "holding");
  assert.equal(held.action, "start-hold");

  const repeat = transitionSpaceKeyDown(held.phase, { ...spaceDown, repeat: true });
  assert.equal(repeat.phase, "holding");
  assert.equal(repeat.action, "none");
  assert.equal(repeat.preventDefault, true);

  const released = transitionSpaceKeyUp(held.phase, { key: " ", code: "Space" });
  assert.equal(released.phase, "idle");
  assert.equal(released.action, "end-hold");
});

test("aborting on window blur cancels arming silently and stops an active hold", () => {
  assert.deepEqual(transitionSpaceAbort("arming"), { phase: "idle", action: "cancel-silent" });
  assert.deepEqual(transitionSpaceAbort("holding"), { phase: "idle", action: "end-hold" });
  assert.deepEqual(transitionSpaceAbort("idle"), { phase: "idle", action: "none" });
});

test("modified Space shortcuts and IME composition pass through untouched", () => {
  const ctrlSpace = transitionSpaceKeyDown("idle", { ...spaceDown, ctrlKey: true });
  assert.equal(ctrlSpace.preventDefault, false);
  assert.equal(ctrlSpace.action, "none");

  const imeSpace = transitionSpaceKeyDown("idle", { ...spaceDown, isComposing: true });
  assert.equal(imeSpace.preventDefault, false);
  assert.equal(imeSpace.action, "none");
});
