export type ReplyLanguageMode = 'english' | 'hinglish' | 'hindi';

const DEVANAGARI_RE = /[\u0900-\u097F]/;

const HINGLISH_MARKERS_RE =
  /\b(haan|haanji|ha\s+ji|nahi|nahin|kar\s+do|kardo|karo|chahiye|chahie|bina|teekha|tikha|meetha|mitha|sasta|jaldi|kitna|kitne|batao|dikhao|bhai|yaar|acha|accha|theek|thik|pakka|bilkul|mein|ke\s+andar|kuch|khana|hata|hatao|lagao|bhej|bhejo|mangao|manga|rakho|badlo|kam\s+kar|zyada)\b/i;

/**
 * Detects the language of the user's latest message.
 * Defaults strictly to 'english' unless Hindi (Devanagari) or Hinglish markers appear.
 */
export function detectMessageLanguage(message: string): ReplyLanguageMode {
  const text = message.trim();
  if (!text) return 'english';
  if (DEVANAGARI_RE.test(text)) return 'hindi';
  if (HINGLISH_MARKERS_RE.test(text)) return 'hinglish';
  return 'english';
}

export function getSpeechLangTag(replyText: string, mode: ReplyLanguageMode): 'en-IN' | 'hi-IN' {
  if (mode === 'hindi' || DEVANAGARI_RE.test(replyText)) {
    return 'hi-IN';
  }
  return 'en-IN';
}
