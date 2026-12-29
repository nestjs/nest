import type { Writable } from 'stream';
import type { MulterOptions } from '../../../multer/interfaces/multer-options.interface.js';

describe('MulterOptions types', () => {
  it('should accept the options multer reads', () => {
    const options: MulterOptions = {
      defCharset: 'latin1',
      fileHwm: 1024,
      highWaterMark: 1024,
      streamHandler: (req, busboy) => {
        expectTypeOf(busboy).toEqualTypeOf<Writable>();
        busboy.end(req.rawBody);
      },
    };

    expectTypeOf(options).toEqualTypeOf<MulterOptions>();
  });
});
