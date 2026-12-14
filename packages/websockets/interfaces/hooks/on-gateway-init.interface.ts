/**
 * Called once, when the server of the gateway has been created.
 *
 * The hook is not awaited: clients can connect once the application has
 * started, even while a promise it returns is still pending. A connection
 * check that needs asynchronous setup belongs in `onModuleInit()` (with the
 * server from `@WebSocketServer()`), which the application awaits before it
 * accepts clients; a check registered with `server.use()` here should be
 * registered synchronously.
 *
 * For a gateway resolved per connection (request-scoped or transient, or one
 * that depends on a request-scoped provider), the hook runs before any
 * instance of the gateway exists: it is called on an object whose
 * constructor never ran, so its fields and injected providers are
 * `undefined`, and a hook declared as a class property is not called at all.
 * Such a hook should use only its `server` argument.
 *
 * @publicApi
 */
export interface OnGatewayInit<T = any> {
  afterInit(server: T): any;
}
