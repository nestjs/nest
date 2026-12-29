import { SettlementSignal } from '../../injector/settlement-signal.js';

describe('SettlementSignal', () => {
  function createHost(id: string) {
    const dependents: SettlementSignal[] = [];
    return {
      id,
      dependents,
      settlementSignal: new SettlementSignal(dependents),
    };
  }

  describe('refs', () => {
    const refsOf = (host: ReturnType<typeof createHost>) =>
      (host.settlementSignal as any)._refs as Map<string, unknown>;

    it('should be released when the signal completes', () => {
      const first = createHost('first');
      first.settlementSignal.insertRef(createHost('second'));

      first.settlementSignal.complete();

      expect(refsOf(first).size).toBe(0);
    });

    it('should be released when the signal fails', () => {
      const first = createHost('first');
      first.settlementSignal.insertRef(createHost('second'));

      first.settlementSignal.error(new Error('failed'));

      expect(refsOf(first).size).toBe(0);
    });

    it('should not be recorded once the signal has settled', () => {
      const first = createHost('first');
      first.settlementSignal.complete();

      first.settlementSignal.insertRef(createHost('second'));

      expect(refsOf(first).size).toBe(0);
    });

    it('should release the dependents of the host once the signal settles', () => {
      const first = createHost('first');
      const second = createHost('second');
      first.settlementSignal.insertRef(second);
      expect(second.dependents).toEqual([first.settlementSignal]);

      second.settlementSignal.complete();

      expect(second.dependents).toEqual([]);
    });
  });

  describe('isCycle', () => {
    it('should return true when the host directly depends on the wrapper', () => {
      const first = createHost('first');
      const second = createHost('second');
      first.settlementSignal.insertRef(second);

      expect(first.settlementSignal.isCycle('second')).toBe(true);
    });

    it('should return true when the host depends on the wrapper through pending dependencies', () => {
      const first = createHost('first');
      const second = createHost('second');
      const third = createHost('third');
      first.settlementSignal.insertRef(second);
      second.settlementSignal.insertRef(third);

      expect(first.settlementSignal.isCycle('third')).toBe(true);
    });

    it('should return false when a dependency on the path has settled', () => {
      const first = createHost('first');
      const second = createHost('second');
      const third = createHost('third');
      first.settlementSignal.insertRef(second);
      second.settlementSignal.insertRef(third);
      second.settlementSignal.complete();

      expect(first.settlementSignal.isCycle('third')).toBe(false);
    });

    it('should return false when the host has settled', () => {
      const first = createHost('first');
      const second = createHost('second');
      first.settlementSignal.insertRef(second);
      first.settlementSignal.complete();

      expect(first.settlementSignal.isCycle('second')).toBe(false);
    });

    it('should return false for an unrelated wrapper even when the refs loop', () => {
      const first = createHost('first');
      const second = createHost('second');
      first.settlementSignal.insertRef(second);
      second.settlementSignal.insertRef(first);

      expect(first.settlementSignal.isCycle('unrelated')).toBe(false);
    });

    it('should return true when the host depends on the load of another wrapper id', () => {
      const first = createHost('first');
      const second = createHost('second');
      const third = createHost('third');
      first.settlementSignal.insertRef(second);
      second.settlementSignal.insertRef(third);

      expect(
        first.settlementSignal.waitsOn('inquirer', third.settlementSignal),
      ).toBe(true);
    });

    it('should return false when the host does not depend on the load', () => {
      const first = createHost('first');
      const second = createHost('second');
      const third = createHost('third');
      first.settlementSignal.insertRef(second);
      third.settlementSignal.insertRef(first);

      expect(
        first.settlementSignal.waitsOn('inquirer', third.settlementSignal),
      ).toBe(false);
    });

    describe('when the signal of the wrapper is known', () => {
      function createChain(length: number, name = 'dependency') {
        const hosts = Array.from({ length }, (_, index) =>
          createHost(`${name} ${index}`),
        );
        hosts.slice(1).forEach((host, index) => {
          hosts[index].settlementSignal.insertRef(host);
        });
        return hosts;
      }

      it('should return true when the host depends on the wrapper', () => {
        const [first, , third] = createChain(3);

        expect(
          first.settlementSignal.isCycle(third.id, third.settlementSignal),
        ).toBe(true);
      });

      it('should return true when few loads wait on the wrapper and the host has many dependencies', () => {
        const first = createHost('first');
        const second = createHost('second');
        createChain(10).forEach(host => first.settlementSignal.insertRef(host));
        first.settlementSignal.insertRef(second);

        expect(
          first.settlementSignal.isCycle(second.id, second.settlementSignal),
        ).toBe(true);
      });

      it('should return false when the host does not depend on the wrapper', () => {
        const [first] = createChain(3);
        const [, consumer, wrapper] = createChain(3, 'consumer');
        consumer.settlementSignal.insertRef(first);

        expect(
          first.settlementSignal.isCycle(wrapper.id, wrapper.settlementSignal),
        ).toBe(false);
      });

      it('should return false when the load that waits on the wrapper has settled', () => {
        const first = createHost('first');
        const second = createHost('second');
        const third = createHost('third');
        first.settlementSignal.insertRef(second);
        second.settlementSignal.insertRef(third);
        second.settlementSignal.complete();

        expect(
          first.settlementSignal.isCycle(third.id, third.settlementSignal),
        ).toBe(false);
      });

      it('should not go through the dependencies of the host when no load waits on the wrapper', () => {
        const [first, , third] = createChain(3);
        const consumer = createHost('consumer');
        const settlementSignal = vi.spyOn(third, 'settlementSignal', 'get');
        consumer.settlementSignal.insertRef(first);

        expect(
          first.settlementSignal.isCycle(
            consumer.id,
            consumer.settlementSignal,
          ),
        ).toBe(false);
        expect(settlementSignal).not.toHaveBeenCalled();
      });
    });
  });
});
