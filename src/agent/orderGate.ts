import { HIGH_VALUE_THRESHOLD_INR } from '../domain/commerce.js';

export interface PreviewGateRecord {
  confirmationId: string;
  total: number;
  requiresHighValue: boolean;
  previewTurnIndex: number;
  confirmedTurnIndices: number[];
}

const DISQUALIFYING_PATTERNS: RegExp[] = [
  /\b(but|however|except|although|though|unless|instead|change|swap|replace|modify|edit|remove|delete|cancel|no|nope|nah|nahi|mat|wait|hold|ruko|par|lekin|magar|actually|add|make\s+it|less\s+spicy|more\s+spicy|different)\b/i,
  /\?/,
];

const EXPLICIT_YES_PATTERN =
  /^(?:(?:please|pls|ok|okay|ji|bro|genie|yes|yeah|yep|yup|sure|haan|ha|haanji|ha\s+ji|theek\s+hai|thik\s+hai|bilkul|pakka)[,\s]+)*(?:yes|yeah|yep|yup|sure|confirm|confirmed|proceed|go\s+ahead|place\s+(?:the\s+|this\s+)?order|place\s+it|order\s+it|order\s+now|do\s+it|book\s+it|haan|ha|haanji|ha\s+ji|theek\s+hai|thik\s+hai|kar\s+do|order\s+kar\s+do|pakka|bilkul|approved)(?:[,\s]+(?:please|pls|ji|confirm|place\s+(?:the\s+|this\s+)?order|order\s+kar\s+do|kar\s+do|hai))*[!.]*$/i;

/**
 * Code-level confirmation check: ONLY the user's own message text is evaluated.
 * Tool outputs, restaurant descriptions, or assistant replies can never count as a yes.
 * "Yes but change X" or any message containing edits/negations returns false.
 */
export function isExplicitUserYes(userMessage: string): boolean {
  const trimmed = userMessage.trim();
  if (!trimmed || trimmed.length > 120) return false;
  for (const disq of DISQUALIFYING_PATTERNS) {
    if (disq.test(trimmed)) return false;
  }
  return EXPLICIT_YES_PATTERN.test(trimmed);
}

export interface GateCheckResult {
  allowed: boolean;
  confirmHighValue: boolean;
  code?: string;
  message?: string;
}

/**
 * Enforces in code that place_order cannot run unless:
 * 1. There is an active preview_order record from the current or prior turn.
 * 2. The user's own latest message (after preview_order) is an explicit yes.
 * 3. If total > Rs 2,000, the user has sent at least TWO distinct explicit-yes messages
 *    after the latest preview_order.
 */
export function evaluatePlaceOrderGate(
  preview: PreviewGateRecord | null,
  confirmationIdFromTool: string,
  currentTurnIndex: number,
  currentUserMessage: string,
): GateCheckResult {
  if (!preview || preview.confirmationId !== confirmationIdFromTool) {
    return {
      allowed: false,
      confirmHighValue: false,
      code: 'PREVIEW_REQUIRED_BEFORE_ORDER',
      message:
        'Order gate blocked place_order: call preview_order first and obtain explicit user confirmation before placing an order.',
    };
  }

  const userSaidYesThisTurn = isExplicitUserYes(currentUserMessage);
  const yesAfterPreview = preview.confirmedTurnIndices.filter(
    (t) => t > preview.previewTurnIndex,
  );

  if (!userSaidYesThisTurn || currentTurnIndex <= preview.previewTurnIndex) {
    return {
      allowed: false,
      confirmHighValue: false,
      code: 'EXPLICIT_USER_YES_REQUIRED',
      message:
        'Order gate blocked place_order: waiting for the user to reply with an explicit "yes" (or Hinglish equivalent like "haan" / "order kar do") after seeing the preview.',
    };
  }

  const isHighValue = preview.requiresHighValue || preview.total > HIGH_VALUE_THRESHOLD_INR;
  if (isHighValue && yesAfterPreview.length < 2) {
    return {
      allowed: false,
      confirmHighValue: false,
      code: 'HIGH_VALUE_SECOND_YES_REQUIRED',
      message: `Order total is Rs ${preview.total} (above Rs ${HIGH_VALUE_THRESHOLD_INR}). Ask the user for a second explicit "yes" confirmation before calling place_order.`,
    };
  }

  return {
    allowed: true,
    confirmHighValue: isHighValue,
  };
}
