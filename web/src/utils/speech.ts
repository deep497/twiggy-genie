export interface VoiceCandidate {
  lang: string;
  name: string;
}

export function resolveSpeechLang(
  replyText: string,
  serverLang?: 'en-IN' | 'hi-IN',
): 'en-IN' | 'hi-IN' {
  if (/[\u0900-\u097F]/.test(replyText)) {
    return 'hi-IN';
  }
  return serverLang === 'hi-IN' ? 'hi-IN' : 'en-IN';
}

export function selectMatchingVoice<T extends VoiceCandidate>(
  voices: readonly T[],
  targetLang: 'en-IN' | 'hi-IN',
): T | undefined {
  const lowerTarget = targetLang.toLowerCase();
  const prefix = lowerTarget.split('-')[0]!;
  return (
    voices.find((v) => v.lang.toLowerCase() === lowerTarget) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(`${prefix}-`)) ??
    voices.find((v) => v.lang.toLowerCase() === prefix)
  );
}
