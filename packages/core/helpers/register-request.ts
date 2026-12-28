import type { NestContainer } from '../injector/container.js';
import type { ContextId } from '../injector/instance-wrapper.js';
import { REQUEST_CONTEXT_ID } from '../router/request/request-constants.js';

/**
 * Contexts in which `REQUEST` is only the payload of a durable entry point.
 */
const payloadOnlyContexts = new WeakSet<ContextId>();

/**
 * Registers what `REQUEST` resolves to in the context of a request.
 *
 * The first scoped entry point of a request (a middleware or a route) decides
 * that: a durable one gets only the payload of the context id strategy. The
 * first entry point after it that is not durable registers the request itself.
 */
export function registerRequest(
  container: NestContainer,
  request: object,
  contextId: ContextId,
  isTreeDurable: boolean,
) {
  const isFirstEntryPoint = !request[REQUEST_CONTEXT_ID];
  if (isFirstEntryPoint) {
    Object.defineProperty(request, REQUEST_CONTEXT_ID, {
      value: contextId,
      enumerable: false,
      writable: false,
      configurable: false,
    });
  }
  if (isTreeDurable) {
    if (isFirstEntryPoint) {
      payloadOnlyContexts.add(contextId);
      container.registerRequestProvider(contextId.payload, contextId);
    }
    return;
  }
  const isPayloadOnly = payloadOnlyContexts.delete(contextId);
  if (isFirstEntryPoint || isPayloadOnly) {
    container.registerRequestProvider(
      Object.assign(request, contextId.payload),
      contextId,
    );
  }
}
