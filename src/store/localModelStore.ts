import { create } from "zustand";
import {
  LocalProvider,
  LocalModel,
  LocalProviderType,
  normalizeEndpoint
} from "@/types/localModels";
import {
  testLocalEndpoint,
  type DiscoveredLocalModelDetailed,
  type LocalEndpointTestResult
} from "@/services/localModels";

/**
 * Mock local-model store. Mirrors the shape of the real Nexuss store so the
 * Models settings screen and the composer's model picker behave identically,
 * but everything lives in memory only.
 */

export interface LocalModelState {
  providers: LocalProvider[];
  models: LocalModel[];
  hydrated: boolean;
  activeProviderId: string | null;
  selectedModelId: string | null;

  hydrate: () => Promise<void>;
  addProvider: (input: {
    name: string;
    providerType: LocalProviderType;
    endpoint: string;
    apiKey?: string;
  }) => Promise<LocalProvider>;
  updateProvider: (
    id: string,
    patch: Partial<Pick<LocalProvider, "name" | "endpoint" | "apiKey" | "enabled" | "providerType">>
  ) => Promise<void>;
  removeProvider: (id: string) => Promise<void>;
  addModel: (providerId: string, modelId: string, displayName?: string) => Promise<LocalModel>;
  removeModel: (id: string) => Promise<void>;
  getProviderForModel: (modelId: string) => LocalProvider | undefined;
  testEndpoint: (endpoint: string, type: LocalProviderType, apiKey?: string) => Promise<LocalEndpointTestResult>;
  setActiveProviderId: (id: string | null) => void;
  setSelectedModel: (modelId: string | null) => void;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const useLocalModelStore = create<LocalModelState>((set, get) => ({
  providers: [],
  models: [],
  hydrated: false,
  activeProviderId: null,
  selectedModelId: null,

  hydrate: async () => {
    if (get().hydrated) return;
    set({
      hydrated: true
    });
  },

  addProvider: async ({ name, providerType, endpoint, apiKey }) => {
    const now = Date.now();
    const provider: LocalProvider = {
      id: newId(),
      userId: "mock-uid-001",
      name,
      providerType,
      endpoint: normalizeEndpoint(endpoint, providerType),
      apiKey,
      enabled: true,
      createdAt: now,
      updatedAt: now
    };
    set((s) => ({ providers: [...s.providers, provider] }));
    return provider;
  },

  updateProvider: async (id, patch) => {
    set((s) => ({
      providers: s.providers.map((p) =>
        p.id === id ? { ...p, ...patch, updatedAt: Date.now() } : p
      )
    }));
  },

  removeProvider: async (id) => {
    set((s) => ({
      providers: s.providers.filter((p) => p.id !== id),
      models: s.models.filter((m) => m.providerId !== id),
      activeProviderId: s.activeProviderId === id ? null : s.activeProviderId
    }));
  },

  addModel: async (providerId, modelId, displayName) => {
    const now = Date.now();
    const existing = get().models.find(
      (m) => m.providerId === providerId && m.modelId === modelId
    );
    if (existing) return existing;
    const model: LocalModel = {
      id: newId(),
      userId: "mock-uid-001",
      providerId,
      modelId,
      displayName: displayName || modelId,
      enabled: true,
      createdAt: now,
      updatedAt: now
    };
    set((s) => ({ models: [...s.models, model] }));
    return model;
  },

  removeModel: async (id) => {
    set((s) => ({ models: s.models.filter((m) => m.id !== id) }));
  },

  getProviderForModel: (modelId) => {
    const state = get();
    const model = state.models.find((m) => m.modelId === modelId);
    if (!model) return undefined;
    return state.providers.find((p) => p.id === model.providerId);
  },

  testEndpoint: async (endpoint, type, apiKey) => testLocalEndpoint(endpoint, type, apiKey),

  setActiveProviderId: (id) => set({ activeProviderId: id }),
  setSelectedModel: (modelId) => set({ selectedModelId: modelId })
}));