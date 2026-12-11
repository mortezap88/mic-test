import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AlertCircle, X } from "lucide-react";
import { LiveTranscriptBox } from "./components/LiveTranscriptBox";
import { NotepadFooter } from "./components/NotepadFooter";
import { useLiveTranscription } from "./hooks/useLiveTranscription";
import {
  FINALIZE_DELAY_MS,
  SETTLED_HIGHLIGHT_MS,
  appendToHoldTranscriptBuffer,
  applyCookingTranscript,
  applyMultiManualChange,
  applyMultiRedo,
  applyMultiUndo,
  clearExpiredMultiSettled,
  clearMultiDocument,
  commitHoldTranscriptBufferInterim,
  createHoldTranscriptBuffer,
  createMultiEditorState,
  finalizeCookingSpan,
  getWordCount,
  markCookingSpanFlushed,
  registerCookingSpan,
  setMultiSelection,
  type HoldTranscriptBuffer,
  type MultiUtteranceEditorState,
  type TextSelection,
} from "./lib/transcriptEditor";
import {
  SPACE_HOLD_THRESHOLD_MS,
  transitionSpaceAbort,
  transitionSpaceHoldTimer,
  transitionSpaceKeyDown,
  transitionSpaceKeyUp,
  type SpaceHoldPhase,
} from "./lib/spaceHold";

const STORAGE_KEY = "draftline:note:v1";
const BAR_WEIGHTS = [0.68, 1, 0.84, 0.56];

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("button, select, a, summary"));
}

function loadSavedNote(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export default function App() {
  const [editor, setEditor] = useState<MultiUtteranceEditorState>(() =>
    createMultiEditorState(loadSavedNote()),
  );
  const [language, setLanguage] = useState("auto");
  const [isFocused, setIsFocused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [remainingSecondsText, setRemainingSecondsText] = useState<string | null>(null);
  const [justFinalized, setJustFinalized] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const underlineBarsMapRef = useRef<Map<number, HTMLSpanElement[]>>(new Map());
  const underlineWidthsMapRef = useRef<Map<number, number[]>>(new Map());
  const footerProgressRef = useRef<HTMLSpanElement | null>(null);
  const meterBarsRef = useRef<HTMLSpanElement[]>([]);

  const editorRef = useRef(editor);
  editorRef.current = editor;

  const lastDisplayedTenthsRef = useRef<string | null>(null);
  const smoothedRmsRef = useRef(0);
  const finalizedBadgeTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const holdPhaseRef = useRef<SpaceHoldPhase>("idle");
  const holdTimerRef = useRef<number | null>(null);
  const holdStartedInTextareaRef = useRef(false);
  const activeHoldIdRef = useRef<number | null>(null);
  const activeHoldBufferRef = useRef<HoldTranscriptBuffer>(createHoldTranscriptBuffer());

  const announceFinalized = useCallback(() => {
    setJustFinalized(true);
    if (finalizedBadgeTimerRef.current !== null) {
      window.clearTimeout(finalizedBadgeTimerRef.current);
    }
    finalizedBadgeTimerRef.current = window.setTimeout(() => {
      setJustFinalized(false);
      finalizedBadgeTimerRef.current = null;
    }, 1350);
  }, []);

  const handleTranscript = useCallback(
    (utteranceId: number, kind: "interim" | "final", text: string) => {
      setJustFinalized(false);

      // Keep the currently held recording hidden until Space is released (unlimited hold duration).
      if (holdPhaseRef.current === "holding" && activeHoldIdRef.current === utteranceId) {
        activeHoldBufferRef.current = appendToHoldTranscriptBuffer(
          activeHoldBufferRef.current,
          kind,
          text,
        );
        return;
      }

      // Route updates from any previously released recording strictly to its own anchored cooking span.
      const now = performance.now();
      setEditor((prev) => applyCookingTranscript(prev, utteranceId, kind, text, now));
    },
    [],
  );

  const handleUtteranceDone = useCallback((utteranceId: number) => {
    if (holdPhaseRef.current === "holding" && activeHoldIdRef.current === utteranceId) {
      return;
    }
    const now = performance.now();
    setEditor((prev) => markCookingSpanFlushed(prev, utteranceId, now));
  }, []);

  const handleAudioLevel = useCallback((rms: number) => {
    const prevSmoothed = smoothedRmsRef.current;
    const smoothed =
      rms > prevSmoothed ? prevSmoothed * 0.35 + rms * 0.65 : prevSmoothed * 0.78 + rms * 0.22;
    smoothedRmsRef.current = smoothed;

    const normalized = Math.min(1, smoothed / 0.16);
    const bars = meterBarsRef.current;
    for (let i = 0; i < BAR_WEIGHTS.length; i++) {
      const bar = bars[i];
      if (!bar) continue;
      const scale = 0.22 + normalized * 0.78 * BAR_WEIGHTS[i];
      bar.style.transform = `scaleY(${scale.toFixed(3)})`;
    }
  }, []);

  const handleSessionRotate = useCallback((utteranceId: number) => {
    if (activeHoldIdRef.current === utteranceId) {
      activeHoldBufferRef.current = commitHoldTranscriptBufferInterim(activeHoldBufferRef.current);
    }
  }, []);

  const {
    status,
    micJustAuthorized,
    errorMessage,
    start,
    stop,
    cancelUtterance,
    cancelAllFlushing,
    releaseMicrophone,
    clearError,
  } = useLiveTranscription({
    language,
    onTranscript: handleTranscript,
    onUtteranceDone: handleUtteranceDone,
    onAudioLevel: handleAudioLevel,
    onSessionRotate: handleSessionRotate,
  });

  const cancelUtteranceRef = useRef(cancelUtterance);
  cancelUtteranceRef.current = cancelUtterance;

  // Sweep each released utterance's 2-second settling underline independently—even if the user
  // immediately presses and holds Space again to record a new, separate phrase.
  const cookingCount = editor.cooking.length;
  useEffect(() => {
    if (cookingCount === 0) {
      lastDisplayedTenthsRef.current = null;
      setRemainingSecondsText(null);
      if (footerProgressRef.current) {
        footerProgressRef.current.style.transform = "scaleX(0)";
      }
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      const spans = editorRef.current.cooking;
      if (spans.length === 0) return;

      const readyToCommitIds: number[] = [];
      let anyFlushing = false;
      let maxRemainingMs = 0;
      let slowestProgress = 1;

      for (const span of spans) {
        const bars = underlineBarsMapRef.current.get(span.id) ?? [];
        const widths = underlineWidthsMapRef.current.get(span.id) ?? [];

        if (span.flushing) {
          anyFlushing = true;
          for (const bar of bars) {
            if (bar) bar.style.transform = "scaleX(0)";
          }
          continue;
        }

        const elapsed = Math.max(0, now - span.lastActivityAt);
        const progress = Math.min(1, elapsed / FINALIZE_DELAY_MS);
        const remainingMs = Math.max(0, FINALIZE_DELAY_MS - elapsed);

        const totalWidth = widths.reduce((sum, w) => sum + w, 0);
        if (totalWidth > 0 && bars.length > 1) {
          let traversed = 0;
          const filledDistance = progress * totalWidth;
          for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            const segWidth = widths[i] ?? 0;
            if (bar) {
              const segProgress =
                segWidth > 0 ? Math.max(0, Math.min(1, (filledDistance - traversed) / segWidth)) : progress;
              bar.style.transform = `scaleX(${segProgress.toFixed(4)})`;
            }
            traversed += segWidth;
          }
        } else {
          const scaleValue = `scaleX(${progress.toFixed(4)})`;
          for (const bar of bars) {
            if (bar) bar.style.transform = scaleValue;
          }
        }

        if (elapsed >= FINALIZE_DELAY_MS) {
          readyToCommitIds.push(span.id);
        } else if (remainingMs > maxRemainingMs) {
          maxRemainingMs = remainingMs;
          slowestProgress = progress;
        }
      }

      if (readyToCommitIds.length > 0) {
        let announced = false;
        setEditor((prev) => {
          let next = prev;
          for (const id of readyToCommitIds) {
            const res = finalizeCookingSpan(next, id, now);
            next = res.state;
            if (res.finalizedText) announced = true;
          }
          return next;
        });
        if (announced && readyToCommitIds.length === spans.length) {
          announceFinalized();
        }
      }

      if (anyFlushing || maxRemainingMs === 0) {
        if (footerProgressRef.current) {
          footerProgressRef.current.style.transform = "scaleX(0)";
        }
        if (lastDisplayedTenthsRef.current !== null) {
          lastDisplayedTenthsRef.current = null;
          setRemainingSecondsText(null);
        }
      } else {
        if (footerProgressRef.current) {
          footerProgressRef.current.style.transform = `scaleX(${slowestProgress.toFixed(4)})`;
        }
        const tenths = (Math.ceil(maxRemainingMs / 100) / 10).toFixed(1);
        if (tenths !== lastDisplayedTenthsRef.current) {
          lastDisplayedTenthsRef.current = tenths;
          setRemainingSecondsText(tenths);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [cookingCount, announceFinalized]);

  // Clear expired ink-settle highlight flashes as each finalized utterance finishes fading in.
  const earliestSettledAt = editor.settled[0]?.at ?? null;
  useEffect(() => {
    if (earliestSettledAt === null) return;
    const waitMs = Math.max(40, SETTLED_HIGHLIGHT_MS - (performance.now() - earliestSettledAt) + 40);
    const timer = window.setTimeout(() => {
      setEditor((prev) => clearExpiredMultiSettled(prev, performance.now()));
    }, waitMs);
    return () => window.clearTimeout(timer);
  }, [earliestSettledAt, editor.settled.length]);

  // Persist committed note content locally once no utterance is mid-flight.
  useEffect(() => {
    if (editor.cooking.length > 0) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, editor.text);
    } catch {
      // Ignore storage quota or private browsing errors.
    }
  }, [editor.text, editor.cooking.length]);

  useEffect(() => {
    return () => {
      if (finalizedBadgeTimerRef.current !== null) {
        window.clearTimeout(finalizedBadgeTimerRef.current);
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const insertSpaceAtCaret = useCallback(() => {
    const el = textareaRef.current;
    const now = performance.now();
    if (!el || document.activeElement !== el) return;
    const selStart = el.selectionStart ?? el.value.length;
    const selEnd = el.selectionEnd ?? el.value.length;
    el.setRangeText(" ", selStart, selEnd, "end");
    const nextCaret = el.selectionStart ?? selStart + 1;
    const nextValue = el.value;
    setEditor((prev) => {
      const { state, cancelledIds } = applyMultiManualChange(
        prev,
        nextValue,
        { start: nextCaret, end: nextCaret },
        now,
      );
      for (const id of cancelledIds) cancelUtteranceRef.current(id);
      return state;
    });
  }, []);

  const releaseActiveHold = useCallback(
    (immediate: boolean) => {
      const holdId = activeHoldIdRef.current;
      activeHoldIdRef.current = null;
      const buffered = activeHoldBufferRef.current;
      activeHoldBufferRef.current = createHoldTranscriptBuffer();

      const { utteranceId, isFlushing } = stop(immediate ? { immediate: true } : undefined);
      const resolvedId = holdId ?? utteranceId;
      if (resolvedId === null) return;

      const now = performance.now();
      const el = textareaRef.current;
      const domSnapshot =
        el && document.activeElement === el
          ? {
              value: el.value,
              selection: {
                start: el.selectionStart ?? el.value.length,
                end: el.selectionEnd ?? el.value.length,
              },
            }
          : null;

      setEditor((prev) => {
        // Only trust the DOM caret if the textarea already reflects the latest background splices.
        const synced =
          domSnapshot && domSnapshot.value === prev.text
            ? setMultiSelection(prev, domSnapshot.selection)
            : prev;
        const { state, cancelledIds } = registerCookingSpan(synced, {
          id: resolvedId,
          buffer: buffered,
          flushing: isFlushing,
          now,
        });
        for (const id of cancelledIds) cancelUtteranceRef.current(id);
        return state;
      });
    },
    [stop],
  );

  const abortHold = useCallback(
    (immediate: boolean = false) => {
      clearHoldTimer();
      const result = transitionSpaceAbort(holdPhaseRef.current);
      holdPhaseRef.current = result.phase;
      holdStartedInTextareaRef.current = false;
      if (result.action === "end-hold") {
        releaseActiveHold(immediate);
      } else {
        activeHoldIdRef.current = null;
        activeHoldBufferRef.current = createHoldTranscriptBuffer();
      }
    },
    [clearHoldTimer, releaseActiveHold],
  );

  // Press-and-hold Space opens an isolated transcription session at the caret for unlimited time.
  // Releasing reveals the phrase as its own editable 2-second cooking span without pushing prior ones.
  useEffect(() => {
    const handleWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (holdPhaseRef.current === "idle" && isInteractiveControl(event.target)) {
        return;
      }

      const result = transitionSpaceKeyDown(holdPhaseRef.current, {
        key: event.key,
        code: event.code,
        repeat: event.repeat,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        isComposing: event.isComposing,
      });

      if (result.preventDefault) {
        event.preventDefault();
      }
      holdPhaseRef.current = result.phase;

      if (result.action === "schedule-hold") {
        holdStartedInTextareaRef.current = document.activeElement === textareaRef.current;
        clearHoldTimer();
        holdTimerRef.current = window.setTimeout(() => {
          holdTimerRef.current = null;
          const timerResult = transitionSpaceHoldTimer(holdPhaseRef.current);
          holdPhaseRef.current = timerResult.phase;
          if (timerResult.action === "start-hold") {
            const el = textareaRef.current;
            if (el && document.activeElement !== el) {
              el.focus();
            }
            activeHoldBufferRef.current = createHoldTranscriptBuffer();
            activeHoldIdRef.current = start();
          }
        }, SPACE_HOLD_THRESHOLD_MS);
      } else if (result.action === "cancel-and-insert-space") {
        clearHoldTimer();
        if (holdStartedInTextareaRef.current) {
          insertSpaceAtCaret();
        }
        holdStartedInTextareaRef.current = false;
      }
    };

    const handleWindowKeyUp = (event: globalThis.KeyboardEvent) => {
      const result = transitionSpaceKeyUp(holdPhaseRef.current, {
        key: event.key,
        code: event.code,
      });
      if (result.preventDefault) {
        event.preventDefault();
      }
      holdPhaseRef.current = result.phase;

      if (result.action === "cancel-and-insert-space") {
        clearHoldTimer();
        if (holdStartedInTextareaRef.current) {
          insertSpaceAtCaret();
        }
        holdStartedInTextareaRef.current = false;
      } else if (result.action === "end-hold") {
        clearHoldTimer();
        holdStartedInTextareaRef.current = false;
        releaseActiveHold(false);
      }
    };

    const handleWindowBlur = () => {
      abortHold(false);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        abortHold(true);
        cancelAllFlushing();
        releaseMicrophone();
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown, { capture: true });
    window.addEventListener("keyup", handleWindowKeyUp, { capture: true });
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      clearHoldTimer();
      window.removeEventListener("keydown", handleWindowKeyDown, { capture: true });
      window.removeEventListener("keyup", handleWindowKeyUp, { capture: true });
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    abortHold,
    cancelAllFlushing,
    clearHoldTimer,
    insertSpaceAtCaret,
    releaseActiveHold,
    releaseMicrophone,
    start,
  ]);

  const handleFocus = useCallback(() => {
    setIsFocused(true);
    const el = textareaRef.current;
    if (el && el.value === editorRef.current.text) {
      setEditor((prev) =>
        setMultiSelection(prev, {
          start: el.selectionStart ?? prev.text.length,
          end: el.selectionEnd ?? prev.text.length,
        }),
      );
    }
  }, []);

  const handleBlur = useCallback(() => {
    setIsFocused(false);
    abortHold(false);
  }, [abortHold]);

  const handleManualChange = useCallback((nextText: string, selection: TextSelection) => {
    const now = performance.now();
    setEditor((prev) => {
      const { state, cancelledIds } = applyMultiManualChange(prev, nextText, selection, now);
      for (const id of cancelledIds) cancelUtteranceRef.current(id);
      return state;
    });
  }, []);

  const handleSelectionChange = useCallback((selection: TextSelection) => {
    setEditor((prev) => setMultiSelection(prev, selection));
  }, []);

  const handleUndo = useCallback(() => {
    setEditor((prev) => {
      const { state, cancelledIds } = applyMultiUndo(prev);
      for (const id of cancelledIds) cancelUtteranceRef.current(id);
      return state;
    });
  }, []);

  const handleRedo = useCallback(() => {
    setEditor((prev) => applyMultiRedo(prev));
  }, []);

  const handleCopy = useCallback(() => {
    const text = editorRef.current.text;
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copiedTimerRef.current = null;
    }, 1800);
  }, []);

  const handleClear = useCallback(() => {
    setEditor((prev) => {
      const { state, cancelledIds } = clearMultiDocument(prev);
      for (const id of cancelledIds) cancelUtteranceRef.current(id);
      return state;
    });
    setJustFinalized(false);
  }, []);

  const handleLanguageChange = useCallback((nextLanguage: string) => {
    setLanguage(nextLanguage);
    textareaRef.current?.focus();
  }, []);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        textareaRef.current?.blur();
        return;
      }

      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;

      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        handleUndo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        handleRedo();
      }
    },
    [handleUndo, handleRedo],
  );

  const wordCount = getWordCount(editor.text);
  const hasVisibleCooking = editor.cooking.some((span) => span.spokenText.length > 0);
  const isLiveVisual = status === "listening" || status === "connecting";
  const isInsertingMidText =
    editor.text.length > 0 && editor.selection.start < editor.text.length;

  return (
    <div className="flex h-dvh min-h-[520px] flex-col bg-[#F4F5F7] text-[#111318]">
      <header className="mx-auto flex h-14 w-full max-w-[960px] items-center justify-between px-5 sm:px-8 shrink-0">
        <h1 className="text-[16px] font-semibold tracking-tight text-[#111318] whitespace-nowrap shrink-0">
          Draftline
        </h1>
        <span className="text-[13px] text-[#667085] whitespace-nowrap shrink-0">
          Release Space · 2s settle
        </span>
      </header>

      <main className="mx-auto flex w-full max-w-[960px] flex-1 min-h-0 flex-col px-4 pb-6 sm:px-8 sm:pb-10">
        {errorMessage && (
          <div
            role="alert"
            className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-[#F3C6CD] bg-[#FFF5F6] px-4 py-2.5 text-[13px] text-[#8F1D2E]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="h-4 w-4 shrink-0 text-[#C81E3A]" strokeWidth={1.85} />
              <p className="leading-5">{errorMessage}</p>
            </div>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={clearError}
              aria-label="Dismiss error"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#8F1D2E]/80 hover:bg-[#FCE7EA] hover:text-[#8F1D2E] transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <section
          aria-label="Notepad"
          className={`flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl bg-white border transition-[border-color,box-shadow] duration-200 ${
            isLiveVisual
              ? "border-[#2563EB]/45 shadow-[0_0_0_3px_rgba(37,99,235,0.08)]"
              : "border-[#E3E6EC]"
          }`}
        >
          <LiveTranscriptBox
            editor={editor}
            status={status}
            isFocused={isFocused}
            textareaRef={textareaRef}
            underlineBarsMapRef={underlineBarsMapRef}
            underlineWidthsMapRef={underlineWidthsMapRef}
            onFocus={handleFocus}
            onBlur={handleBlur}
            onChange={handleManualChange}
            onSelectionChange={handleSelectionChange}
            onKeyDown={handleKeyDown}
          />

          <NotepadFooter
            status={status}
            micJustAuthorized={micJustAuthorized}
            isFocused={isFocused}
            hasPending={hasVisibleCooking}
            isInsertingMidText={isInsertingMidText}
            remainingSecondsText={remainingSecondsText}
            justFinalized={justFinalized}
            wordCount={wordCount}
            language={language}
            canUndo={editor.undoStack.length > 0 || hasVisibleCooking}
            canRedo={editor.redoStack.length > 0 && editor.cooking.length === 0}
            canCopy={editor.text.length > 0}
            copied={copied}
            meterBarsRef={meterBarsRef}
            footerProgressRef={footerProgressRef}
            onLanguageChange={handleLanguageChange}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onCopy={handleCopy}
            onClear={handleClear}
          />
        </section>
      </main>
    </div>
  );
}
