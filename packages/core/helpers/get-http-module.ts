/**
 * Returns the built-in `http` module.
 *
 * It is not imported, as an ES import of a built-in module reads all of its
 * exports, and `http.WebSocket` makes Node.js load undici, its fetch API. That
 * takes about 30 ms and 8 MB in every process, even without an HTTP server.
 */
export function getHttpModule() {
  return process.getBuiltinModule('http');
}
