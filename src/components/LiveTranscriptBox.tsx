import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { LiveSessionStatus } from "../hooks/useLiveTranscription";
import {
  getDocumentRuns,
  type MultiUtteranceEditorState,
  type TextSelection,
} from "../lib/transcriptEditor";

interface LineUnderlineRect {
  left: number;
  top: number;
  width: number;
}

interface UtteranceUnderlineGroup {
  id: number;
  rects: LineUnderlineRect[];
}

interface CaretCoords {
  left: number;
  top: number;
  height: number;
}

interface LiveTranscriptBoxProps {
  editor: MultiUtteranceEditorState;
  status: LiveSessionStatus;
  isFocused: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  underlineBarsMapRef: RefObject<Map<number, HTMLSpanElement[]>>;
  underlineWidthsMapRef: RefObject<Map<number, number[]>>;
  onFocus: () => void;
  onBlur: () => void;
  onChange: (nextText: string, selection: TextSelection) => void;
  onSelectionChange: (selection: TextSelection) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}

function renderWithCaretMarker(
  text: string,
  caretOffset: number | null,
  markerRef: RefObject<HTMLSpanElement | null>,
) {
  if (caretOffset === null || caretOffset < 0 || caretOffset > text.length) {
    return text;
  }
  return (
    <>
      {text.slice(0, caretOffset)}
      <span
        ref={markerRef}
        className="inline-block w-0 h-[1.15em] align-[-0.16em]"
        aria-hidden="true"
      />
      {text.slice(caretOffset)}
    </>
  );
}

export function LiveTranscriptBox({
  editor,
  status,
  isFocused,
  textareaRef,
  underlineBarsMapRef,
  underlineWidthsMapRef,
  onFocus,
  onBlur,
  onChange,
  onSelectionChange,
  onKeyDown,
}: LiveTranscriptBoxProps) {
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const cookingSpanRefs = useRef<Map<number, HTMLSpanElement>>(new Map());
  const caretMarkerRef = useRef<HTMLSpanElement | null>(null);
  const latestTextRef = useRef(editor.text);
  latestTextRef.current = editor.text;
  const lastDomSelectionRef = useRef<{ text: string; start: number; end: number } | null>(null);

  const [mirrorBox, setMirrorBox] = useState<{ width: number; left: number } | null>(null);
  const [underlineGroups, setUnderlineGroups] = useState<UtteranceUnderlineGroup[]>([]);
  const [caretCoords, setCaretCoords] = useState<CaretCoords | null>(null);

  const runs = getDocumentRuns(editor);
  const hasVisibleCooking = editor.cooking.some((span) => span.spokenText.length > 0);
  const isLive = isFocused && (status === "listening" || status === "connecting");
  const isCollapsedCaret = editor.selection.start === editor.selection.end;

  // Only push selection into the native textarea for programmatic edits (dictation splices, undo/redo)
  // so React never interferes with active pointer drag-selection or backward selection direction.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || document.activeElement !== el) return;
    const fromDom = lastDomSelectionRef.current;
    if (
      fromDom &&
      fromDom.text === editor.text &&
      fromDom.start === editor.selection.start &&
      fromDom.end === editor.selection.end
    ) {
      return;
    }
    if (el.selectionStart !== editor.selection.start || el.selectionEnd !== editor.selection.end) {
      el.setSelectionRange(editor.selection.start, editor.selection.end, el.selectionDirection);
    }
  }, [editor.text, editor.selection.start, editor.selection.end, textareaRef]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const syncBox = () => {
      const nextWidth = el.clientWidth;
      const nextLeft = el.clientLeft;
      setMirrorBox((prev) =>
        prev && prev.width === nextWidth && prev.left === nextLeft
          ? prev
          : { width: nextWidth, left: nextLeft },
      );
      if (mirrorRef.current) {
        mirrorRef.current.style.transform =
          el.scrollTop !== 0 ? `translate3d(0, ${-el.scrollTop}px, 0)` : "";
      }
    };
    syncBox();

    const observer = new ResizeObserver(syncBox);
    observer.observe(el);
    return () => observer.disconnect();
  }, [textareaRef]);

  const cookingSignature = editor.cooking
    .map((span) => `${span.id}:${span.start}:${span.rawLength}`)
    .join("|");

  const measureGeometry = useCallback(() => {
    const mirror = mirrorRef.current;
    if (!mirror) return;
    const mirrorRect = mirror.getBoundingClientRect();

    const groups: UtteranceUnderlineGroup[] = [];
    for (const [id, spanEl] of cookingSpanRefs.current.entries()) {
      const rawRects = Array.from(spanEl.getClientRects()).filter((r) => r.width > 0.5);
      const merged: LineUnderlineRect[] = [];
      for (const rect of rawRects) {
        const left = rect.left - mirrorRect.left;
        const top = rect.bottom - mirrorRect.top + 1;
        const width = rect.width;
        const prev = merged[merged.length - 1];
        if (prev && Math.abs(prev.top - top) < 6) {
          const right = Math.max(prev.left + prev.width, left + width);
          prev.left = Math.min(prev.left, left);
          prev.width = right - prev.left;
        } else {
          merged.push({ left, top, width });
        }
      }
      if (merged.length > 0) {
        groups.push({ id, rects: merged });
      }
    }
    setUnderlineGroups((prev) => (prev.length === 0 && groups.length === 0 ? prev : groups));

    const marker = caretMarkerRef.current;
    if (marker && isLive && isCollapsedCaret) {
      const rect = marker.getBoundingClientRect();
      setCaretCoords({
        left: rect.left - mirrorRect.left,
        top: rect.top - mirrorRect.top,
        height: Math.max(20, rect.height),
      });
    } else {
      setCaretCoords((prev) => (prev === null ? prev : null));
    }
  }, [isLive, isCollapsedCaret]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el) {
      if (mirrorRef.current) {
        mirrorRef.current.style.transform =
          el.scrollTop !== 0 ? `translate3d(0, ${-el.scrollTop}px, 0)` : "";
      }
      setMirrorBox((prev) =>
        prev && prev.width === el.clientWidth && prev.left === el.clientLeft
          ? prev
          : { width: el.clientWidth, left: el.clientLeft },
      );
    }
    measureGeometry();
  }, [measureGeometry, mirrorBox, editor.text, editor.selection.start, editor.selection.end, cookingSignature, textareaRef]);

  useEffect(() => {
    if (!document.fonts?.ready) return;
    let active = true;
    document.fonts.ready.then(() => {
      if (active) measureGeometry();
    });
    return () => {
      active = false;
    };
  }, [measureGeometry]);

  // Keep per-utterance bar maps pruned to currently mounted underline groups.
  const activeIds = new Set(underlineGroups.map((group) => group.id));
  for (const key of underlineBarsMapRef.current.keys()) {
    if (!activeIds.has(key)) underlineBarsMapRef.current.delete(key);
  }
  for (const key of underlineWidthsMapRef.current.keys()) {
    if (!activeIds.has(key)) underlineWidthsMapRef.current.delete(key);
  }
  for (const group of underlineGroups) {
    const existingBars = underlineBarsMapRef.current.get(group.id) ?? [];
    existingBars.length = group.rects.length;
    underlineBarsMapRef.current.set(group.id, existingBars);
    underlineWidthsMapRef.current.set(
      group.id,
      group.rects.map((rect) => rect.width),
    );
  }

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    lastDomSelectionRef.current = { text: el.value, start, end };
    if (el.clientWidth !== mirrorBox?.width || el.clientLeft !== mirrorBox?.left) {
      setMirrorBox({ width: el.clientWidth, left: el.clientLeft });
    }
    if (mirrorRef.current) {
      mirrorRef.current.style.transform =
        el.scrollTop !== 0 ? `translate3d(0, ${-el.scrollTop}px, 0)` : "";
    }
    onChange(el.value, { start, end });
  };

  const syncSelectionFromDom = useCallback(() => {
    const el = textareaRef.current;
    if (!el || document.activeElement !== el) return;
    // Skip stale DOM selection events firing before React commits a background cooking update.
    if (el.value !== latestTextRef.current) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    lastDomSelectionRef.current = { text: el.value, start, end };
    onSelectionChange({ start, end });
  }, [onSelectionChange, textareaRef]);

  useEffect(() => {
    document.addEventListener("selectionchange", syncSelectionFromDom);
    return () => {
      document.removeEventListener("selectionchange", syncSelectionFromDom);
    };
  }, [syncSelectionFromDom]);

  let caretPlaced = false;
  const claimCaretOffset = (runStart: number, runLength: number, isLast: boolean): number | null => {
    if (!isLive || !isCollapsedCaret || caretPlaced) return null;
    const pos = editor.selection.start;
    if (pos >= runStart && (pos < runStart + runLength || (pos === runStart + runLength && (isLast || runLength === 0)))) {
      caretPlaced = true;
      return pos - runStart;
    }
    if (isLast && pos >= runStart) {
      caretPlaced = true;
      return Math.min(runLength, pos - runStart);
    }
    return null;
  };

  return (
    <div
      className="relative flex flex-1 min-h-0 overflow-hidden"
      data-testid="notepad-stage"
      data-pending={hasVisibleCooking ? "true" : "false"}
      data-cooking-count={String(editor.cooking.length)}
      data-live={isLive ? "true" : "false"}
    >
      {/* Pixel-locked visual ink layer */}
      <div
        ref={mirrorRef}
        aria-hidden="true"
        dir="auto"
        className="editor-prose-metrics pointer-events-none select-none absolute top-0 px-6 py-7 sm:px-14 sm:py-12 text-[19px] sm:text-[21px] leading-[1.78] text-[#111318]"
        style={{
          left: mirrorBox !== null ? `${mirrorBox.left}px` : "0px",
          width: mirrorBox !== null ? `${mirrorBox.width}px` : "100%",
        }}
      >
        {runs.map((run, idx) => {
          const isLast = idx === runs.length - 1;
          if (run.kind === "cooking") {
            const committedOffset = claimCaretOffset(
              run.start,
              run.committedText.length,
              isLast && run.interimText.length === 0,
            );
            const interimOffset = claimCaretOffset(
              run.start + run.committedText.length,
              run.interimText.length,
              isLast,
            );
            return (
              <span
                key={run.key}
                ref={(node) => {
                  if (node) {
                    cookingSpanRefs.current.set(run.id, node);
                  } else {
                    cookingSpanRefs.current.delete(run.id);
                  }
                }}
                data-testid="pending-segment"
                data-cooking-id={String(run.id)}
                className="pending-phrase-wash text-[#163B9E]"
              >
                {run.committedText && (
                  <span>{renderWithCaretMarker(run.committedText, committedOffset, caretMarkerRef)}</span>
                )}
                {run.interimText && (
                  <span
                    key={`interim-${run.interimText.length}`}
                    className="interim-token-fade text-[#1D4ED8]"
                  >
                    {renderWithCaretMarker(run.interimText, interimOffset, caretMarkerRef)}
                  </span>
                )}
              </span>
            );
          }

          const offset = claimCaretOffset(run.start, run.text.length, isLast);
          if (run.kind === "settled") {
            return (
              <span
                key={run.key}
                data-testid="settled-segment"
                className="settled-phrase-flash"
              >
                {renderWithCaretMarker(run.text, offset, caretMarkerRef)}
              </span>
            );
          }

          return <span key={run.key}>{renderWithCaretMarker(run.text, offset, caretMarkerRef)}</span>;
        })}
        {"\u200b"}

        {/* Independent 2-second settling underline anchored beneath each cooking phrase */}
        {underlineGroups.map((group) =>
          group.rects.map((rect, index) => (
            <span
              key={`${group.id}-${index}`}
              data-testid="pending-underline"
              data-cooking-id={String(group.id)}
              className="pointer-events-none absolute block h-[2px] rounded-full bg-[#2563EB]/16 overflow-hidden"
              style={{
                left: `${rect.left}px`,
                top: `${rect.top}px`,
                width: `${rect.width}px`,
              }}
            >
              <span
                ref={(node) => {
                  const list = underlineBarsMapRef.current.get(group.id) ?? [];
                  if (node) {
                    list[index] = node;
                    underlineBarsMapRef.current.set(group.id, list);
                  }
                }}
                className="block h-full w-full origin-left bg-[#2563EB] will-change-transform"
                style={{ transform: "scaleX(0)" }}
              />
            </span>
          )),
        )}

        {/* Soft gliding cobalt beam hugging the live caret while holding Space */}
        {isLive && isCollapsedCaret && caretCoords && (
          <span
            data-testid="live-caret-beam"
            className="live-caret-beam pointer-events-none absolute top-0 left-0 w-[2px] rounded-full bg-[#2563EB] will-change-transform"
            style={{
              height: `${caretCoords.height}px`,
              transform: `translate3d(${caretCoords.left}px, ${caretCoords.top}px, 0)`,
            }}
          />
        )}
      </div>

      {/* Real native editable notepad textarea pinned to 100% of the stage so the entire area is scrollable and selectable */}
      <textarea
        ref={textareaRef}
        aria-label="Live transcription notepad"
        dir="auto"
        value={editor.text}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={handleChange}
        onSelect={syncSelectionFromDom}
        onClick={syncSelectionFromDom}
        onKeyUp={syncSelectionFromDom}
        onKeyDown={onKeyDown}
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          if (mirrorRef.current) {
            mirrorRef.current.style.transform = top !== 0 ? `translate3d(0, ${-top}px, 0)` : "";
          }
        }}
        spellCheck
        placeholder="Type here, or hold Space to speak live…"
        className={`editor-prose-metrics editor-textarea absolute inset-0 z-10 h-full w-full resize-none overflow-y-auto bg-transparent px-6 py-7 sm:px-14 sm:py-12 text-[19px] sm:text-[21px] leading-[1.78] focus:outline-none ${
          isLive && isCollapsedCaret ? "caret-transparent" : "caret-[#111318]"
        }`}
      />
    </div>
  );
}
