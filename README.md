# Nexuss Design Prototype

A standalone, editable high-fidelity replica of the Nexuss **internal (authenticated)** app UI, built for redesign experiments. It ports the real components from the parent repo nearly verbatim (same Tailwind classNames and design tokens) and swaps the backend for mock data.

## Run

```bash
npm install
npm run dev        # http://localhost:5174
```

Other scripts:
- `npm run build` — typecheck + production build
- `npm run preview` — preview production build
- `npm run typecheck` — TypeScript type checking only
- `npm run api` — start mock API server (if needed)

## Stack

- **Framework**: Vite 6 + React 19 + TypeScript
- **Styling**: Tailwind CSS 3 (design tokens from `src/styles/globals.css` + `tailwind.config.js`)
- **State**: Zustand (multiple stores in `src/store/`)
- **Markdown**: react-markdown + remark-gfm + react-syntax-highlighter
- **Font**: Inter
- **Logo**: `public/nexuss-logo.png`
- **Theme**: Dark by default; light theme via Preferences tab

## Project Structure

```
src/
├── App.tsx                    # Root component, hydration, providers
├── main.tsx                   # Entry point
├── components/                # UI components
│   ├── admin/                 # Admin-specific components
│   ├── icons.tsx              # SVG icon components
│   ├── Sidebar.tsx            # Main sidebar with navigation
│   ├── SidebarNavigation.tsx  # Sidebar nav items
│   ├── ChatPage.tsx           # Main chat workspace
│   ├── ChatComposer.tsx       # Message input + attachments + model selector
│   ├── ChatHeader.tsx         # Chat header with actions
│   ├── MessageList.tsx        # Message rendering with markdown
│   ├── Settings.tsx           # Settings modal (all tabs)
│   ├── SettingsContent.tsx    # Settings tab content
│   ├── ModelsSettings.tsx     # Model/provider configuration
│   ├── AccountPanel.tsx       # Account settings
│   ├── UsageDashboard.tsx     # Usage statistics
│   ├── WorkspacePanel.tsx     # Terminal workspace panel
│   ├── TerminalConnectionScreen.tsx
│   ├── TerminalConnectCard.tsx
│   ├── ScreenSharePanel.tsx
│   ├── UserProfile.tsx
│   ├── RecentChats.tsx
│   ├── ChatItem.tsx
│   ├── RenameModal.tsx
│   ├── DeleteModal.tsx
│   ├── DeleteAccountModal.tsx
│   ├── Modal.tsx              # Base modal component
│   └── OpenCodeNav.tsx
├── store/                     # Zustand stores
│   ├── index.ts               # Store exports
│   ├── chatStore.ts           # Chat state, messages, streaming
│   ├── localModelStore.ts     # Local Ollama models
│   ├── viewStore.ts           # UI state (sidebar, modals, etc.)
│   ├── useAuthStore.ts        # Auth state
│   └── usageStore.ts          # Usage tracking
├── services/                  # Business logic & mock APIs
│   ├── api.ts                 # API client (mock)
│   ├── apiKeys.ts             # API key management
│   ├── account.ts             # Account operations
│   ├── accountData.ts         # Account data mock
│   ├── modelCatalogue.ts      # Model catalog
│   ├── localModels.ts         # Local model operations
│   ├── localModelSelection.ts # Local model selection logic
│   └── ollamaSetup.ts         # Ollama detection & setup
├── workspace/                 # Terminal workspace
│   ├── terminalConnection.ts  # Terminal connection logic
│   └── store.ts               # Workspace state
├── types/                     # TypeScript types
│   ├── index.ts
│   ├── chat.ts
│   ├── chats.ts
│   ├── providers.ts
│   ├── localModels.ts
│   ├── usage.ts
│   └── admin.ts
├── utils/                     # Utilities
│   ├── index.ts
│   ├── format.ts
│   ├── escapeGuard.ts
│   ├── errorHandler.ts
│   ├── reasoning.ts
│   ├── providerLabels.ts
│   └── localPerf.ts
├── data/
│   └── mockData.ts            # Seed data for all mocks
├── styles/
│   └── globals.css            # Design tokens, CSS variables
├── server/                    # Mock API server (optional)
│   ├── api.ts
│   ├── store.ts
│   ├── errors.ts
│   └── audit-logger.ts
└── export/
    └── NexussUIReplica.tsx    # Exportable replica component
```

## What's Included

### Core Features
- **Sidebar**: Search, New chat, Recents, Settings, Log out, workspace/user footer
- **Chat Workspace**: Markdown messages with syntax highlighting, code blocks, copy/regenerate actions, streaming simulation
- **Composer**: Attachment menu, model selector (hosted + local Ollama sections), keyboard-aware layout
- **Settings Modal** (all tabs):
  - Preferences (theme, density, etc.)
  - Account (+ delete-account modal)
  - API Keys (add/remove/test)
  - Models (provider/model pickers, local providers)
  - Usage (dashboard with charts)
- **Local AI Setup**: Ollama detection states (detected / no models / not installed / not running), model pull simulation
- **Terminal Workspace Panel**: Connection states + terminal connection screen
- **Modals**: Rename chat, delete chat, delete account
- **States**: Empty chat, streaming, signed-out card (after Log out)
- **Responsive**: Mobile drawer sidebar, stacked settings, mobile model picker

### Mocks (No Backend)

| Area | Mock Implementation |
| --- | --- |
| Chat | `src/store/chatStore.ts` — seeded conversations, simulated token streaming (26 ms/tick), canned replies |
| Local Models | `src/store/localModelStore.ts` — one connected Ollama provider + 3 discovered models, simulated pull progress |
| Ollama Detection | `src/services/ollamaSetup.ts` — `MOCK_DETECTION_STATE` |
| Terminal | `src/workspace/terminalConnection.ts` — `MOCK_CONNECT_OUTCOME` |
| API Keys / Account / Usage | `src/services/{apiKeys,account,accountData}.ts`, `src/data/mockData.ts` |

Hydration of persisted-looking state (local providers, chats) happens in effects in `src/App.tsx`.

## Not Reproduced

- **Agent staging / command execution** inside the terminal panel — `src/components/WorkspacePanel.tsx` is a simplified port (header, status, connection screen, file search only)
- **Landing, marketing, and auth screens** (login/register/onboarding) — out of scope; Log out shows a minimal signed-out card instead
- **Backend/API calls and real API keys** — everything is local mock data; nothing leaves the browser
- Real screen-sharing, real Ollama/terminal connectivity, persistence between reloads (state is in-memory)

## Verification & Testing

- **Screenshots**: `scripts/shots.mjs` (Playwright) captures 22 screenshots — desktop 1440×900 and mobile 390×844 — into `scripts/shots/`
- **Typecheck**: `npm run typecheck` passes
- **Build**: `npm run build` passes

Run screenshots:
```bash
npm run dev        # start dev server in one terminal
npx playwright install  # first time only
node scripts/shots.mjs   # in another terminal
```

## Extending & Customizing

### Adding New Mock Data
Edit `src/data/mockData.ts` and corresponding store files.

### Adding New Settings Tabs
1. Add tab to `SettingsContent.tsx`
2. Create component in `components/`
3. Add state to relevant store if needed

### Modifying Design Tokens
Edit `src/styles/globals.css` (CSS variables) and `tailwind.config.js`.

### Adding New Model Providers
1. Update `src/types/providers.ts`
2. Add to `src/services/modelCatalogue.ts`
3. Update `ModelsSettings.tsx` UI

### Working with the Replica Export
`src/export/NexussUIReplica.tsx` exports a self-contained replica component for embedding.

## Deployment

This is a prototype for design experiments. For production use:
1. Replace all mock services with real API calls
2. Add authentication (currently uses `useAuthStore` with mock user)
3. Add persistence (localStorage, IndexedDB, or backend)
4. Configure environment variables for API endpoints
5. Run `npm run build` and deploy `dist/` folder

## Scripts Reference

| Script | Command | Purpose |
| --- | --- | --- |
| `dev` | `node scripts/dev.mjs` | Start Vite dev server |
| `api` | `tsx src/server/index.ts` | Start mock API server |
| `build` | `tsc -b && vite build` | Typecheck + production build |
| `preview` | `vite preview` | Preview production build |
| `typecheck` | `tsc -b --pretty false` | TypeScript checking only |

## License

Internal prototype — not for external distribution.