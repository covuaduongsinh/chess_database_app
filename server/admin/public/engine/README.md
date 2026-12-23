# Stockfish 19 for the browser (NET-09)

`stockfish-19-lite-single.js` and `stockfish-19-lite-single.wasm` come from
the npm package `stockfish@19.0.2` (`bin/`), built from
<https://github.com/nmrugg/stockfish.js> (Stockfish 19, single-threaded,
lite net; no SharedArrayBuffer needed).

- Licence: GPL-3.0-or-later (see `Copying.txt`), compatible with this
  project's licence. The engine is distributed as a separate work and is
  only fetched by the browser from the same server.
- Runs in a Web Worker on the user's machine: the server never spends CPU
  on analysis.
- The server's CSP allows it with `script-src 'self' 'wasm-unsafe-eval'`
  and `worker-src 'self'` (`server/src/lib.rs`). `server/src/ui.rs` serves
  `.wasm` as `application/wasm`.
