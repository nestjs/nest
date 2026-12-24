import type { InspectOptions } from 'util';
import type { ConsoleLoggerOptions } from '../../services/index.js';

describe('ConsoleLoggerOptions', () => {
  it('should type the inspection limits like util.inspect, which reads them', () => {
    type Limits = 'depth' | 'maxArrayLength' | 'maxStringLength';
    expectTypeOf<Pick<ConsoleLoggerOptions, Limits>>().toEqualTypeOf<
      Pick<InspectOptions, Limits>
    >();
  });
});
