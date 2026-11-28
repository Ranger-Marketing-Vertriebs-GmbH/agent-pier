# Third-party notices

AgentPier is licensed under Apache-2.0. Copyright 2026 AgentPier contributors.
The project license does not replace the licenses of the components below.

## AgentBus

The bundled AgentBus source in `vendor/agentbus/` is licensed under MIT.
Copyright (c) 2026 David Kaulig. Its complete original license is preserved in
[`vendor/agentbus/LICENSE`](vendor/agentbus/LICENSE).

## Browser dependencies

The production build emits `dist/third-party-licenses.txt` with the license texts
and attribution of the dependencies actually included in the browser bundles.
It is also served at `/third-party-licenses.txt`. Keep that file with copies of
the browser distribution. The generated bundles refer to it in their banner.

## Node.js and server dependencies

Versioned release packages include the complete license and third-party notices
of their exact Node.js runtime as `third-party/node-LICENSE.txt`. This is extracted
from the same official, checksum-verified distribution as the executable.

Server dependencies retain their original license and attribution files inside
`node_modules`. The lockfile records exact dependency versions and their license
identifiers; those identifiers are an inventory, not a substitute for license texts.

In particular, `web-push` is MPL-2.0, and its covered source and license are included
in the distribution. Its MPL-covered files retain that license. `node-pty` retains
its MIT and bundled component notices. Other dependencies retain their own MIT,
Apache, ISC, BSD or other notices as supplied by their authors.

Koffi 3.3.5 and its `@koromix/koffi-*` platform packages are licensed under MIT.
Copyright (C) 2026 Niels Martignène. Their complete licenses and bundled component
notices are preserved in `node_modules/koffi/` and `node_modules/@koromix/`.
Versioned installation and update archives include the platform's optional native
package; release smoke checks load it and exercise descriptor reads, directory
enumeration, metadata preservation and atomic rename before activation.
Koffi uses these shipped prebuilts; its exact-version npm install script is disabled
in the project allowScripts policy. The reviewed node-pty 1.1.0 scripts remain
allowed for native compilation on platforms without a shipped prebuild. Older npm
versions may not enforce allowScripts; release validation always requires the
platform binary inside the staged archive.

SFTP access uses `ssh2` 1.17.0 (MIT, Copyright Brian White) with its dependencies
`asn1` 0.2.6 (MIT, Copyright (c) 2011 Mark Cavage), `bcrypt-pbkdf` 1.0.2
(BSD-3-Clause, Copyright 1997 Niels Provos, 2013 Ted Unangst and 2016 Joyent, Inc.),
`tweetnacl` 0.14.5 (Unlicense, public domain) and `safer-buffer` 2.1.2 (MIT, Copyright
(c) 2018 Nikita Skovoroda). Its optional `cpu-features` 0.0.10 and `buildcheck` 0.0.7
(MIT, Copyright Brian White) and `nan` 2.30.0 (MIT, Copyright (c) 2018 NAN
contributors) packages may be installed with it. Their licenses are preserved in
`node_modules`. AgentPier needs no native addon for `ssh2` and relies on its pure
JavaScript cryptography: the install scripts of `ssh2` 1.17.0 and `cpu-features` 0.0.10
are disabled in the project allowScripts policy. An npm version that does not enforce
allowScripts may still build their optional native bindings; `ssh2` then uses them, and
a failed build does not stop the installation.

## Email (IMAP and SMTP)

Agent email access uses `imapflow` 2.4.0 (MIT, Copyright (c) 2020-2024 Postal Systems
OÜ, <https://github.com/postalsys/imapflow>) for IMAP and `nodemailer`
10.1.0 (MIT-0, Copyright (c) 2011-2023 Andris Reinman,
<https://github.com/nodemailer/nodemailer>) for SMTP and message
composition. Both are pinned to exact versions and have no install scripts.
AgentPier always runs `imapflow` with logging turned off (`logger: false`), so
credentials and message content never reach its logger.

`imapflow` brings these runtime dependencies, each with its license preserved in
`node_modules`:

- `@zone-eu/mailsplit` 5.4.20 (MIT OR EUPL-1.1+, Copyright (c) 2011-2019, 2024 Andris
  Reinman and Zone Media OÜ), <https://github.com/zone-eu/mailsplit>; AgentPier uses
  it under the MIT license.
- `libmime` 5.4.7, `libqp` 2.1.2 and `libbase64` 1.3.2 (MIT, Copyright Andris
  Reinman), <https://github.com/nodemailer/libmime>,
  <https://github.com/nodemailer/libqp>, <https://github.com/nodemailer/libbase64>.
- `iconv-lite` 0.7.3 (MIT, Copyright (c) 2011 Alexander Shtuchkin) with `safer-buffer`
  2.1.2 (MIT), <https://github.com/pillarjs/iconv-lite>.
- `encoding-japanese` 2.4.0 (MIT, Copyright (c) 2012-present polygonplanet),
  <https://github.com/polygonplanet/encoding.js>.
- `socks` 2.8.10 (MIT, Copyright (c) 2013 Josh Glazebrook) with `ip-address` 10.7.4
  (MIT, Copyright (C) 2011 by Beau Gunderson) and `smart-buffer` 4.2.0 (MIT, Copyright
  (c) 2013-2017 Josh Glazebrook), <https://github.com/JoshGlazebrook/socks>.
- `pino` 10.3.1 (MIT, Copyright (c) 2016-2025 Matteo Collina, David Mark Clements and
  the Pino contributors), <https://github.com/pinojs/pino>, with its helpers
  `@pinojs/redact` 0.4.0, `atomic-sleep` 1.0.0, `on-exit-leak-free` 2.1.2,
  `pino-abstract-transport` 3.0.0, `pino-std-serializers` 7.1.0, `process-warning`
  5.1.1, `quick-format-unescaped` 4.0.4, `real-require` 0.2.0 and 1.0.0,
  `safe-stable-stringify` 2.5.0, `sonic-boom` 4.2.1 and `thread-stream` 4.2.0 (MIT) and
  `split2` 4.2.0 (ISC).

Text extraction from PDF attachments uses `unpdf` 2.2.1 (MIT, Copyright (c)
2023-PRESENT Johann Schopplich, <https://github.com/unjs/unpdf>). It bundles a
serverless build of Mozilla's PDF.js 6.5.438 (Apache-2.0, Copyright Mozilla
Foundation, <https://github.com/mozilla/pdf.js/tree/v6.5.438>) in
`node_modules/unpdf/dist/pdfjs.mjs`; the bundle carries no license header of its own,
and the Apache-2.0 text is AgentPier's `LICENSE`. `unpdf` is pinned to that exact
version, has no runtime dependencies and no install scripts. Its optional
`@napi-rs/canvas` peer is not shipped in installation or update packages: a
development checkout gets it with the browser build's `pdfjs-dist` (see "PDF preview"
below), and the release builder removes it and its platform binaries, because unpdf
loads it only for page rendering, which AgentPier never asks for. AgentPier passes PDF.js no `wasmUrl`, so the
WebAssembly decoders PDF.js can load (`openjpeg.wasm`, `jbig2.wasm` and the QCMS colour
module) are neither shipped nor used. Extraction runs in a separate process with time
and memory limits. DOCX, XLSX and PPTX
text is read with `yauzl` (see below).

Tests use `smtp-server` 3.19.21 (MIT-0, Copyright (c) 2015-2025 Andris Reinman,
<https://github.com/nodemailer/smtp-server>) as a development
dependency with `punycode.js` 2.3.1 and `ipv6-normalize` 1.0.1 (MIT). It is not part
of installation or update packages.

## PDF preview

The agent chat's PDF preview runs Mozilla's PDF.js 6.5.438 (legacy build, Apache-2.0,
Copyright Mozilla Foundation, <https://github.com/mozilla/pdf.js/tree/v6.5.438>) in the
browser, from `pdfjs-dist` 6.5.438. It is a build-time development dependency, installed
under the alias `pdfjs-dist-browser` so that it never answers unpdf's optional
`pdfjs-dist` peer, and is pinned to that exact version. Vite bundles its display layer
into a chunk that loads with the first preview, and that chunk's notice is in
`dist/third-party-licenses.txt`. Vite copies three further parts unchanged, and these
are not listed in that file:

- `dist/assets/pdf.worker.min-<hash>.mjs`, the PDF.js worker (Apache-2.0).
- `dist/assets/pdfjs/standard_fonts/`, the stand-ins PDF.js draws with for PDFs that do
  not embed their fonts. These are the Foxit fonts (BSD-3-Clause, Copyright 2014 PDFium
  Authors, `LICENSE_FOXIT`) and the Liberation Sans fonts (GPLv2 with Red Hat's font
  exception, Copyright 2007-2011 Red Hat, Inc., `LICENSE_LIBERATION`).
- `dist/assets/pdfjs/wasm/`, only the JavaScript image decoders
  `openjpeg_nowasm_fallback.js` and `jbig2_nowasm_fallback.js`. They are built from
  OpenJPEG (BSD-2-Clause, `LICENSE_OPENJPEG`) and the PDFium JBIG2 decoder
  (BSD-3-Clause, `LICENSE_JBIG2`), with Mozilla's wrappers (`LICENSE_PDFJS_OPENJPEG`,
  BSD-2-Clause; `LICENSE_PDFJS_JBIG2`, Apache-2.0).

Each license file named above is copied next to the files it covers. The WebAssembly
modules, QCMS and QuickJS are not shipped.

## Fonts

The web interface bundles the DM Sans and Manrope fonts through
`@fontsource/dm-sans` 5.3.0 and `@fontsource/manrope` 5.3.0. The fonts are licensed
under the SIL Open Font License 1.1: DM Sans, Copyright 2014 The DM Sans Project
Authors; Manrope, Copyright 2019 The Manrope Project Authors. The complete license
texts are preserved in `node_modules/@fontsource/` and included in
`dist/third-party-licenses.txt` with the browser distribution.

## Managed agent runtime

The optional agent service is not bundled. When the owner turns agents on, AgentPier
downloads the pinned OpenClaw package (MIT) with its locked npm dependencies and
plugins, and a pinned Node.js runtime under the Node.js license, into the data
directory. Their license files stay inside that runtime installation; the locked
versions are listed in `server/features/assistants/runtimes/openclaw/runtime-lock/package-lock.json`.

With the runtime AgentPier also downloads the pinned llama.cpp server build (MIT,
Copyright (c) 2023-2026 The ggml authors; its license file stays in the installed
folder) from the llama.cpp releases. Only when the owner switches semantic memory
search on, it downloads the embedding model EmbeddingGemma 300M (Google; GGUF
conversion by ggml-org) from Hugging Face. The model is not part of AgentPier and is
provided under Google's Gemma Terms of Use (https://ai.google.dev/gemma/terms), which
the switch names and the owner accepts by turning it on. Release, revision and
SHA-256 of both are pinned in
`server/features/assistants/runtimes/openclaw/runtime-manifest.js`.

When the owner opts into Hermes Agent, AgentPier downloads the pinned Hermes Agent
source (MIT, Copyright (c) 2025 Nous Research), the uv installer (MIT or Apache-2.0,
Copyright (c) Astral Software Inc.) and the CPython build uv installs (Python
Software Foundation License, with the licenses of its bundled libraries) into the
data directory. Hermes's Python dependencies keep their own licenses inside that
installation; their exact versions are those of the `uv.lock` in the pinned Hermes
release (`server/features/assistants/runtimes/hermes/hermes-manifest.json`). With it
comes the agent-browser binary Hermes's browser tools run (Apache-2.0,
`vercel-labs/agent-browser`), the release Hermes's own package lock pins, from its npm
archive, and the pypdfium2 wheel AgentPier's pdf tool reads PDF pages with
(BSD-3-Clause or Apache-2.0, with the PDFium library it bundles under BSD-3-Clause and
the licenses of PDFium's third-party code inside the wheel), the release and SHA-256
per platform the same manifest pins, from PyPI.

## Android emulator, platform tools, system image and scrcpy server

Android devices are not bundled and AgentPier redistributes none of their parts. Only
when the owner installs them (in the interface, or with the installer option), AgentPier
downloads three pinned archives directly from Google's download server
(`dl.google.com`) into the data directory: the Android Emulator, the Android SDK
Platform-Tools (adb) and one Google APIs system image for Android 16 (API 36, without
the Play Store). They are provided by Google under the Android Software Development
Kit License Agreement (<https://developer.android.com/studio/terms>); the arm64 system
image used on macOS is provided under the variant of that agreement with additional
terms of Arm Limited (licence `android-sdk-arm-dbt-license` in Google's repository
index). The owner accepts these terms before the download starts, and the licence and
notice files of the components stay inside the installed folders. Versions, addresses
and SHA-256 of the archives are pinned in `server/features/devices/android-manifest.js`.

With them AgentPier downloads one further pinned file, the server component of
[scrcpy](https://github.com/Genymobile/scrcpy) 5.0.1 (`scrcpy-server-v5.0.1`), from its
GitHub release (`github.com`, which redirects to
`release-assets.githubusercontent.com`). AgentPier copies it to a running device and
starts it there for the owner's video view and for typing text. scrcpy is Copyright
(C) 2018 Genymobile and Copyright (C) 2018-2026 Romain Vimont, licensed under the
Apache License, Version 2.0
(<https://github.com/Genymobile/scrcpy/blob/v5.0.1/LICENSE>). It is not bundled or
modified either; its address, size and SHA-256 are pinned in the same manifest.

## Unicode upload-name data

The pinned Unicode 15.1 data under `server/features/files/unicode-15.1/` is
distributed under the Unicode License V3. Its original attribution and complete
license are preserved in that directory. Installation and update archives include
the data and license with the server source. Upload name rejection uses this
versioned data as a product policy; it does not describe every filesystem's name
equivalence rules.

## Provider marks

The OpenAI glyph in `web/components/ProviderMark.jsx` comes from Simple Icons
13.0.0, `icons/openai.svg`, distributed under CC0-1.0:
<https://github.com/simple-icons/simple-icons/tree/13.0.0>.

Provider names and marks identify integrations. Their trademark rights remain
with their respective owners; AgentPier does not imply their endorsement.

## yazl

ZIP creation uses yazl 3.3.1 (MIT), Copyright (c) 2014 Josh Wolfe.
The locked runtime dependency and its MIT license are included in installation
and update packages. Source: https://github.com/thejoshwolfe/yazl/tree/3.3.1

## yauzl and buffer-crc32

ZIP extraction, and reading the text of DOCX, XLSX and PPTX mail attachments, use
yauzl 3.4.0 (MIT), Copyright (c) 2014 Josh Wolfe, and the
direct buffer-crc32 1.0.0 dependency (MIT), Copyright (c) 2013-2024 Brian J.
Brennan. Their locked runtime packages and complete MIT license files are included
in installation and update packages. Sources:
https://github.com/thejoshwolfe/yauzl/tree/3.4.0 and
https://github.com/brianloveswords/buffer-crc32/tree/1.0.0

## CodeMirror editor

The optional text editor uses CodeMirror 6 (MIT), including state, view, commands,
search, language support, merge support, and the legacy Shell/TOML modes. The
pinned packages retain their complete MIT LICENSE files in the installed
distribution. The production browser distribution includes the complete license
and copyright notices for bundled CodeMirror and Lezer dependencies in
`dist/third-party-licenses.txt`; editor and language chunks load only when
requested. Merge support loads when the editor displays a revision conflict.
