import { registerRequest } from '../../helpers/register-request.js';
import { ContextId } from '../../injector/instance-wrapper.js';

describe('registerRequest', () => {
  const payload = { tenantId: '1' };
  let contextId: ContextId;
  let request: Record<string, any>;
  let registered: unknown[];

  const register = (isTreeDurable: boolean) =>
    registerRequest(
      {
        registerRequestProvider: (value: unknown) => registered.push(value),
      } as any,
      request,
      contextId,
      isTreeDurable,
    );

  beforeEach(() => {
    contextId = { id: 1, payload };
    request = { url: '/' };
    registered = [];
  });

  it('should register the request once when no entry point is durable', () => {
    register(false);
    register(false);

    expect(registered).toEqual([request]);
    expect(request.tenantId).toBe('1');
  });

  it('should register the request once after a durable entry point', () => {
    register(true);

    expect(registered).toEqual([payload]);
    expect(request).not.toHaveProperty('tenantId');

    register(true);
    register(false);
    register(false);

    expect(registered).toHaveLength(2);
    expect(registered[1]).toBe(request);
    expect(request.tenantId).toBe('1');
  });

  it('should not replace the request with the payload of a later durable entry point', () => {
    register(false);
    register(true);
    register(false);

    expect(registered).toHaveLength(1);
    expect(registered[0]).toBe(request);
  });
});
