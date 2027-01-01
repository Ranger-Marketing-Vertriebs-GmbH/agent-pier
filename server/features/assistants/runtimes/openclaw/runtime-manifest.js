// Official npm distribution integrity verified 2027-01-01 (OpenClaw 2026.12.26, its
// search plugins and the embedding plugin); nodejs.org SHASUMS256 for Node
// 26.15.1 verified 2026-12-23 (signed by release key
// 890C08DB8579162FEE0DF9DB8BEAB4DFCF555EF4).
export const runtimeManifest = {
  version: "2026.12.26",
  // The directly previous pin, the only version an activation may roll back to (see
  // the release qualification); the managed team plugin must stay compatible with it.
  rollbackTargets: ["2026.12.18"],
  // OpenClaw 2026.12.26 warns on every start below Node 26.15.1 (JSON.parse memory
  // corruption, CVE-2026-143945, and the December 2026 security releases).
  nodeVersion: "26.15.1",
  npmVersion: "11.21.3",
  dependencyLockSha256:
    "103a233d32f51e4aaf6734721d151abb5ca0f97996c3ce2aba5a0e86d7ca1716",
  // Security fixes for transitive packages OpenClaw pins exactly, as npm `overrides`
  // in the locked package.json; the lock must resolve every copy to these versions.
  // Remove an entry once the pinned OpenClaw ships the fixed version itself.
  // OpenClaw 2026.12.26 pins parse5 8.0.1 (denial of service through low-surrogate
  // pairing, GHSA-wp8c-jm64-5g84, fixed in 8.1.1) and ws 8.23.0 (four denials of
  // service, fixed in 8.23.4). Its linkedom brings domutils 3 through htmlparser2 10
  // (denial of service through deeply nested documents, fixed in 4.1.0), and it pins
  // minimatch 10.2.6 (escape(), GHSA-g3hv-75wg-m249 and others, fixed in 11.0.8).
  dependencyOverrides: {
    domutils: "4.1.2",
    minimatch: "11.0.33",
    parse5: "8.1.1",
    ws: "8.23.4",
  },
  packageUrl: "https://registry.npmjs.org/openclaw/-/openclaw-2026.12.26.tgz",
  packageIntegrity:
    "acO8vjAYGZmsyO2j4Y2nPfFZXH28qqJBVCTF6EsHTfBvVXasnVIpUAYxis35Ox9/DqdUxxCUbP/OwjrcwUZrqA==",
  // Official OpenClaw web search plugins (npm dist integrity, verified 2027-01-01).
  // They join the locked graph; a Gateway only loads one its configuration uses.
  searchPlugins: {
    duckduckgo: {
      id: "duckduckgo",
      package: "@openclaw/duckduckgo-plugin",
      version: "2026.12.26",
      integrity:
        "jWhvU2DxmJ1sCGIPp+AkbQdxmGswqZAcgZK2nw39hRxQkMMnQnXHFLnkjl0TUAW9OMrvl4hMUjl3rzhbIC3fAw==",
    },
    perplexity: {
      id: "perplexity",
      package: "@openclaw/perplexity-plugin",
      version: "2026.12.26",
      integrity:
        "u54/N1HxkMlVkjX0VxivClAscDenXcKZwyDF1abQwSG4hVJvInRMMBeX9y9hW7yCTGbgmvWV2mTIfbEFvcJyNg==",
    },
    brave: {
      id: "brave",
      package: "@openclaw/brave-plugin",
      version: "2026.12.26",
      integrity:
        "M7JqBtirYdzwy686q9DHH4L4A7p3CFOP6vfjnO26+UCf3mCFrANqVSsOrocGgA4iyVfxagl8z3WGErL2nk9AOQ==",
    },
  },
  // OpenClaw's llama.cpp provider: the plugin behind `memory.search.provider:
  // "local"` (npm dist integrity, verified 2027-01-01). It joins the locked graph; a
  // Gateway loads it only while the owner's semantic memory search is on.
  embeddingPlugin: {
    id: "llama-cpp",
    package: "@openclaw/llama-cpp-provider",
    version: "2026.12.26",
    integrity:
      "grivHZkW7enzhBW5tpkr0fBe8cnUiIBs6dWv5jweIjDnTZma90Bf3SUj3kxQgTXbPTGDuP51AMA5WYEbIr7rOw==",
  },
  // The llama.cpp server that plugin starts for embeddings: the build it was made
  // for (its own LLAMA_SERVER_RELEASE and archive digests), as GitHub release
  // archives; every SHA-256 was checked against the downloaded file on 2026-12-23.
  // AgentPier installs it itself (embedding-assets.js) and compiles its path, so the
  // Gateway never fetches a build.
  embeddingServer: {
    release: "b12774",
    commit: "171527522610996f5f0acf12334e185156ca8f44",
    baseUrl: "https://github.com/ggml-org/llama.cpp/releases/download/b12774/",
    archives: {
      "darwin-arm64": {
        name: "llama-b12774-bin-macos-arm64.tar.gz",
        size: 16889601,
        sha256: "70311c4751ed3221e63f47769327dd088d7400f76dcfb81c66ec843db165814d",
      },
      "darwin-x64": {
        name: "llama-b12774-bin-macos-x64.tar.gz",
        size: 12619002,
        sha256: "0368e3dbdae70065a928c130aa235efc84090bb7817c3267998f00df4e6ed862",
      },
      "linux-arm64": {
        name: "llama-b12774-bin-ubuntu-arm64.tar.gz",
        size: 19014279,
        sha256: "068e15b27cfaf2733855c313baad26fbce84952cbb770500e806073c41aa4214",
      },
      "linux-x64": {
        name: "llama-b12774-bin-ubuntu-x64.tar.gz",
        size: 23454685,
        sha256: "ab5837cca2317cfb7ecb5f85b550934e7355cd9df74cdde6e106581457034dbb",
      },
    },
  },
  // The embedding model: EmbeddingGemma 300M (QAT, Q8_0) as GGUF, the plugin's
  // default until it moved to EmbeddingGemma 2 (size and SHA-256 are Hugging Face's LFS
  // identity, checked against the downloaded file on 2026-11-27). `file` is the cache
  // name by which the plugin still recognises it, which gives queries and notes
  // EmbeddingGemma's task prefixes. Downloaded only when the owner
  // switches semantic memory search on; licensed under Google's Gemma Terms of Use.
  embeddingModel: {
    id: "embeddinggemma-300m-qat-q8_0",
    file: "hf_ggml-org_embeddinggemma-300m-qat-Q8_0.gguf",
    url: "https://huggingface.co/ggml-org/embeddinggemma-300m-qat-q8_0-GGUF/resolve/66f974f8cd48cc3b9c41c516b95508e75b4bee64/embeddinggemma-300m-qat-Q8_0.gguf?download=true",
    size: 328577056,
    sha256: "6fa0c02a9c302be6f977521d399b4de3a46310a4f2621ee0063747881b673f67",
    termsUrl: "https://ai.google.dev/gemma/terms",
  },
  nodeChecksums: {
    "darwin-arm64": "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515",
    "darwin-x64": "e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32",
    "linux-arm64": "445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5",
    "linux-x64": "1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd",
  },
};
/**
 * Whether this AgentPier can run an OpenClaw version: the pin and its rollback
 * targets only (the managed team plugin refuses every other one). An installation
 * still on another version waits for the owner to activate the pin.
 */
export const runnableVersion = (version) =>
  version === runtimeManifest.version ||
  runtimeManifest.rollbackTargets.includes(version);
