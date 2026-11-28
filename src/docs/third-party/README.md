# Sources and notices

Scholiloquy is a modified version of [Marginalia](https://github.com/eddmann/Marginalia), based on [Readest](https://github.com/readest/readest). The project README records the modification date, author and principal changes. The app icon comes from Marginalia. The eight reader backgrounds were drawn specifically for Scholiloquy under the project license. Their editable source is `src/scripts/generate-reader-textures.py` at the repository root. Run it on macOS to render the PNG and JPEG files.

## Files included in the source repository

| Component | Origin and license |
| --- | --- |
| foliate-js | [John Factotum’s reader](https://github.com/johnfactotum/foliate-js), MIT. Its copyright notice is in `src/packages/foliate-js/LICENSE`. |
| zip.js and fflate | The foliate-js bundle uses [zip.js 2.7.52](https://github.com/gildas-lormeau/zip.js/tree/v2.7.52) under BSD-3-Clause and [fflate 0.8.2](https://github.com/101arrowz/fflate/tree/v0.8.2) under MIT. The adjacent `vendor/*LICENSE.txt` and `zip-codecs-NOTICES.txt` include the notices for the bundled code and its JZlib and SJCL components. To regenerate the bundles from the locked upstream packages, run `pnpm install --frozen-lockfile` from `src`, then `pnpm --dir packages/foliate-js build`. |
| PDF.js | The two Mozilla stylesheets under `src/packages/foliate-js/vendor/pdfjs` retain their copyright headers and an Apache-2.0 license copy. The reader build obtains the JavaScript, fonts, character maps and WebAssembly decoders from the locked [PDF.js distribution](https://github.com/mozilla/pdf.js). |
| Inter | The two bundled Inter 4.001 font files retain their original metadata. Their [SIL Open Font License](https://github.com/rsms/inter/blob/v4.0/LICENSE.txt) is also in `src/app/public/fonts/Inter-OFL.txt`. CJK font aliases use installed faces. Optional downloadable families use the [Google Fonts catalogue](https://fonts.google.com/). |
| sherpa-onnx C API | The copied C header retains Xiaomi’s copyright. The [sherpa-onnx license](https://github.com/k2-fsa/sherpa-onnx/blob/v1.12.26/LICENSE) is Apache-2.0. |

## Private Apple builds

The build downloads the [multilingual Kokoro ONNX pack](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) or reuses a local copy. The [Kokoro-82M v1.0 weights](https://huggingface.co/hexgrad/Kokoro-82M) have an Apache-2.0 license. The phonemizer, pronunciation data, and native runtime have their own provenance and terms.

- The build uses [sherpa-onnx v1.12.26](https://github.com/k2-fsa/sherpa-onnx/tree/v1.12.26), [Piper phonemize](https://github.com/csukuangfj/piper-phonemize/tree/78a788e0b719013401572d70fef372e77bff8e43), and [eSpeak NG](https://github.com/csukuangfj/espeak-ng/tree/f6fed6c58b5e0998b8e68c6610125e2d07d595a7). The accompanying files include eSpeak NG’s GPLv3 text and its Apache, BSD and Unicode notices.
- ONNX Runtime supplies native inference. The Mac speech helper also bundles Python, NumPy and PyInstaller runtime components. The NumPy notice includes the dependency notices distributed with the Mac wheel. The PyInstaller copying terms include its bootloader exception.
- The Apple installers are private development builds. For a future public binary release, identify the precise sources and licenses of **every shipped component**, including the converted voices, dictionaries, lexicons and platform libraries, and provide the corresponding source and build scripts for the covered versions. The notices collected by the reader build are a starting point for that release.
