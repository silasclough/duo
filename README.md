# Duo
One Mac app for all your Claude and ChatGPT plans, plus local models from LM Studio and Ollama. It runs the official Claude Code and Codex tools, each account in its own sign-in folder.

- `npm start` runs it from source, `scripts/build-app.sh <folder>` builds and signs `Duo.app`.
- `npm test` tests the engine with stand-ins. `npx electron test/window.js shots` clicks through the window. `npx electron test/pictures.js shots` checks inline pictures, videos and folded steps. `node test/real-tools.js` and `node test/built-app.js <Duo.app>` check the real tools without using a plan.
- Data: `~/Library/Application Support/Duo` (accounts, chats, settings). Claude accounts share `~/.claude/projects`, `CLAUDE.md`, skills, agents and commands, so any of them can resume a chat in full. ChatGPT accounts get a written handoff.

`src/core`: `engine` runs chats, switching and helpers; `router` picks the account; `handoff` writes the catch-up; `usage` reads the meters; `local` talks to LM Studio and Ollama; `claude` and `codex` talk to the tools; `accounts` handles sign-in.

Pictures and videos (`src/core/media.js`, `src/ui/media.js`) show inside chats when a step returns or makes one, or a reply names one. Copies of returned pictures are kept in `media/<chat>` in the data folder and go to the Trash with the chat. Nothing is loaded from the web. `src/ui/steps.js` folds steps in a row into one line.

Dictation (`native/dictate.swift`, `src/core/dictation.js`, `src/ui/dictate.js`) runs on this Mac: Apple's recognition shows words live, then Parakeet corrects the passage. `scripts/setup-parakeet.sh` sets up Parakeet and the Kokoro voice and downloads their models; without it Duo uses Apple's alone. Needs macOS 26.

Voice mode (`native/voice.swift`, `src/core/voice.js`, `src/core/spoken.js`, `src/ui/voice.js`) uses the same recognition plus the Kokoro voice in `~/Library/Application Support/Duo/kokoro` (falls back to a Mac voice). `npx electron test/voice.js shots` holds whole spoken conversations with recorded speech.
