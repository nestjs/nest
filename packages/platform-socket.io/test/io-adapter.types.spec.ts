import type { ServerOptions } from 'socket.io';
import { IoAdapter } from '../adapters/io-adapter.js';

describe('IoAdapter createIOServer() types', () => {
  it('should let a subclass pass only the options it sets', () => {
    class CorsIoAdapter extends IoAdapter {
      public override createIOServer(port: number, options?: ServerOptions) {
        return super.createIOServer(port, {
          ...options,
          cors: { origin: 'https://app.example' },
        });
      }
    }

    expectTypeOf<CorsIoAdapter>().toExtend<IoAdapter>();
  });

  it('should keep the full options in the signature seen by Parameters', () => {
    expectTypeOf<Parameters<IoAdapter['createIOServer']>>().toEqualTypeOf<
      [port: number | undefined, options?: ServerOptions]
    >();
  });
});
