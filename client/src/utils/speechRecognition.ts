export interface BrowserSpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence?: number;
}

export interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionAlternative | undefined;
}

export interface BrowserSpeechRecognitionResultList {
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionResult | undefined;
}

export interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: BrowserSpeechRecognitionResultList;
}

export interface BrowserSpeechRecognitionErrorEvent {
  readonly error: string;
  readonly message?: string;
}

export interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type BrowserSpeechRecognitionConstructor =
  new () => BrowserSpeechRecognition;

export interface SpeechWindowLike {
  SpeechRecognition?: BrowserSpeechRecognitionConstructor;
  webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
}

export interface ExtractedSpeechTranscript {
  finalTranscript: string;
  interimTranscript: string;
  combinedTranscript: string;
  hasFinal: boolean;
}

export function getSpeechRecognitionConstructor(
  win: SpeechWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as SpeechWindowLike)
    : undefined,
): BrowserSpeechRecognitionConstructor | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(
  win?: SpeechWindowLike,
): boolean {
  return getSpeechRecognitionConstructor(win) !== null;
}

export function extractSpeechTranscript(
  results: BrowserSpeechRecognitionResultList,
): ExtractedSpeechTranscript {
  const finalParts: string[] = [];
  const interimParts: string[] = [];

  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (!result) continue;
    const transcript = result[0]?.transcript?.trim();
    if (!transcript) continue;
    if (result.isFinal) {
      finalParts.push(transcript);
    } else {
      interimParts.push(transcript);
    }
  }

  const finalTranscript = finalParts.join(" ").trim();
  const interimTranscript = interimParts.join(" ").trim();
  const combinedTranscript = [finalTranscript, interimTranscript]
    .filter(Boolean)
    .join(" ")
    .trim();

  return {
    finalTranscript,
    interimTranscript,
    combinedTranscript,
    hasFinal: finalTranscript.length > 0,
  };
}

export function formatSpeechErrorMessage(errorCode: string): string {
  switch (errorCode) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone access was blocked. Allow microphone permissions or type your command below.";
    case "audio-capture":
      return "No microphone was detected. Connect a microphone or type your command below.";
    case "no-speech":
      return "No speech was detected. Try speaking again or type your command.";
    case "network":
      return "Voice recognition requires a network connection. You can still type your command below.";
    case "aborted":
      return "";
    default:
      return "Voice input could not complete. Please try again or type your command below.";
  }
}

export function shouldRemountRouteForEntities(
  pathname: string,
  mutatedEntities: readonly string[],
): boolean {
  if (mutatedEntities.length === 0) return false;
  const set = new Set(mutatedEntities);

  if (pathname.startsWith("/habits")) {
    return set.has("habits");
  }
  if (pathname.startsWith("/notes")) {
    return set.has("notes") || set.has("tasks") || set.has("categories");
  }
  if (pathname.startsWith("/schedule")) {
    return set.has("tasks") || set.has("focus");
  }
  if (pathname.startsWith("/settings")) {
    return set.has("categories") || set.has("tags");
  }
  if (pathname.startsWith("/automations")) {
    return set.has("habits") || set.has("tasks") || set.has("focus");
  }
  // /dashboard and /tasks refresh in-place via notifyTasksChanged/notifyCategoriesChanged,
  // and /focus syncs live via SSE without remounting WebGL.
  return false;
}
