export interface CoachingSpeechOptions {
  selectedVoice: string;
  volume: number;
}

/** One feedback cycle owns every delay and utterance it creates. */
export function createCoachingCycle(ownerIsCurrent: () => boolean) {
  let cancelled = false;
  const timers = new Map<ReturnType<typeof setTimeout>, (current: boolean) => void>();
  let ownedSpeech: { synthesis: SpeechSynthesis; utterance: SpeechSynthesisUtterance } | null = null;

  const isCurrent = () => !cancelled && ownerIsCurrent();

  const stopSpeech = () => {
    const speech = ownedSpeech;
    if (!speech) return;
    // Drop ownership BEFORE cancel: some browsers synchronously dispatch onerror.
    ownedSpeech = null;
    speech.utterance.onend = null;
    speech.utterance.onerror = null;
    // Web Speech has no utterance-specific cancellation. Only call its global
    // cancel while OUR utterance is queued/speaking (not after end/error). If
    // another producer interleaves speech, the browser may also cancel theirs;
    // selective cancellation would require all producers to share a coordinator.
    try { speech.synthesis.cancel(); } catch { /* Speech is optional. */ }
  };

  return {
    isCurrent,
    wait(milliseconds: number): Promise<boolean> {
      if (!isCurrent()) return Promise.resolve(false);
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          resolve(isCurrent());
        }, milliseconds);
        timers.set(timer, resolve);
      });
    },
    stopSpeech,
    speak(message: string, options: CoachingSpeechOptions) {
      if (!isCurrent() || options.volume <= 0 || typeof window === "undefined" ||
          typeof SpeechSynthesisUtterance === "undefined") return;
      const synthesis = window.speechSynthesis;
      if (!synthesis || typeof synthesis.speak !== "function") return;
      stopSpeech();
      if (!isCurrent()) return;
      try {
        const utterance = new SpeechSynthesisUtterance(message);
        utterance.rate = 0.95;
        utterance.pitch = 1.0;
        utterance.volume = Math.min(1, Math.max(0, options.volume));
        const voices = synthesis.getVoices();
        const voice = voices.find(candidate => candidate.name === options.selectedVoice) ||
          voices.find(candidate => candidate.lang.startsWith("en"));
        if (voice) utterance.voice = voice;
        const speech = { synthesis, utterance };
        const finish = () => {
          // Only release this exact local utterance: late cancelled callbacks
          // cannot touch a newer one. Release even after canonical stop, so an
          // end/error before passive cleanup cannot leave phantom ownership
          // that would cancel a later unrelated speaker. No state/callback work.
          if (ownedSpeech !== speech) return;
          ownedSpeech = null;
          utterance.onend = null;
          utterance.onerror = null;
        };
        utterance.onend = finish;
        utterance.onerror = finish;
        if (!isCurrent()) return;
        ownedSpeech = speech; // Queued/speaking until this utterance ends/errors.
        synthesis.speak(utterance);
      } catch {
        // Missing voices, blocked audio, and failed synthesis must not break UI.
        if (ownedSpeech) {
          ownedSpeech.utterance.onend = null;
          ownedSpeech.utterance.onerror = null;
          ownedSpeech = null;
        }
      }
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      timers.forEach((resolve, timer) => {
        clearTimeout(timer);
        resolve(false); // Settle awaits as well as clearing their timer handles.
      });
      timers.clear();
      stopSpeech();
    },
  };
}
