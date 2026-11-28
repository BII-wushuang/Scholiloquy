# Scholiloquy

An ebook reader with a conversational companion, **Scholi**. Select a passage and choose **Ask Scholi** to discuss it.

*Scholiloquy* blends *scholia*, notes written in the margins of a text, with *soliloquy*, the act of speaking your thoughts aloud. The name imagines those margin notes becoming a conversation.

**Modification notice (28 November 2026).** Shuang Wu modified Edd Mann’s Marginalia, derived from Readest, to create Scholiloquy. The changes include Apple mobile support, Scholi chat, library sync and on-device Kokoro narration. Scholiloquy is distributed under [AGPL-3.0-or-later](LICENSE). Bundled third-party components retain their respective licenses.

### Kokoro read aloud

Kokoro prepares the next passages while the current one plays. English voices read numbers such as `30,000` as “thirty thousand.” The text in the book keeps its original formatting.

Click the speaker in a book to use Kokoro voices in English or Mandarin. Use **Sleep timer** to stop after 15, 30, 45, or 60 minutes, or enter a custom number of minutes. You can change or cancel the timer during narration. Pausing narration keeps the original stop time, including when an iPhone or iPad is locked. iPhone/iPad builds contain the model and run entirely on-device, without connecting to a Mac. The standalone Mac app includes its own Kokoro runtime and model. See [speech sources and build details](src/docs/third-party/README.md).

## Sync between Mac, iPhone, and iPad

Open the library menu and choose **iCloud Drive sync** on each device. Choose the same folder in iCloud Drive on both devices. Scholiloquy creates a `Scholiloquy` subfolder for imported books, covers, reading positions, bookmarks, annotations, and chat history. Anyone with access to the selected folder can read that content.

Scholiloquy checks for changes when it comes to the foreground and about once a minute while in use. An open reader publishes its saved changes. Return to the library and close separate reader windows to receive changes, or choose **Sync now** in the library menu. iCloud Drive may take time to deliver files. **Turn off on this device** disconnects that installation and keeps its library.

## Features

Reading:

- EPUB, PDF, MOBI, AZW/AZW3, FB2, CBZ, TXT, Markdown
- Page and scroll mode
- Highlights, bookmarks, annotations
- Export annotations as Markdown
- Full-text search
- Dark/light/auto theme
- Customizable fonts, margins, layout

AI chat:

- Collapsible sidebar panel
- Select text, click "Ask Scholi" to discuss it
- Full chapter text included as context
- Multiple conversations per book, persisted across sessions
- Use the download button beside the session title to save the book’s notes and highlights with the selected Scholi discussion as `Book title_Session title.md`
- Visible erase controls for individual messages/replies and whole conversations, with confirmation
- Rename saved sessions using the pencil beside the session selector; custom titles stay saved as the conversation continues
- Web search for real-world context beyond the book
- Current Claude models from the maintained provider catalogue
- OpenAI API and ChatGPT/Codex connections, with custom model IDs for new releases
- Uses your local Claude Code sign-in or Codex CLI credentials

## Projects and acknowledgments

Scholiloquy builds on Edd Mann’s Marginalia, which brought a Readest-based ebook reader and contextual AI chat into the same reading window. [Marginalia](https://github.com/eddmann/Marginalia) · [Readest](https://github.com/readest/readest)

| Part of the app | Projects |
| --- | --- |
| Book rendering | A bundled fork of [foliate-js](https://github.com/johnfactotum/foliate-js) handles ebook layout and navigation. [PDF.js](https://github.com/mozilla/pdf.js) renders PDF pages. |
| Scholi chat | [Pi](https://github.com/earendil-works/pi) provides the agent and model-provider libraries. [Marked](https://github.com/markedjs/marked) parses Markdown, [KaTeX](https://github.com/KaTeX/KaTeX) displays equations, and [DOMPurify](https://github.com/cure53/DOMPurify) sanitizes rendered HTML. |
| Read aloud | The [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) speech model runs locally through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and [ONNX Runtime](https://github.com/microsoft/onnxruntime). The [expo-kokoro-onnx demo](https://github.com/isaiahbjork/expo-kokoro-onnx) informed the on-device iOS design. |
| App interface and packaging | [React](https://github.com/facebook/react) and [Next.js](https://github.com/vercel/next.js) provide the reader interface. [Tauri](https://github.com/tauri-apps/tauri) connects it to native Apple features, and [PyInstaller](https://github.com/pyinstaller/pyinstaller) bundles the speech helper on macOS. |

For dependency versions and redistribution notices, see the [app manifest](src/app/package.json), [project license](LICENSE), and [third-party notices](src/docs/third-party).

## Build from source

Private test installers are stored locally in `dist/macos` and `dist/ios` and excluded from Git. The iPhone and iPad installer contains a personal development profile and registered device identifiers. Keep both installers out of GitHub Releases and shared source archives.

From the repository root, run `cd src` before using the build commands below. The reader uses Node.js 22.19 or newer, pnpm 10.29.2, and Rust. Run `make help` to list the available commands.

- **Mac:** With Xcode installed, run `bash scripts/build-macos.sh`. The script installs dependencies, tests the reader, prepares Kokoro, and packages the app and disk image.
- **iPhone and iPad:** With Xcode and the iOS platform installed, put `DEVELOPMENT_TEAM = YOUR_TEAM_ID` in an ignored `Signing.local.xcconfig` file in `src`. From that directory, run `export XCODE_XCCONFIG_FILE="$PWD/Signing.local.xcconfig"` before running `scripts/install-ios.command` or the IPA build below. This keeps your team selection local across builds. For a standalone IPA, run `make install`, then `bash scripts/prepare-kokoro-ios.sh`, then `pnpm --dir app tauri ios build --target aarch64 --ci`.

The Kokoro preparation scripts reuse a locally installed model when available or download it during setup.

### Apple release candidates

Use Python 3.13 and the prerequisites above. From `src`, run `bash scripts/build-apple-candidate.sh macos` or `bash scripts/build-apple-candidate.sh ios`. Both include the checked speech assets and third-party notices. The Mac candidate uses the bundle identifier `com.shuangwu.scholiloquy` and has its own local library. Existing testers can transfer a library using folder sync.

The Apple Silicon Mac candidate targets macOS 26 or later and contains an ad-hoc-signed app. A Developer ID signature and notarization are needed for the usual verified-developer download experience. The iOS command produces an unsigned Xcode archive and an unsigned IPA for iPhone and iPad. The scripts place the DMG, IPA and their checksums under `dist/release-candidates`. A developer can also build from source for personal devices using a Personal Team and an available bundle identifier. Set both `DEVELOPMENT_TEAM` and `PRODUCT_BUNDLE_IDENTIFIER` in the private xcconfig for that build. Public TestFlight or App Store distribution requires Apple Developer Program membership and an App Store Connect build. [Apple membership options](https://developer.apple.com/support/compare-memberships/) · [Mac notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

Distribute the matching application source, speech-engine sources, conversion recipes and third-party notices alongside any binary release. The [speech data notes](src/docs/third-party/README.md) identify the assets verified for 1.0.0.
