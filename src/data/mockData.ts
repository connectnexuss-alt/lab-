import type { Chat, Message, UsageSummary, ProviderSummary } from "@/types";

/**
 * Mock data for the Nexuss design prototype.
 * Nothing here talks to a backend — every screen is fed from these fixtures.
 */

const now = Date.now();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MOCK_USER = {
  uid: "mock-uid-001",
  email: "arjun@nexuss.in",
  displayName: "Arjun Mehta"
};

export const MOCK_WORKSPACE_NAME = "nexuss-app";

export const initialChats: Chat[] = [];

function msg(
  chatId: string,
  id: string,
  role: Message["role"],
  content: string,
  timestamp: number
): Message {
  return { id, chatId, role, content, timestamp };
}

export const initialMessages: Record<string, Message[]> = {};

const usageProviders: ProviderSummary[] = [
  {
    provider: "groq",
    requests: 412,
    inputTokens: 186_400,
    outputTokens: 94_120,
    totalTokens: 280_520,
    avgResponseTime: 820,
    models: {
      "openai/gpt-oss-120b": {
        requests: 301,
        inputTokens: 131_000,
        outputTokens: 66_400,
        totalTokens: 197_400,
        avgResponseTime: 760
      },
      "openai/gpt-oss-20b": {
        requests: 111,
        inputTokens: 55_400,
        outputTokens: 27_720,
        totalTokens: 83_120,
        avgResponseTime: 980
      }
    }
  },
  {
    provider: "gemini",
    requests: 168,
    inputTokens: 71_900,
    outputTokens: 39_240,
    totalTokens: 111_140,
    avgResponseTime: 1_140,
    models: {
      "gemini-3.6-flash": {
        requests: 168,
        inputTokens: 71_900,
        outputTokens: 39_240,
        totalTokens: 111_140,
        avgResponseTime: 1_140
      }
    }
  },
  {
    provider: "local",
    requests: 37,
    inputTokens: 18_300,
    outputTokens: 9_860,
    totalTokens: 28_160,
    avgResponseTime: 2_410,
    models: {
      "meta-llama/llama-3.2-3b-instruct": {
        requests: 37,
        inputTokens: 18_300,
        outputTokens: 9_860,
        totalTokens: 28_160,
        avgResponseTime: 2_410
      }
    }
  }
];

export const MOCK_USAGE_SUMMARY: UsageSummary = {
  providers: usageProviders,
  totalRequests: usageProviders.reduce((n, p) => n + p.requests, 0),
  totalTokens: usageProviders.reduce((n, p) => n + p.totalTokens, 0)
};

export const MOCK_ACCOUNT_INFO = {
  email: MOCK_USER.email,
  name: MOCK_USER.displayName,
  created_at: now - 118 * DAY
};

/**
 * Canned assistant replies used to simulate streaming in the prototype.
 */
export const MOCK_REPLIES: string[] = [
  `Here's a clean way to think about it.

### Steps

1. Keep the provider and model selection in one place.
2. Validate the combination before sending the request.
3. Fall back only on \`429\` or \`5xx\`, never on a user cancellation.

\`\`\`ts
const ladder = ["groq", "gemini", "openrouter"] as const;

for (const provider of ladder) {
  const res = await send(provider, payload);
  if (res.ok) return res;
  if (res.status !== 429 && res.status < 500) throw new Error(res.statusText);
}
\`\`\`

That keeps the happy path fast and makes failures predictable.`,
  `Short answer: yes, but keep the state shallow.

| Option | Cost | Notes |
| --- | --- | --- |
| One store slice | Low | Best for most chat UIs |
| Context per message | High | Re-renders every row |
| External cache | Medium | Good for cross-tab sync |

**Recommendation:** one slice for the thread, memoised rows, and a streaming id to isolate the row that is still writing.`,
  `I'd structure it like this:

\`\`\`tsx
export function ModelSelector({ provider, model }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button onClick={() => setOpen((v) => !v)}>{label}</button>
      {open && <Listbox onPick={setModel} />}
    </div>
  );
}
\`\`\`

- Close on outside click and on \`Escape\`.
- Keep the trigger label truncated to one line.
- Mark the selected row with a check icon so state is obvious at a glance.`
];