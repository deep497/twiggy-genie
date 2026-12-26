import type {
  CartView,
  OrderPreview,
  OrderView,
  Profile,
  ToolTraceEntry,
  User,
  UsualRecommendation,
  WeatherSuggestion,
} from './types';

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      (data as { error?: { message?: string } })?.error?.message ??
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export async function streamChatTurn(
  token: string,
  payload: { sessionId?: string; message: string },
  handlers: {
    onToken: (text: string) => void;
    onToolStart: (entry: ToolTraceEntry) => void;
    onToolResult: (entry: ToolTraceEntry) => void;
    onCart: (cart: CartView) => void;
    onPreview: (preview: OrderPreview) => void;
    onOrder: (order: OrderView) => void;
    onDone: (data: {
      sessionId: string;
      reply: string;
      replyLanguage?: 'en-IN' | 'hi-IN';
      toolTrace: ToolTraceEntry[];
      cart: CartView | null;
      preview: OrderPreview | null;
      order: OrderView | null;
      quotaExhausted?: boolean;
    }) => void;
    onError: (message: string) => void;
  },
): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok || !res.body) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error?.message ?? `Chat failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    if (eventName === 'token') {
      handlers.onToken((parsed as { text: string }).text ?? '');
    } else if (eventName === 'tool_start') {
      handlers.onToolStart({ ...(parsed as ToolTraceEntry), pending: true });
    } else if (eventName === 'tool_result') {
      handlers.onToolResult({ ...(parsed as ToolTraceEntry), pending: false });
    } else if (eventName === 'cart') {
      handlers.onCart(parsed as CartView);
    } else if (eventName === 'preview') {
      handlers.onPreview(parsed as OrderPreview);
    } else if (eventName === 'order') {
      handlers.onOrder(parsed as OrderView);
    } else if (eventName === 'done') {
      handlers.onDone(
        parsed as {
          sessionId: string;
          reply: string;
          replyLanguage?: 'en-IN' | 'hi-IN';
          toolTrace: ToolTraceEntry[];
          cart: CartView | null;
          preview: OrderPreview | null;
          order: OrderView | null;
          quotaExhausted?: boolean;
        },
      );
    } else if (eventName === 'error') {
      handlers.onError((parsed as { message?: string }).message ?? 'Agent error');
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      if (part.trim()) dispatchBlock(part);
    }
  }
  if (buffer.trim()) dispatchBlock(buffer);
}

export function subscribeOrderStream(
  token: string,
  orderId: string,
  onOrder: (order: OrderView) => void,
): () => void {
  const es = new EventSource(
    `/api/orders/${encodeURIComponent(orderId)}/stream?token=${encodeURIComponent(token)}`,
  );
  es.addEventListener('status', (ev) => {
    try {
      const order = JSON.parse((ev as MessageEvent<string>).data) as OrderView;
      onOrder(order);
    } catch {
      // ignore malformed frame
    }
  });
  es.onerror = () => {
    // EventSource retries automatically unless terminal state closes it
  };
  return () => es.close();
}

export type AuthSessionResponse = {
  token: string;
  user: User;
  profile: Profile;
};

export type RecommendationsResponse = {
  meal_period: string;
  usuals: UsualRecommendation[];
  weather?: WeatherSuggestion;
};
