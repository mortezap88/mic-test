import type { MouseEvent, RefObject } from "react";
import { Check, ChevronDown, Copy, Redo2, RotateCcw, Undo2 } from "lucide-react";
import type { LiveSessionStatus } from "../hooks/useLiveTranscription";

export const LANGUAGE_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "en-US", label: "English" },
  { value: "es-ES", label: "Spanish" },
  { value: "fr-FR", label: "French" },
  { value: "de-DE", label: "German" },
  { value: "it-IT", label: "Italian" },
  { value: "pt-BR", label: "Portuguese" },
  { value: "ja-JP", label: "Japanese" },
  { value: "ko-KR", label: "Korean" },
  { value: "zh-CN", label: "Chinese" },
  { value: "ar-SA", label: "Arabic" },
  { value: "hi-IN", label: "Hindi" },
  { value: "fa-IR", label: "Persian" },
] as const;

interface NotepadFooterProps {
  status: LiveSessionStatus;
  micJustAuthorized: boolean;
  isFocused: boolean;
  hasPending: boolean;
  isInsertingMidText: boolean;
  remainingSecondsText: string | null;
  justFinalized: boolean;
  wordCount: number;
  language: string;
  canUndo: boolean;
  canRedo: boolean;
  canCopy: boolean;
  copied: boolean;
  meterBarsRef: RefObject<HTMLSpanElement[]>;
  footerProgressRef: RefObject<HTMLSpanElement | null>;
  onLanguageChange: (language: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onCopy: () => void;
  onClear: () => void;
}

const keepFocus = (event: MouseEvent<HTMLButtonElement>) => {
  event.preventDefault();
};

export function NotepadFooter({
  status,
  micJustAuthorized,
  isFocused,
  hasPending,
  isInsertingMidText,
  remainingSecondsText,
  justFinalized,
  wordCount,
  language,
  canUndo,
  canRedo,
  canCopy,
  copied,
  meterBarsRef,
  footerProgressRef,
  onLanguageChange,
  onUndo,
  onRedo,
  onCopy,
  onClear,
}: NotepadFooterProps) {
  const isListening = status === "listening";
  const isConnecting = status === "connecting";
  const isFlushing = status === "flushing";
  const wordLabel = `${wordCount} ${wordCount === 1 ? "word" : "words"}`;
  const activeLanguageLabel =
    LANGUAGE_OPTIONS.find((option) => option.value === language)?.label ?? "Auto";

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[#ECEEF2] px-5 py-3 sm:px-8">
      {/* Left: real-time listening / release-to-finalize state in quiet unboxed prose */}
      <div className="flex min-w-0 items-center gap-3 text-[13px] text-[#5B6472]">
        {isListening && (
          <span
            aria-hidden="true"
            className="inline-flex h-4 items-center gap-[2.5px] shrink-0"
          >
            {[0, 1, 2, 3].map((idx) => (
              <span
                key={idx}
                ref={(node) => {
                  if (node) meterBarsRef.current[idx] = node;
                }}
                className="block h-3.5 w-[2px] rounded-full bg-[#2563EB] origin-center transition-transform duration-75 will-change-transform"
                style={{ transform: "scaleY(0.24)" }}
              />
            ))}
          </span>
        )}

        {(isConnecting || isFlushing) && (
          <span
            aria-hidden="true"
            className="live-stream-dot inline-block h-2 w-2 rounded-full bg-[#2563EB] shrink-0"
          />
        )}

        <div className="flex min-w-0 items-center gap-2 whitespace-nowrap truncate" aria-live="polite">
          {isConnecting ? (
            <span className="text-[#1D4ED8] font-medium">Starting microphone…</span>
          ) : isListening ? (
            <>
              <span className="text-[#1D4ED8] font-medium">
                {isInsertingMidText ? "Listening at caret" : "Listening"}
              </span>
              <span aria-hidden="true" className="text-[#C5CBD4]">
                ·
              </span>
              <span className="hidden sm:inline text-[#667085]">Release Space to reveal</span>
              <span className="sm:hidden tabular-nums text-[#667085]">{wordLabel}</span>
            </>
          ) : hasPending ? (
            <>
              <span className="text-[#1D4ED8] font-medium">
                {!isFlushing && remainingSecondsText ? (
                  <>
                    Finalizing in{" "}
                    <span className="font-mono tabular-nums">{remainingSecondsText}s</span>
                  </>
                ) : (
                  "Finishing…"
                )}
              </span>
              <span
                aria-hidden="true"
                className="hidden sm:inline-block h-[2px] w-14 overflow-hidden rounded-full bg-[#2563EB]/16 shrink-0"
              >
                <span
                  ref={footerProgressRef}
                  className="block h-full w-full origin-left bg-[#2563EB] will-change-transform"
                  style={{ transform: "scaleX(0)" }}
                />
              </span>
            </>
          ) : isFlushing ? (
            <span className="text-[#1D4ED8] font-medium">Finishing…</span>
          ) : micJustAuthorized ? (
            <span className="text-[#1D4ED8] font-medium">Mic ready · Hold Space to speak</span>
          ) : justFinalized ? (
            <>
              <span className="text-[#1D4ED8] font-medium">Finalized</span>
              {wordCount > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#C5CBD4]">
                    ·
                  </span>
                  <span className="tabular-nums text-[#667085]">{wordLabel}</span>
                </>
              )}
            </>
          ) : (
            <>
              <span>{isFocused ? "Hold Space to transcribe" : "Click inside or hold Space to transcribe"}</span>
              {wordCount > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#C5CBD4]">
                    ·
                  </span>
                  <span className="tabular-nums text-[#667085]">{wordLabel}</span>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Right: understated notepad actions that preserve typing focus on click */}
      <div className="flex w-full sm:w-auto items-center justify-between sm:justify-end gap-1 sm:gap-1.5 shrink-0">
        {isListening && (
          <span className="hidden md:inline mr-2 text-[13px] tabular-nums text-[#667085] whitespace-nowrap shrink-0">
            {wordLabel}
          </span>
        )}

        <div className="relative inline-flex h-10 sm:h-9 items-center gap-1 rounded-lg px-2 text-[13px] text-[#4B5563] hover:bg-[#F2F4F7] hover:text-[#111318] focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[#2563EB] transition-colors">
          <span className="whitespace-nowrap">{activeLanguageLabel}</span>
          <ChevronDown className="h-3.5 w-3.5 text-[#667085] shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <label className="sr-only" htmlFor="transcription-language">
            Transcription language
          </label>
          <select
            id="transcription-language"
            aria-label="Transcription language"
            value={language}
            onChange={(event) => onLanguageChange(event.target.value)}
            className="absolute inset-0 h-full w-full opacity-0 cursor-pointer"
          >
            {LANGUAGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5">
          <span aria-hidden="true" className="hidden sm:inline-block mx-1 h-4 w-px bg-[#E5E7EB]" />

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo edit"
          title="Undo"
          className="inline-flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-[#4B5563] hover:bg-[#F2F4F7] hover:text-[#111318] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563EB] transition-colors cursor-pointer"
        >
          <Undo2 className="h-4 w-4" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="Redo edit"
          title="Redo"
          className="inline-flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg text-[#4B5563] hover:bg-[#F2F4F7] hover:text-[#111318] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563EB] transition-colors cursor-pointer"
        >
          <Redo2 className="h-4 w-4" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onCopy}
          disabled={!canCopy}
          aria-label={copied ? "Transcript copied" : "Copy note"}
          className="inline-flex h-10 sm:h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-[#374151] hover:bg-[#F2F4F7] hover:text-[#111318] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563EB] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-[#1D4ED8]" strokeWidth={2} />
              <span className="text-[#1D4ED8]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Copy</span>
            </>
          )}
        </button>

        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={onClear}
          disabled={!canCopy}
          aria-label="Clear note"
          className="inline-flex h-10 sm:h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-[#5B6472] hover:bg-[#F2F4F7] hover:text-[#111318] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563EB] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span className="hidden sm:inline">Clear</span>
        </button>
        </div>
      </div>
    </div>
  );
}
