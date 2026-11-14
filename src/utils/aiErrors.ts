export interface ParsedGeminiError {
  httpStatus: number;
  code: 'QUOTA_EXCEEDED' | 'AUTH_ERROR' | 'MODEL_ERROR' | 'SERVER_ERROR';
  userMessage: string;
  retryAfterSeconds?: number;
}

function parseRetrySeconds(text: string): number | undefined {
  // Matches e.g. "58m30.84955922s" or "42s" or "1h5m"
  const match = text.match(/(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
  if (!match) return undefined;
  const hours = Number(match[1] || 0);
  const mins = Number(match[2] || 0);
  const secs = Math.ceil(Number(match[3] || 0));
  const total = hours * 3600 + mins * 60 + secs;
  return total > 0 ? total : undefined;
}

export function parseGeminiApiError(error: unknown): ParsedGeminiError {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : JSON.stringify(error ?? '');

  let innerCode: number | undefined;
  let innerStatus: string | undefined;
  let innerMessage = raw;

  try {
    const parsed = JSON.parse(raw) as {
      error?: { code?: number; status?: string; message?: string };
      code?: number;
      status?: string;
      message?: string;
    };
    const errObj = parsed.error ?? parsed;
    if (typeof errObj.code === 'number') innerCode = errObj.code;
    if (typeof errObj.status === 'string') innerStatus = errObj.status;
    if (typeof errObj.message === 'string') innerMessage = errObj.message;
  } catch {
    // raw is plain text, not JSON
  }

  const combined = `${innerStatus ?? ''} ${innerMessage} ${raw}`;
  const isQuota =
    innerCode === 429 ||
    innerStatus === 'RESOURCE_EXHAUSTED' ||
    /RESOURCE_EXHAUSTED|quota exceeded|rate.?limit|429/i.test(combined);

  if (isQuota) {
    const retryAfterSeconds = parseRetrySeconds(combined);
    return {
      httpStatus: 429,
      code: 'QUOTA_EXCEEDED',
      retryAfterSeconds,
      userMessage:
        'Gemini API free-tier quota reached. Switched to Local mode — Quick Shape Scan, Smart Select, cleanup, and MP4 export remain active. Add a billing-enabled API key in Settings > Secrets to resume AI Assist.',
    };
  }

  const isAuth =
    innerCode === 400 ||
    innerCode === 401 ||
    innerCode === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED|not configured/i.test(combined);

  if (isAuth) {
    return {
      httpStatus: innerCode && innerCode >= 400 && innerCode < 500 ? innerCode : 403,
      code: 'AUTH_ERROR',
      userMessage:
        'Gemini API key is missing or unauthorized. Check Settings > Secrets, or continue in Local mode.',
    };
  }

  if (innerCode === 404 || /NOT_FOUND/i.test(combined)) {
    return {
      httpStatus: 404,
      code: 'MODEL_ERROR',
      userMessage: 'Requested Gemini model is unavailable. Try again or switch to Local mode.',
    };
  }

  // Strip noisy JSON wrappers if any remained
  const cleanLine = innerMessage.split('\n')[0]?.trim() || 'AI request failed.';
  return {
    httpStatus: 500,
    code: 'SERVER_ERROR',
    userMessage: cleanLine.slice(0, 220),
  };
}
