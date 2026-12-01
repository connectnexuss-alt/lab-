import { create } from "zustand";
import type { Chat, Message, ProviderType, ChatState } from "@/types";
import { generateTitle } from "@/utils/providerLabels";
import { MOCK_REPLIES, MOCK_USER } from "@/data/mockData";
import { useUsageStore } from "@/store/usageStore";
import { apiGet, apiSend } from "@/opencode/api";

/**
 * Chat store using OpenCode session integration.
 * Sessions are created and managed through the OpenCode backend.
 */

interface OpenCodeSession {
  id: string;
  title: string;
  directory: string;
  agent?: string;
  model?: string;
  createdAt: number;
  updatedAt: number;
}

interface OpenCodeMessage {
  kind: "user" | "assistant" | "tool" | "reasoning" | "step" | "error" | "system";
  id: string;
  messageID: string;
  text?: string;
  tool?: string;
  toolState?: string;
  toolInput?: unknown;
  toolOutput?: unknown;
  error?: string;
  at: number;
}

function mapOpenCodeMessage(m: OpenCodeMessage): Message {
  let role: Message["role"] = "user";
  if (m.kind === "assistant") role = "assistant";
  else if (m.kind === "tool") role = "user";
  else if (m.kind === "error") role = "assistant";
  else if (m.kind === "system") role = "assistant";

  return {
    id: m.id,
    chatId: m.messageID,
    role,
    content: m.text ?? m.error ?? "",
    timestamp: m.at
  };
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function applyTheme(theme: string): void {
  if (typeof window === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    window.localStorage.setItem("theme", theme);
  } catch {
    /* storage unavailable — theme still applies for this session */
  }
}

interface ChatStore extends ChatState {
  theme: string;
  reset: (clearStorage?: boolean) => void;
  sendMessageStream: (content: string, image?: string) => Promise<void>;
  stopGeneration: () => void;
  createNewChat: () => Promise<Chat>;
  renameChat: (id: string, title: string) => Promise<void>;
  deleteChat: (id: string) => Promise<void>;
  loadChat: (id: string) => Promise<void>;
  setProvider: (provider: ProviderType) => void;
  setModel: (model: string) => void;
  setTheme: (theme: string) => Promise<void>;
  clearError: () => void;
  hydrate: () => Promise<void>;
  searchChats: (query: string) => Promise<Chat[]>;
  editMessageAndRegenerate: (
    messageId: string,
    newContent: string,
    image?: string
  ) => Promise<void>;
  regenerateResponse: (messageId: string, image?: string) => Promise<void>;
}

let streamTimer: number | null = null;
let streamAbort = false;

function stopTimer(): void {
  if (streamTimer !== null) {
    window.clearInterval(streamTimer);
    streamTimer = null;
  }
}

function pickReply(seed: number): string {
  return MOCK_REPLIES[Math.abs(seed) % MOCK_REPLIES.length];
}

export const useChatStore = create<ChatStore>((set, get) => ({
  currentChat: null,
  chats: [],
  messages: [],
  provider: "groq",
  model: "openai/gpt-oss-120b",
  loading: false,
  isStreaming: false,
  streamingMessageId: null,
  error: null,
  fallbackNotice: null,
  theme: "dark",

  hydrate: async () => {
    if (get().chats.length > 0) return;

    let theme = "dark";
    try {
      theme = window.localStorage.getItem("theme") ?? "dark";
    } catch {
      /* ignore */
    }
    applyTheme(theme);

    // Load real sessions from OpenCode
    try {
      const data = await apiGet<{ sessions: OpenCodeSession[]; count: number }>("/api/sessions");
      const sessions = data.sessions ?? [];
      const chats: Chat[] = sessions.map((s) => ({
        id: s.id,
        userId: MOCK_USER.uid,
        title: s.title || "New chat",
        provider: "groq", // default provider for now
        createdAt: s.createdAt,
        updatedAt: s.updatedAt
      }));
      set({ chats, theme, currentChat: chats[0] ?? null, messages: [] });
      if (chats[0]) {
        await get().loadChat(chats[0].id);
      }
    } catch (e) {
      console.error("Failed to load sessions from OpenCode:", e);
      set({ chats: [], theme, currentChat: null, messages: [] });
    }
  },

  reset: (clearStorage) => {
    stopTimer();
    if (clearStorage) {
      try {
        window.localStorage.removeItem("theme");
      } catch {
        /* ignore */
      }
    }
    set({
      currentChat: null,
      chats: [],
      messages: [],
      loading: false,
      isStreaming: false,
      streamingMessageId: null,
      error: null
    });
  },

  createNewChat: async () => {
    const state = get();
    const directory = state.provider === "local" ? "" : "auto"; // The backend will use the selected project directory

    try {
      const res = await apiSend<{ session: OpenCodeSession }>("/api/sessions", "POST", {
        directory: undefined, // Uses current project directory from server state
        title: "New chat",
        agent: state.provider === "local" ? undefined : "build",
        model: state.model
      });

      const session = res.session;
      const chat: Chat = {
        id: session.id,
        userId: MOCK_USER.uid,
        title: session.title || "New chat",
        provider: state.provider,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt
      };

      set((s) => ({ chats: [chat, ...s.chats], currentChat: chat, messages: [] }));
      return chat;
    } catch (e) {
      const err = e as Error;
      set({ error: `Failed to create session: ${err.message}` });
      throw e;
    }
  },

  loadChat: async (id) => {
    set({ loading: true, error: null });
    try {
      const data = await apiGet<{ session: OpenCodeSession; messages: OpenCodeMessage[] }>(`/api/sessions/${id}?history=1`);
      const messages = (data.messages ?? []).map(mapOpenCodeMessage);
      const chat = get().chats.find((c) => c.id === id);
      if (chat) {
        set({ currentChat: chat, messages, loading: false });
      } else {
        // Session exists in OpenCode but not in local list, add it
        const session = data.session;
        const newChat: Chat = {
          id: session.id,
          userId: MOCK_USER.uid,
          title: session.title || "New chat",
          provider: get().provider,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt
        };
        set({ chats: [newChat, ...get().chats], currentChat: newChat, messages, loading: false });
      }
    } catch (e) {
      const err = e as Error;
      set({ error: `Failed to load session: ${err.message}`, loading: false });
    }
  },

  renameChat: async (id, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    try {
      await apiSend(`/api/sessions/${id}`, "PATCH", { title: trimmed });
      const updatedAt = Date.now();
      set((state) => ({
        chats: state.chats.map((c) => (c.id === id ? { ...c, title: trimmed, updatedAt } : c)),
        currentChat:
          state.currentChat?.id === id
            ? { ...state.currentChat, title: trimmed, updatedAt }
            : state.currentChat
      }));
    } catch (e) {
      const err = e as Error;
      set({ error: `Failed to rename: ${err.message}` });
    }
  },

  deleteChat: async (id) => {
    try {
      await apiSend(`/api/sessions/${id}`, "DELETE");
      stopTimer();
      const wasCurrent = get().currentChat?.id === id;
      set((state) => ({
        chats: state.chats.filter((c) => c.id !== id),
        currentChat: wasCurrent ? null : state.currentChat,
        messages: wasCurrent ? [] : state.messages,
        isStreaming: wasCurrent ? false : state.isStreaming,
        loading: wasCurrent ? false : state.loading,
        streamingMessageId: wasCurrent ? null : state.streamingMessageId,
        error: null
      }));
    } catch (e) {
      const err = e as Error;
      set({ error: `Failed to delete: ${err.message}` });
    }
  },

  searchChats: async (query) => {
    const q = query.toLowerCase().trim();
    const chats = get().chats;
    if (!q) return chats;
    return chats.filter((c) => c.title.toLowerCase().includes(q));
  },

  setProvider: (provider) => {
    const defaults: Record<string, string> = {
      groq: "openai/gpt-oss-120b",
      gemini: "gemini-3.6-flash",
      openrouter: "openai/gpt-oss-120b:free"
    };
    set({ provider, model: provider === "local" ? get().model : (defaults[provider] ?? "") });
  },

  setModel: (model) => set({ model }),

  setTheme: async (theme) => {
    applyTheme(theme);
    set({ theme });
  },

  clearError: () => set({ error: null }),

  sendMessageStream: async (content) => {
    const text = content.trim();
    if (!text) return;
    const state = get();
    if (state.loading || state.isStreaming) return;

    // Validation error state: chatting locally with no model selected.
    if (state.provider === "local" && !state.model) {
      set({
        error:
          "No local model selected. Open Settings → Models and connect a local provider first."
      });
      return;
    }

    let chat = state.currentChat;
    if (!chat) chat = await get().createNewChat();

    const userMsg: Message = {
      id: newId(),
      chatId: chat.id,
      role: "user",
      content: text,
      timestamp: Date.now()
    };
    const isFirstMessage = get().messages.length === 0;

    set((s) => ({
      messages: [...s.messages, userMsg],
      loading: true,
      error: null,
      fallbackNotice: null
    }));

    if (isFirstMessage) {
      const title = generateTitle(text);
      get().renameChat(chat.id, title);
    }

    // Send to OpenCode session
    try {
      await apiSend(`/api/sessions/${chat.id}/prompt`, "POST", {
        text,
        agent: state.provider === "local" ? undefined : "build",
        model: state.model,
        async: true
      });
    } catch (e) {
      const err = e as Error;
      set({ error: `Failed to send message: ${err.message}`, loading: false });
      return;
    }

    streamReply(set, get, chat.id, text);
  },

  stopGeneration: () => {
    streamAbort = true;
    stopTimer();
    set({ loading: false, isStreaming: false, streamingMessageId: null });
  },

  regenerateResponse: async (messageId) => {
    const state = get();
    if (state.loading || state.isStreaming) return;
    const index = state.messages.findIndex((m) => m.id === messageId);
    if (index === -1) return;
    // Truncate to the user message that produced this reply, then re-ask.
    const prior = state.messages.slice(0, index);
    const lastUser = [...prior].reverse().find((m) => m.role === "user");
    const kept = prior;
    const chatId = state.currentChat?.id;
    if (!chatId || !lastUser) return;

    set({ messages: kept, loading: true, error: null });
    streamReply(set, get, chatId, lastUser.content);
  },

  editMessageAndRegenerate: async (messageId, newContent) => {
    const state = get();
    if (state.loading || state.isStreaming) return;
    const index = state.messages.findIndex((m) => m.id === messageId);
    if (index === -1) return;
    const chatId = state.currentChat?.id;
    if (!chatId) return;

    const edited: Message = { ...state.messages[index], content: newContent, timestamp: Date.now() };
    const kept = state.messages.slice(0, index + 1).map((m) => (m.id === messageId ? edited : m));
    set({ messages: kept, loading: true, error: null });
    streamReply(set, get, chatId, newContent);
  }
}));

type SetFn = (partial: Partial<ChatStore>) => void;
type GetFn = () => ChatStore;

/** Simulates a streamed assistant reply with realistic timing. */
function streamReply(set: SetFn, get: GetFn, chatId: string, prompt: string): void {
  streamAbort = false;
  const provider = get().provider;
  const model = get().model;
  const full = pickReply(prompt.length + model.length);
  const assistantId = newId();
  const startedAt = Date.now();

  const pushAssistant = (content: string) => {
    const msg: Message = {
      id: assistantId,
      chatId,
      role: "assistant",
      content,
      timestamp: Date.now()
    };
    set({
      messages: [...get().messages.filter((m) => m.id !== assistantId), msg],
      streamingMessageId: assistantId,
      isStreaming: true,
      loading: false
    });
  };

  let cursor = 0;
  let buffer = "";
  let firstChunk = false;

  streamTimer = window.setInterval(() => {
    if (streamAbort) return;

    if (!firstChunk) {
      firstChunk = true;
      pushAssistant("");
      return;
    }

    // Stream ~2-6 characters per tick for a natural typing feel.
    const step = 2 + Math.floor(Math.random() * 5);
    buffer = full.slice(0, Math.min(full.length, cursor + step));
    cursor += step;
    pushAssistant(buffer);

    if (cursor >= full.length) {
      stopTimer();
      const duration = Date.now() - startedAt;
      set({ isStreaming: false, streamingMessageId: null, loading: false });
      const tokens = Math.round(full.length / 4);
      void useUsageStore.getState().recordUsage({
        provider,
        model,
        inputTokens: Math.round(prompt.length / 4),
        outputTokens: tokens,
        totalTokens: Math.round(prompt.length / 4) + tokens,
        responseTime: duration,
        success: true
      });
    }
  }, 26);
}