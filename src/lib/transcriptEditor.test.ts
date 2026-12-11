import test from "node:test";
import assert from "node:assert/strict";
import {
  FINALIZE_DELAY_MS,
  appendToHoldTranscriptBuffer,
  applyBufferedTranscript,
  applyCookingTranscript,
  applyIncomingTranscript,
  applyManualChange,
  applyMultiManualChange,
  applyRedo,
  applySelectionChange,
  applyUndo,
  clearDocument,
  commitHoldTranscriptBufferInterim,
  createHoldTranscriptBuffer,
  createInitialState,
  createMultiEditorState,
  finalizeCookingSpan,
  finalizePending,
  getDocumentRuns,
  getSilenceProgress,
  getVisualSegments,
  getWordCount,
  markCookingSpanFlushed,
  registerCookingSpan,
} from "./transcriptEditor";

test("inserts live interim and final dictation into an empty document and finalizes cleanly", () => {
  let state = createInitialState("");
  state = applyIncomingTranscript(state, { kind: "interim", text: "Hello wor", now: 100 });
  assert.equal(state.text, "Hello wor");
  assert.deepEqual(state.selection, { start: 9, end: 9 });
  assert.equal(state.pending?.interimText, "Hello wor");

  state = applyIncomingTranscript(state, { kind: "final", text: "Hello world.", now: 450 });
  assert.equal(state.text, "Hello world.");
  assert.deepEqual(state.selection, { start: 12, end: 12 });
  assert.ok(state.pending, "phrase should remain pending during the 1.5s silent wait");
  assert.equal(state.pending?.committedText, "Hello world.");
  assert.equal(state.pending?.interimText, "");

  const mid = getSilenceProgress(state.pending, 450 + FINALIZE_DELAY_MS / 2);
  assert.equal(mid.progress, 0.5);
  assert.equal(mid.readyToFinalize, false);

  const done = getSilenceProgress(state.pending, 450 + FINALIZE_DELAY_MS);
  assert.equal(done.progress, 1);
  assert.equal(done.readyToFinalize, true);

  state = finalizePending(state, 450 + FINALIZE_DELAY_MS);
  assert.equal(state.pending, null);
  assert.deepEqual(state.lastSettled, { id: 1, start: 0, end: 12, at: 450 + FINALIZE_DELAY_MS });
});

test("inserts mid-sentence right after a word with smart leading spacing only", () => {
  const initial = "We should meet tomorrow at the cafe.";
  let state = createInitialState(initial);
  // Caret right after "meet" (before the existing space)
  state = applySelectionChange(state, { start: 14, end: 14 }, 10);
  state = applyIncomingTranscript(state, { kind: "interim", text: "early", now: 100 });

  assert.equal(state.text, "We should meet early tomorrow at the cafe.");
  assert.deepEqual(state.selection, { start: 20, end: 20 });

  const segments = getVisualSegments(state);
  assert.equal(segments.before, "We should meet ");
  assert.equal(segments.pendingInterim, "early");
  assert.equal(segments.after, " tomorrow at the cafe.");
  assert.equal(
    segments.before + segments.pendingCommitted + segments.pendingInterim + segments.after,
    state.text,
  );
});

test("inserts mid-sentence right before a word with smart trailing spacing only", () => {
  const initial = "We should meet tomorrow at the cafe.";
  let state = createInitialState(initial);
  // Caret right before "tomorrow" (after the existing space)
  state = applySelectionChange(state, { start: 15, end: 15 }, 10);
  state = applyIncomingTranscript(state, { kind: "final", text: "bright and early", now: 200 });

  assert.equal(state.text, "We should meet bright and early tomorrow at the cafe.");
  const segments = getVisualSegments(state);
  assert.equal(segments.before, "We should meet ");
  assert.equal(segments.pendingCommitted, "bright and early");
  assert.equal(segments.after, " tomorrow at the cafe.");
  assert.deepEqual(state.selection, { start: 31, end: 31 });
});

test("does not insert stray leading space before punctuation", () => {
  let state = createInitialState("That sounds great");
  state = applyIncomingTranscript(state, { kind: "final", text: ", let's do it!", now: 100 });
  assert.equal(state.text, "That sounds great, let's do it!");
});

test("replaces highlighted selection on incoming speech and undo restores original word", () => {
  let state = createInitialState("Meet me tomorrow afternoon.");
  state = applySelectionChange(state, { start: 8, end: 16 }, 50); // "tomorrow"
  state = applyIncomingTranscript(state, { kind: "final", text: "Friday", now: 120 });
  assert.equal(state.text, "Meet me Friday afternoon.");

  state = finalizePending(state, 1620);
  state = applyUndo(state, 1700);
  assert.equal(state.text, "Meet me tomorrow afternoon.");
  assert.deepEqual(state.selection, { start: 8, end: 16 });
});

test("relocating caret mid-dictation immediately finalizes active phrase and streams at new caret", () => {
  let state = createInitialState("Second sentence.");
  state = applySelectionChange(state, { start: 16, end: 16 }, 0);
  state = applyIncomingTranscript(state, { kind: "interim", text: "Third one.", now: 100 });
  assert.equal(state.text, "Second sentence. Third one.");
  assert.ok(state.pending);

  // Move caret to very start before 1.5s timer elapses
  state = applySelectionChange(state, { start: 0, end: 0 }, 400);
  assert.equal(state.pending, null);
  assert.deepEqual(state.selection, { start: 0, end: 0 });
  assert.equal(state.text, "Second sentence. Third one.");

  state = applyIncomingTranscript(state, { kind: "final", text: "First.", now: 500 });
  assert.equal(state.text, "First. Second sentence. Third one.");
  assert.deepEqual(state.selection, { start: 6, end: 6 });
});

test("deduplicates cumulative final updates while keeping single repeated words", () => {
  let state = createInitialState("");
  state = applyIncomingTranscript(state, { kind: "final", text: "This is very", now: 100 });
  state = applyIncomingTranscript(state, { kind: "final", text: "very", now: 200 });
  assert.equal(state.text, "This is very very");

  state = applyIncomingTranscript(state, {
    kind: "final",
    text: "very very helpful today",
    now: 300,
  });
  assert.equal(state.text, "This is very very helpful today");
});

test("manual edit during pending phrase locks prior text and supports undo/redo/clear", () => {
  let state = createInitialState("Notes:");
  state = applyIncomingTranscript(state, { kind: "final", text: "buy apples", now: 100 });
  assert.equal(state.text, "Notes: buy apples");

  state = applyManualChange(state, "Notes: buy green apples", { start: 17, end: 17 }, 400);
  assert.equal(state.pending, null);
  assert.equal(state.text, "Notes: buy green apples");

  state = applyUndo(state, 500);
  assert.equal(state.text, "Notes: buy apples");
  state = applyUndo(state, 550);
  assert.equal(state.text, "Notes:");
  state = applyRedo(state);
  assert.equal(state.text, "Notes: buy apples");

  state = clearDocument(state);
  assert.equal(state.text, "");
  assert.equal(getWordCount(state.text), 0);
  state = applyUndo(state, 600);
  assert.equal(state.text, "Notes: buy apples");
  assert.equal(getWordCount(state.text), 3);
});

test("deduplicates revisions whose punctuation, casing, or compound spacing shifted", () => {
  let state = createInitialState("");
  state = applyIncomingTranscript(state, { kind: "final", text: "Hello, testing", now: 100 });
  state = applyIncomingTranscript(state, {
    kind: "final",
    text: "Hello testing live transcription.",
    now: 250,
  });
  assert.equal(state.text, "Hello testing live transcription.");

  // Echoing a trailing subset should not duplicate it.
  state = applyIncomingTranscript(state, { kind: "final", text: "live transcription", now: 350 });
  assert.equal(state.text, "Hello testing live transcription.");

  // Compound word revision ("space bar" -> "spacebar") merges cleanly without repeating.
  let compound = createInitialState("");
  compound = applyIncomingTranscript(compound, { kind: "final", text: "Hold space bar", now: 100 });
  compound = applyIncomingTranscript(compound, {
    kind: "final",
    text: "Hold spacebar to speak.",
    now: 220,
  });
  assert.equal(compound.text, "Hold spacebar to speak.");

  // Overlapping clause where punctuation shifted replaces overlap seamlessly.
  let overlap = createInitialState("");
  overlap = applyIncomingTranscript(overlap, {
    kind: "final",
    text: "I think we should, meet",
    now: 100,
  });
  overlap = applyIncomingTranscript(overlap, {
    kind: "final",
    text: "we should meet tomorrow morning.",
    now: 200,
  });
  assert.equal(overlap.text, "I think we should meet tomorrow morning.");
});

test("hold transcript buffer merges live updates off-screen and inserts once on release", () => {
  let buf = createHoldTranscriptBuffer();
  buf = appendToHoldTranscriptBuffer(buf, "interim", "bright");
  buf = appendToHoldTranscriptBuffer(buf, "interim", "bright sunny");
  buf = appendToHoldTranscriptBuffer(buf, "final", "bright sunny,");
  buf = appendToHoldTranscriptBuffer(buf, "interim", "bright sunny morning");

  const initial = applySelectionChange(createInitialState("See you soon."), { start: 7, end: 7 }, 0);
  const revealed = applyBufferedTranscript(initial, buf, 500);
  assert.equal(revealed.text, "See you bright sunny morning soon.");
  assert.ok(revealed.pending, "revealed phrase remains pending while trailing flush is active");
});

test("hold buffer preserves interim text across mid-hold rotation and finalizes immediately on release", () => {
  let buf = createHoldTranscriptBuffer();
  buf = appendToHoldTranscriptBuffer(buf, "interim", "First thought before pause");
  buf = commitHoldTranscriptBufferInterim(buf);
  assert.deepEqual(buf, { committed: "First thought before pause", interim: "" });

  buf = appendToHoldTranscriptBuffer(buf, "final", "Second thought after pause.");
  const initial = applySelectionChange(createInitialState("Note:"), { start: 5, end: 5 }, 0);
  const finalized = applyBufferedTranscript(initial, buf, 9000, true);
  assert.equal(finalized.text, "Note: First thought before pause Second thought after pause.");
  assert.equal(finalized.pending, null);
  assert.ok(finalized.lastSettled, "settled highlight marks the newly dropped phrase");
});

test("back-to-back releases cook independently and shift sibling positions without merging or clipping", () => {
  let state = createMultiEditorState("");
  // Release hold 1 while still flushing with partial text "Write Sunny"
  state = registerCookingSpan(state, {
    id: 1,
    buffer: { committed: "", interim: "Write Sunny" },
    flushing: true,
    now: 1000,
  }).state;
  assert.equal(state.text, "Write Sunny");

  // Immediately release hold 2 right after hold 1 while hold 1 is still cooking
  state = registerCookingSpan(state, {
    id: 2,
    buffer: { committed: "See you tomorrow.", interim: "" },
    flushing: false,
    now: 1400,
  }).state;
  assert.equal(state.text, "Write Sunny See you tomorrow.");
  assert.equal(state.cooking.length, 2);

  // Hold 1 finishes refining independently — should update in place and shift hold 2 cleanly
  state = applyCookingTranscript(state, 1, "final", "Bright sunny morning.", 1700);
  state = markCookingSpanFlushed(state, 1, 1710);
  assert.equal(state.text, "Bright sunny morning. See you tomorrow.");
  assert.deepEqual(state.selection, { start: state.text.length, end: state.text.length });

  const runs = getDocumentRuns(state);
  assert.equal(runs.map((r) => r.text).join(""), state.text);
  assert.deepEqual(
    runs.filter((r) => r.kind === "cooking").map((r) => ({ id: r.id, text: r.text })),
    [
      { id: 1, text: "Bright sunny morning." },
      { id: 2, text: "See you tomorrow." },
    ],
  );

  // Finalizing hold 2 leaves hold 1 cooking for its own full 2-second window after flushing
  state = finalizeCookingSpan(state, 2, 3400).state;
  assert.equal(state.cooking.map((c) => c.id).join(","), "1");
  state = finalizeCookingSpan(state, 1, 3710).state;
  assert.equal(state.cooking.length, 0);
  assert.equal(state.text, "Bright sunny morning. See you tomorrow.");
});

test("empty flushing placeholder from hold 1 lands chronologically before hold 2 once cooked", () => {
  let state = createMultiEditorState("");
  state = registerCookingSpan(state, {
    id: 1,
    buffer: createHoldTranscriptBuffer(),
    flushing: true,
    now: 100,
  }).state;
  state = registerCookingSpan(state, {
    id: 2,
    buffer: { committed: "Second.", interim: "" },
    flushing: false,
    now: 300,
  }).state;
  assert.equal(state.text, "Second.");

  state = applyCookingTranscript(state, 1, "final", "First.", 500);
  assert.equal(state.text, "First. Second.");
  assert.equal(state.cooking[0].id, 1);
  assert.equal(state.cooking[1].id, 2);
});

test("typing outside a cooking utterance preserves it while editing directly inside cancels only that span", () => {
  let state = createMultiEditorState("Intro ");
  state = registerCookingSpan(state, {
    id: 1,
    buffer: { committed: "", interim: "hello world" },
    flushing: true,
    now: 100,
  }).state;
  assert.equal(state.text, "Intro hello world");

  // Type before the cooking span
  const beforeEdit = applyMultiManualChange(state, "My Intro hello world", { start: 3, end: 3 }, 200);
  assert.deepEqual(beforeEdit.cancelledIds, []);
  assert.equal(beforeEdit.state.cooking[0].start, 9);

  // Late transcript update still lands cleanly on the shifted span
  const updated = applyCookingTranscript(beforeEdit.state, 1, "final", "hello wonderful world.", 300);
  assert.equal(updated.text, "My Intro hello wonderful world.");

  // Editing directly inside cancels that utterance so the user's edit wins
  const insideEdit = applyMultiManualChange(updated, "My Intro hi wonderful world.", { start: 11, end: 11 }, 400);
  assert.deepEqual(insideEdit.cancelledIds, [1]);
  assert.equal(insideEdit.state.cooking.length, 0);
});
