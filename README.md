<p align="center">
  <img src="assets/lemlio.svg" width="112" alt="Lemlio folded-page logo" />
</p>

<h1 align="center">Lemlio</h1>

<p align="center">
  A desktop app for LaTeX: your projects, the PDF beside the source, and Codex or Claude when you want help.<br />
  Your files stay on your computer. Backups go to your own Dropbox.
</p>

<p align="center">
  <a href="https://github.com/samanjoy2/lemlio/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/samanjoy2/lemlio?style=flat-square&amp;color=0a84ff&amp;label=release" /></a>
  <a href="https://github.com/samanjoy2/lemlio/releases/latest"><img alt="Download for Windows" src="https://img.shields.io/badge/download-Windows-0a84ff?style=flat-square" /></a>
  <a href="https://github.com/samanjoy2/lemlio/releases/latest"><img alt="Download for macOS" src="https://img.shields.io/badge/download-macOS-0a84ff?style=flat-square&amp;logo=apple" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-273e43?style=flat-square" /></a>
</p>

<p align="center">
  <a href="#download"><strong>Download</strong></a>
  · <a href="#what-you-can-do">Features</a>
  · <a href="#screenshots">Screenshots</a>
  · <a href="#ai-assistant">AI assistant</a>
  · <a href="#backup-with-dropbox">Backup</a>
  · <a href="#privacy">Privacy</a>
  · <a href="#build-from-source">Build from source</a>
</p>

![Lemlio home screen in the dark theme, with a year of activity boxes, backup status and project covers](assets/screenshots/projects-dark.png)

## Download

Get the newest version from the [latest release](https://github.com/samanjoy2/lemlio/releases/latest). Under **Assets**, choose the file for your computer:

| Your computer | File |
| --- | --- |
| Windows (64-bit) | `Lemlio_<version>_x64-setup.exe` |
| Mac with an Apple chip (M series, or MacBook Neo) | `Lemlio_<version>_AppleSilicon.dmg` |
| Mac with an Intel processor | `Lemlio_<version>_Intel.dmg` |

Not sure which Mac you have? Open **Apple menu → About This Mac**. "Chip: Apple …" means Apple Silicon; "Processor: Intel …" means Intel.

- **Windows:** run the installer. It is not signed yet, so Windows may say the publisher is unknown.
- **Mac:** open the DMG and drag Lemlio into Applications. The app is not notarized by Apple, so macOS may block the first launch. Allow it in **System Settings → Privacy & Security**.

A compiler (Tectonic) and the Latin Modern fonts are included, so you can write and compile without installing LaTeX. Tectonic may download packages the first time a document needs them.

### Updating

From version 1.7.0, Lemlio looks for a new release shortly after it starts and every six hours, and shows a small card when there is one. Nothing is downloaded until you ask. In older versions, use **Settings → About** or download the new version from this page.

Close Lemlio, then run the new installer over the old one, or replace the app in Applications on a Mac. Your projects and settings stay.

## What you can do

| | |
| --- | --- |
| **See your work** | A year of activity boxes, like the graph on GitHub: lines changed each day by you and by the AI, plus your streak and most active projects. Save it as an animated picture without project names. |
| **Write beside your PDF** | LaTeX editor, document outline and a PDF reader with search, links, text selection and page thumbnails. Double-click a word in the PDF to jump to its source. |
| **Get help from Codex or Claude** | Chat about your project, add pictures, and see how many lines each edit added and removed. The assistant can compile the document and look at the resulting pages. |
| **Compile your way** | Tectonic is built in. With MiKTeX or TeX Live installed, choose pdfLaTeX, XeLaTeX or LuaLaTeX for each project. Compile automatically or by hand. |
| **Keep projects in order** | PDF covers, search, stars, an archive, and collections you name yourself. Clone projects, or start from the official ACL and IEEE templates. |
| **Edit related versions together** | Put several CVs or paper versions in a project group and ask for one change across all of them, then review every difference. |
| **Move projects in and out** | Import and export ZIP files with figures and bibliography, or open any folder. |
| **Write with others** | Live editing with coloured cursors, hosted from either person's computer. It also works offline. |
| **Back up and sync** | Connect Dropbox once to back up projects and keep several computers up to date. |
| **Make it yours** | Light and dark themes, eight accent colours, editor colour themes and text size. |

## Screenshots

### Editor and PDF

![Dark editor with the LaTeX source on the left and the compiled PDF on the right](assets/screenshots/editor-dark.png)

### AI chat

![Dark chat where the assistant edited two files, with the lines added and removed for each](assets/screenshots/chat-dark.png)

<details>
<summary><strong>Light theme</strong></summary>

![Home screen in the light theme](assets/screenshots/projects-light.png)

![Editor and PDF in the light theme](assets/screenshots/editor-light.png)

</details>

The screenshots show the 1.8.0 interface with invented documents, activity and chat replies.

## Getting started

1. Open Lemlio. The setup window can be closed and opened again later; everything in it is optional.
2. Choose **New project**, **Open folder** or **Import ZIP**.
3. Edit the source. The PDF updates by itself, or press **Recompile** in manual mode.

| Settings | What is there |
| --- | --- |
| **General** and **Appearance** | Light or dark, accent colour, editor colours and text size |
| **Assistant** | Codex or Claude, sign-in and default model |
| **Compiler** | Tectonic or your own MiKTeX / TeX Live, and automatic compiling |
| **Tools** | Extra Python tools the assistant may use. Each one is off until you turn it on |
| **Backup** | Dropbox, restoring projects and freeing up space |
| **Voice** | Dictating chat messages |
| **About** | Your version and updates |

## AI assistant

The assistant is optional. Lemlio uses the Codex or Claude program on your computer, with your own account and its usage limits. No subscription is included.

| Assistant | Install | Sign in | Default model |
| --- | --- | --- | --- |
| **Codex** (OpenAI) | `npm install -g @openai/codex` | With ChatGPT | GPT-6 Luna |
| **Claude** (Anthropic) | `npm install -g @anthropic-ai/claude-code` | `claude auth login`, or the button in Settings | Claude Haiku |

Both commands need [Node.js](https://nodejs.org). Choose the assistant in **Settings → Assistant**, and another model in the chat whenever you like.

- **Permissions:** the assistant asks before running commands that need your approval.
- **Pictures:** use the image button, paste, or drop up to four pictures per message.
- **Capture & Ask:** press Ctrl+X (⌘X on a Mac) and select part of the PDF to ask about it.
- **Copying:** select any text in the chat, or use the copy buttons.
- **Undo:** earlier versions of your files are kept in the project's **History**.

<details>
<summary><strong>Voice input</strong></summary>

- **Windows:** the microphone in the chat uses Windows speech recognition. It needs an installed speech language and microphone permission.
- **Mac:** use the macOS Dictation shortcut in the chat box.
- **Both:** [Handy](https://github.com/cjpais/Handy) is an optional app that recognises speech on your own computer. Install it with a speech model, then choose it in **Settings → Voice**.

Dictated text goes into the chat box for you to check. It is sent only when you press Send.

</details>

<details>
<summary><strong>Project groups</strong></summary>

Create a group on the home screen, choose 2 to 20 projects and open its workspace. Write one request and choose **Update all versions**. The assistant edits each project while keeping their differences. **Review changes** then shows the text before and after for every project.

Each run saves a checkpoint first, so you can go back through **History**. Groups are stored on this computer.

</details>

## Compilers and fonts

Choose a compiler for each project in the PDF toolbar. The choice is saved in `lemlio-compiler.json` and travels with the project. **App default** follows the setting in **Settings → Compiler**.

- To match a PDF made elsewhere, use the same engine, package versions and fonts. A different engine can change the layout.
- Put your own `.otf` or `.ttf` files in a `fonts` folder inside the project. Lemlio reports missing fonts instead of quietly replacing them.
- After a successful compile, the PDF is saved beside its `.tex` file. A failed compile leaves the last good PDF in place.
- MiKTeX needs Perl to run `latexmk`. Without `latexmk`, Lemlio runs the engine directly.
- EPS figures need Ghostscript or MiKTeX's converter.
- **Build info** shows the compiler and version that were really used.

If a project has several documents, choose the main one under **Compile file**. It is marked **MAIN** in the file list.

## Backup with Dropbox

1. Open **Settings → Backup** and press **Connect Dropbox**.
2. Approve access in your browser. Lemlio can only see its own folder, **Apps → Lemlio**.
3. Do the same on your other computers with the same Dropbox account.

Then, while Lemlio is open:

- Changed projects are backed up automatically, at most once every 10 minutes each.
- Lemlio checks for changes from your other computers every five minutes. A closed project you have not edited here is updated by itself. For an open project, you are asked first.
- If two computers changed the same project, you choose which version to keep. Neither is overwritten.
- Projects found only in the backup are offered, never downloaded without asking.
- When you close Lemlio, it tells you if something is not backed up yet.

**New computer:** install Lemlio, connect the same Dropbox account, and choose **Restore projects from backup**.

**Space:** every backup is a full copy of the project. **Settings → Backup → Storage** can delete old ones, once or automatically. It always keeps the 10 newest per project and one per day for the last 30 days. Automatic cleanup is off until you turn it on.

**Without signing in:** under **Advanced**, choose a folder that Dropbox or OneDrive already syncs.

Nothing is uploaded after Lemlio closes, and changes that have not been backed up are only on your computer. If you build Lemlio yourself, see [Dropbox setup](docs/DROPBOX-SETUP.md).

## Writing with others

1. Open a project and choose **Collaborate → Enable collaboration → Host on this device**.
2. Copy the invitation and send it privately.
3. The other person chooses **Join shared project** on the home screen and pastes it.

Both people keep their own copy and can keep writing offline; text changes merge when you reconnect. There is no Lemlio server, so the two computers must be able to reach each other: on the same network, or through a private one such as [Tailscale](https://tailscale.com). Everyone with the invitation can edit. A shared project can hold up to 16 MB of files.

See the [collaboration guide](docs/COLLABORATION.md) for offline changes, switching hosts and limits.

## Where your files are

A folder you open stays where it is. Imported projects are kept here:

| System | Folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Lemlio\Projects\Imports` |
| Mac | `~/Library/Application Support/Lemlio/Projects/Imports` |

You can also put a LaTeX project folder there yourself, and Lemlio finds it. **Imports folder** on the home screen opens it.

## Privacy

| Data | Where it goes |
| --- | --- |
| **Documents, PDFs, history and activity** | Stay on your computer. |
| **Messages to the assistant** | Sent to OpenAI or Anthropic, with the files the assistant reads. |
| **Backups** | Your own Dropbox, only if you connect it. |
| **Dropbox sign-in** | Windows Credential Manager or the macOS Keychain. Lemlio never sees your password. |
| **Update check** | Asks GitHub for the newest version. No project or account data is sent. |

ZIP exports leave out a `Keys` folder and files recognised as credentials. Keep other secrets outside your projects.

## Build from source

Development requires **Node.js 22+**, **pnpm 11.25.0**, Rust, and the platform's Tauri prerequisites. Windows builds need Visual Studio C++ Build Tools and WebView2. Installed users do not need Node.js, pnpm, or Rust.

```powershell
git clone https://github.com/samanjoy2/lemlio.git
cd lemlio
pnpm install --frozen-lockfile
powershell -ExecutionPolicy Bypass -File scripts/prepare-windows.ps1
pnpm --filter @prismpro/desktop tauri build --bundles nsis
```

The preparation script downloads and checks the official Windows Tectonic binary. The installer is written under `apps/desktop/src-tauri/target/release/bundle/nsis`.

On a Mac with Xcode command-line tools, Node, pnpm, and Rust:

```bash
pnpm install --frozen-lockfile
bash scripts/prepare-macos.sh
pnpm --filter @prismpro/desktop tauri build --bundles app,dmg
```

This produces a native disk image for the Mac's architecture under `apps/desktop/src-tauri/target/release/bundle/dmg`.

Useful checks:

```powershell
pnpm exec biome ci
pnpm --filter @prismpro/desktop build
pnpm --filter @prismpro/desktop test
cargo test --release --lib --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The internal workspace package remains `@prismpro/desktop`. Windows and macOS releases are built natively. Separate GitHub workflows build Windows and both Mac architectures; macOS packaging verifies signing, bundled dependencies, and a real Tectonic font compilation.

### Project layout

```text
apps/desktop/src/             React interface: home screen, editor, PDF reader, chat and settings
apps/desktop/src-tauri/src/   Rust backend: compiling, files, history, backups and assistants
assets/                       Icon and screenshots
docs/                         Guides and release notes
examples/                     Starter LaTeX project
scripts/                      Build preparation for Windows and macOS
```

## Help

- [All releases and what changed](https://github.com/samanjoy2/lemlio/releases)
- [Report a problem or suggest something](https://github.com/samanjoy2/lemlio/issues)

When reporting a problem, include your Lemlio version, your compiler and the steps to repeat it. Remove private text and account details from files and screenshots first.

## Credits and license

Lemlio is released under the [MIT license](LICENSE). It builds on [Claude Prism by delibae](https://github.com/delibae/claude-prism), and the original copyright notices are kept.

It also uses [Tauri](https://tauri.app), [Tectonic](https://tectonic-typesetting.github.io), [Yjs](https://yjs.dev), PanelUI, affectUI, Anime.js, [thinking-orbs](https://libraries.dev/orbs), [Border Beam](https://libraries.dev/beam) and [Voice Glow](https://libraries.dev/voice). The VS Code icon comes from [Microsoft's VS Code repository](https://github.com/microsoft/vscode). The interface follows the [unslop](https://heydamir.design/unslop) craft guidelines by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), licensed CC BY 4.0. See [third-party notices](THIRD_PARTY_NOTICES.md) for more licenses.
