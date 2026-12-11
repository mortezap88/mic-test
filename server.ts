import "dotenv/config";
import express from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, Modality } from "@google/genai";
import type { LiveServerMessage } from "@google/genai";
import { WebSocketServer, WebSocket } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const LIVE_TRANSCRIBE_PATH = "/api/live-transcribe";
const LIVE_TRANSCRIBE_MODEL = "gemini-3.5-transcribe-live";
const MAX_AUDIO_BASE64_BYTES = 256 * 1024;
const MAX_PENDING_CHUNKS = 240;
const TRAILING_SILENCE_CHUNK_B64 = Buffer.alloc(1600 * 2).toString("base64"); // 100ms @ 16kHz 16-bit mono
const LANG_CODE_PATTERN = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

// Dedicated module-scope Live API client on v1beta per Gemini Live requirements.
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

interface TranscriptServerContent {
  interimInputTranscription?: { text?: string };
  inputTranscription?: { text?: string };
  turnComplete?: boolean;
  generationComplete?: boolean;
  modelTurn?: { parts?: Array<{ text?: string }> };
}

interface ClientAudioPayload {
  type?: string;
  data?: unknown;
}

interface LiveSessionHandle {
  sendRealtimeInput: (input: {
    audio?: { data: string; mimeType: string };
    audioStreamEnd?: boolean;
  }) => void;
  close: () => void;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function formatGeminiError(raw: unknown): string {
  const message =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : "Unable to reach the live transcription service.";

  const upper = message.toUpperCase();
  if (
    upper.includes("API_KEY_INVALID") ||
    upper.includes("PERMISSION_DENIED") ||
    upper.includes("UNAUTHENTICATED") ||
    upper.includes("403")
  ) {
    return "Your Gemini API key was rejected. Check or select a key in Settings > Secrets.";
  }
  if (upper.includes("RESOURCE_EXHAUSTED") || upper.includes("429")) {
    return "Transcription quota was reached. Wait a moment or select a billing-enabled key in Settings > Secrets.";
  }
  if (upper.includes("NOT_FOUND") || upper.includes("404")) {
    return "The live transcription model is currently unavailable for this endpoint.";
  }
  return message.length > 220 ? `${message.slice(0, 217)}...` : message;
}

function parseLanguageCodes(requestUrl: string | undefined): string[] {
  if (!requestUrl) return [];
  try {
    const parsed = new URL(requestUrl, "http://localhost");
    const lang = parsed.searchParams.get("lang")?.trim() ?? "";
    if (!lang || lang.toLowerCase() === "auto") return [];
    return LANG_CODE_PATTERN.test(lang) ? [lang] : [];
  } catch {
    return [];
  }
}

function attachLiveTranscriptionBridge(server: http.Server): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_AUDIO_BASE64_BYTES * 2 });

  server.on("upgrade", (request, socket, head) => {
    let pathname = "";
    try {
      pathname = new URL(request.url ?? "", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== LIVE_TRANSCRIBE_PATH) {
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  wss.on("connection", (clientWs, request) => {
    if (!process.env.GEMINI_API_KEY) {
      sendJson(clientWs, {
        type: "error",
        message: "Gemini API key is not configured. Add it in Settings > Secrets to transcribe live.",
      });
      clientWs.close(1011, "Missing API key");
      return;
    }

    const languageCodes = parseLanguageCodes(request.url);
    const queuedAudio: string[] = [];
    let pendingStreamEnd = false;
    let sawNativeTranscription = false;
    let closedByClient = false;
    let sessionRef: LiveSessionHandle | null = null;
    let reportedError = false;

    const closeGeminiSession = () => {
      const active = sessionRef;
      sessionRef = null;
      if (!active) return;
      try {
        active.close();
      } catch {
        // Ignore close races during teardown.
      }
    };

    const sendStreamEnd = (session: LiveSessionHandle) => {
      try {
        for (let i = 0; i < 8; i++) {
          session.sendRealtimeInput({
            audio: {
              data: TRAILING_SILENCE_CHUNK_B64,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        }
        session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore flush failures if upstream already closed.
      }
    };

    const forwardChunk = (session: LiveSessionHandle, base64Pcm: string) => {
      try {
        session.sendRealtimeInput({
          audio: {
            data: base64Pcm,
            mimeType: "audio/pcm;rate=16000",
          },
        });
      } catch (err) {
        if (!reportedError) {
          reportedError = true;
          sendJson(clientWs, { type: "error", message: formatGeminiError(err) });
        }
        clientWs.close(1011, "Upstream audio forward error");
      }
    };

    const sessionPromise = liveAi.live.connect({
      model: LIVE_TRANSCRIBE_MODEL,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes,
        },
      },
      callbacks: {
        onopen: () => {
          // Wait until live.connect resolves (setupComplete) before flushing audio.
        },
        onmessage: (message: LiveServerMessage) => {
          if (closedByClient) return;
          const content = message.serverContent as TranscriptServerContent | undefined;
          if (!content) return;

          const interimText = content.interimInputTranscription?.text;
          const finalText = content.inputTranscription?.text;

          if (typeof interimText === "string" && interimText.length > 0) {
            sawNativeTranscription = true;
            sendJson(clientWs, { type: "interim", text: interimText });
          }

          if (typeof finalText === "string" && finalText.length > 0) {
            sawNativeTranscription = true;
            sendJson(clientWs, { type: "transcript", text: finalText });
          } else if (!interimText && !sawNativeTranscription && Array.isArray(content.modelTurn?.parts)) {
            const fallbackText = content.modelTurn.parts
              .map((part) => (typeof part.text === "string" ? part.text : ""))
              .join("");
            if (fallbackText.length > 0) {
              sendJson(clientWs, { type: "transcript", text: fallbackText });
            }
          }

          if (content.generationComplete || content.turnComplete) {
            sendJson(clientWs, { type: "done" });
          }
        },
        onerror: (event: unknown) => {
          if (closedByClient) return;
          const detail =
            typeof event === "object" && event !== null && "message" in event
              ? (event as { message?: unknown }).message
              : event;
          reportedError = true;
          sendJson(clientWs, { type: "error", message: formatGeminiError(detail) });
        },
        onclose: (event: unknown) => {
          sessionRef = null;
          if (closedByClient) return;
          const closeInfo =
            typeof event === "object" && event !== null
              ? (event as { code?: number; reason?: string })
              : {};
          if (!reportedError && closeInfo.code && closeInfo.code !== 1000) {
            sendJson(clientWs, {
              type: "error",
              message: formatGeminiError(
                closeInfo.reason || `Live transcription closed unexpectedly (code ${closeInfo.code}).`,
              ),
            });
          }
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.close(1000, "Upstream closed");
          }
        },
      },
    }) as Promise<LiveSessionHandle>;

    sessionPromise
      .then((session) => {
        if (closedByClient || clientWs.readyState !== WebSocket.OPEN) {
          try {
            session.close();
          } catch {
            // Ignore close errors.
          }
          return;
        }
        sessionRef = session;
        sendJson(clientWs, { type: "ready" });
        while (queuedAudio.length > 0) {
          const next = queuedAudio.shift();
          if (next) forwardChunk(session, next);
        }
        if (pendingStreamEnd) {
          pendingStreamEnd = false;
          sendStreamEnd(session);
        }
      })
      .catch((err) => {
        if (closedByClient) return;
        reportedError = true;
        sendJson(clientWs, { type: "error", message: formatGeminiError(err) });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, "Failed to connect upstream");
        }
      });

    clientWs.on("message", (raw) => {
      let parsed: ClientAudioPayload;
      try {
        parsed = JSON.parse(raw.toString()) as ClientAudioPayload;
      } catch {
        return;
      }

      if (parsed.type === "audio" && typeof parsed.data === "string") {
        if (parsed.data.length === 0 || parsed.data.length > MAX_AUDIO_BASE64_BYTES) {
          return;
        }
        if (sessionRef) {
          forwardChunk(sessionRef, parsed.data);
        } else {
          if (queuedAudio.length >= MAX_PENDING_CHUNKS) {
            queuedAudio.shift();
          }
          queuedAudio.push(parsed.data);
        }
        return;
      }

      if (parsed.type === "audioStreamEnd") {
        if (sessionRef) {
          sendStreamEnd(sessionRef);
        } else {
          pendingStreamEnd = true;
        }
      }
    });

    clientWs.on("close", () => {
      closedByClient = true;
      queuedAudio.length = 0;
      closeGeminiSession();
    });

    clientWs.on("error", () => {
      closedByClient = true;
      queuedAudio.length = 0;
      closeGeminiSession();
    });
  });
}

async function startServer(): Promise<void> {
  const app = express();
  const server = http.createServer(app);

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      model: LIVE_TRANSCRIBE_MODEL,
      configured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  attachLiveTranscriptionBridge(server);

  const isProduction = process.env.NODE_ENV === "production";
  const distDir = path.resolve(__dirname, "dist");

  if (!isProduction || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Draftline server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start Draftline server:", err);
  process.exit(1);
});
