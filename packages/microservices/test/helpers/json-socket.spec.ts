import { EventEmitter } from 'events';
import { Duplex } from 'stream';
import { CorruptedPacketLengthException } from '../../errors/corrupted-packet-length.exception.js';
import { DrainTimeoutException } from '../../errors/drain-timeout.exception.js';
import { IncompleteMessageTimeoutException } from '../../errors/incomplete-message-timeout.exception.js';
import { MaxPacketLengthExceededException } from '../../errors/max-packet-length-exceeded.exception.js';
import { MaxSendBufferSizeExceededException } from '../../errors/max-send-buffer-size-exceeded.exception.js';
import { MessageReceiveTimeoutException } from '../../errors/message-receive-timeout.exception.js';
import { PendingMessagesTimeoutException } from '../../errors/pending-messages-timeout.exception.js';
import { JsonSocket } from '../../helpers/json-socket.js';

function makeSocketStub(): any {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    write: vi.fn(),
    end: vi.fn(),
    connect: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    destroy: vi.fn(),
    writableLength: 0,
  });
}

function frame(obj: unknown): string {
  const json = JSON.stringify(obj);
  return `${json.length}#${json}`;
}

describe('JsonSocket', () => {
  let socketStub: any;
  let jsonSocket: JsonSocket;
  let received: unknown[];

  beforeEach(() => {
    socketStub = makeSocketStub();
    jsonSocket = new JsonSocket(socketStub);
    received = [];
    socketStub.on('message', (msg: unknown) => received.push(msg));
  });

  describe('sendMessage', () => {
    it('refuses a packet longer than maxBufferSize without writing anything', () => {
      const socket = makeSocketStub();
      const jsonSocket = new JsonSocket(socket, { maxBufferSize: 20 });

      expect(() => jsonSocket.sendMessage({ text: 'x'.repeat(20) })).toThrow(
        MaxPacketLengthExceededException,
      );
      expect(socket.write).not.toHaveBeenCalled();
      expect(socket.destroy).not.toHaveBeenCalled();

      jsonSocket.sendMessage({ text: 'x' });
      expect(socket.write).toHaveBeenCalledOnce();
    });
  });

  describe('handleData – basic framing', () => {
    it('emits a single message from one complete chunk', () => {
      (jsonSocket as any).handleData(frame({ hello: 'world' }));

      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ hello: 'world' });
    });

    it('buffers a partial chunk and emits once complete', () => {
      const full = frame({ x: 1 });
      (jsonSocket as any).handleData(full.slice(0, 3));
      expect(received).toHaveLength(0);

      (jsonSocket as any).handleData(full.slice(3));
      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ x: 1 });
    });

    it('emits multiple messages split across chunks', () => {
      const payload = frame({ a: 1 }) + frame({ b: 2 });
      const mid = Math.floor(payload.length / 2);
      (jsonSocket as any).handleData(payload.slice(0, mid));
      (jsonSocket as any).handleData(payload.slice(mid));

      expect(received).toHaveLength(2);
      expect(received[0]).toEqual({ a: 1 });
      expect(received[1]).toEqual({ b: 2 });
    });
  });

  describe('handleData – packets arriving in many small reads', () => {
    let bufferFrom: ReturnType<typeof vi.spyOn>;
    const countFlattenings = () =>
      bufferFrom.mock.calls.filter(([, encoding]) => encoding === 'utf16le')
        .length;

    beforeEach(() => {
      jsonSocket = new JsonSocket(socketStub, {
        incompleteMessageTimeout: 0,
        messageReceiveTimeout: 0,
      });
      bufferFrom = vi.spyOn(Buffer, 'from');
    });
    afterEach(() => {
      bufferFrom.mockRestore();
    });

    it('flattens the buffer of a packet that arrives a character per read', () => {
      // Each appended read would otherwise stay a piece of its own until the
      // packet is complete
      const body = JSON.stringify('x'.repeat(5000));
      (jsonSocket as any).handleData(`${body.length}#`);
      for (const character of body) {
        (jsonSocket as any).handleData(character);
      }

      expect(countFlattenings()).toBeGreaterThan(0);
      expect(countFlattenings()).toBeLessThan(10);
      expect(received).toEqual(['x'.repeat(5000)]);
    });

    it('does not flatten the buffer for reads of an ordinary size', () => {
      const body = JSON.stringify('x'.repeat(2048 * 1024));
      (jsonSocket as any).handleData(`${body.length}#`);
      for (let i = 0; i < body.length; i += 1024) {
        (jsonSocket as any).handleData(body.substring(i, i + 1024));
      }

      expect(countFlattenings()).toBe(0);
      expect(received).toEqual(['x'.repeat(2048 * 1024)]);
    });

    it('keeps a surrogate pair that is split across reads intact', () => {
      const text = 'a'.repeat(1021) + '😀';
      const body = JSON.stringify(text);
      (jsonSocket as any).handleData(`${body.length}#`);
      for (const character of body.substring(0, 1022)) {
        (jsonSocket as any).handleData(character);
      }
      expect(countFlattenings()).toBe(0);
      // The 1024th read ends between the halves of the pair, and the buffer
      // is flattened right after it
      (jsonSocket as any).handleData('\uD83D');
      expect(countFlattenings()).toBe(1);
      (jsonSocket as any).handleData('\uDE00"');

      expect(received).toEqual([text]);
    });
  });

  describe('handleData – pipelined messages (stack-overflow regression)', () => {
    it('processes many small pipelined frames without a stack overflow', () => {
      /**
       * A payload of `"2#{}" * 12_000` (~47 KB) used to trigger
       * "RangeError: Maximum call stack size exceeded" because each
       * framed message caused a recursive call back into handleData().
       *
       * The iterative while-loop fix must process all frames in O(1) stack depth.
       */
      const FRAME_COUNT = 12_000;
      const singleFrame = frame({}); // "2#{}"
      const bigPayload = singleFrame.repeat(FRAME_COUNT);

      expect(() => {
        (jsonSocket as any).handleData(bigPayload);
      }).not.toThrow();

      expect(received).toHaveLength(FRAME_COUNT);
    });

    it('correctly identifies all message payloads in a pipelined burst', () => {
      const messages = Array.from({ length: 500 }, (_, i) => ({ id: i }));
      const payload = messages.map(frame).join('');

      (jsonSocket as any).handleData(payload);

      expect(received).toHaveLength(messages.length);
      messages.forEach((msg, i) => {
        expect(received[i]).toEqual(msg);
      });
    });
  });

  describe('handleData – error cases', () => {
    it('throws CorruptedPacketLengthException for a non-numeric length prefix', () => {
      expect(() => {
        (jsonSocket as any).handleData('abc#{}');
      }).toThrow(CorruptedPacketLengthException);
    });

    it('throws MaxPacketLengthExceededException when buffer exceeds maxBufferSize', () => {
      const tiny = new JsonSocket(socketStub, { maxBufferSize: 5 });
      expect(() => {
        (tiny as any).handleData('123456#');
      }).toThrow(MaxPacketLengthExceededException);
    });

    it('rejects a packet declaring more than maxBufferSize before buffering any of it', () => {
      const errors: string[] = [];
      socketStub.on('error', (message: string) => errors.push(message));
      const tiny = new JsonSocket(socketStub, { maxBufferSize: 10 });
      (tiny as any).handleData('11#{"a"');

      expect(errors).toEqual([
        new MaxPacketLengthExceededException(11).message,
      ]);
      expect(socketStub.destroy).toHaveBeenCalledOnce();
      expect((tiny as any).buffer).toBe('');
      expect((tiny as any).contentLength).toBeNull();
    });

    it('accepts a packet declaring exactly maxBufferSize', () => {
      const json = JSON.stringify({ a: 'xxxx' });
      const tiny = new JsonSocket(socketStub, { maxBufferSize: json.length });
      (tiny as any).handleData(`${json.length}#`);
      (tiny as any).handleData(json);

      expect(received).toEqual([{ a: 'xxxx' }]);
    });

    it('throws CorruptedPacketLengthException for a negative length prefix', () => {
      expect(() => (jsonSocket as any).handleData('-1#{}')).toThrow(
        CorruptedPacketLengthException,
      );
      expect((jsonSocket as any).contentLength).toBeNull();
    });

    it('does not keep data without a delimiter beyond the size of a content length', () => {
      // Every read scans the buffered data for the delimiter, so data that
      // never contains one must not pile up and be scanned again and again.
      const bufferLengths: number[] = [];
      const errors: unknown[] = [];
      for (let i = 0; i < 100; i++) {
        try {
          (jsonSocket as any).handleData('1');
        } catch (err) {
          errors.push(err);
        }
        bufferLengths.push((jsonSocket as any).buffer.length);
      }

      expect(Math.max(...bufferLengths)).toBe(32);
      expect(bufferLengths[32]).toBe(0);
      // Nothing is read after the error
      expect(bufferLengths.slice(32).every(length => length === 0)).toBe(true);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(CorruptedPacketLengthException);
    });

    it('accepts a content length that is split across reads', () => {
      (jsonSocket as any).handleData('1');
      (jsonSocket as any).handleData('0#{"x":1234}');

      expect(received).toEqual([{ x: 1234 }]);
    });

    it('ignores what the peer sends after a corrupted length', () => {
      expect(() => (jsonSocket as any).handleData('bad#')).toThrow(
        CorruptedPacketLengthException,
      );
      // The connection is being closed, and where the next packet starts can
      // no longer be told
      (jsonSocket as any).handleData(frame({ ok: true }));
      expect(received).toHaveLength(0);
      expect((jsonSocket as any).buffer).toBe('');
      expect((jsonSocket as any).contentLength).toBeNull();
    });
  });

  describe('incomplete message timeout', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('drops a connection that goes silent in the middle of a packet', () => {
      const socket = makeSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 1000,
      });

      // A packet declaring far more data than is ever sent.
      (jsonSocket as any).handleData('999999#partial');
      expect(socket.destroy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);

      expect(socket.destroy).toHaveBeenCalled();
      expect(errors).toHaveLength(1);
      expect(errors[0]).toEqual(
        new IncompleteMessageTimeoutException(7, 1000).message,
      );
    });

    it('does not interrupt a slow but progressing transfer', () => {
      const socket = makeSocketStub();
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 1000,
      });

      (jsonSocket as any).handleData('12#');
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(900);
        (jsonSocket as any).handleData('ab');
      }

      // 4500ms elapsed against a 1000ms timeout, but the peer kept sending.
      expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('disarms the timer once the packet is complete', () => {
      const socket = makeSocketStub();
      const received: unknown[] = [];
      socket.on('message', (msg: unknown) => received.push(msg));
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 1000,
      });

      (jsonSocket as any).handleData(frame({ hello: 'world' }));
      vi.advanceTimersByTime(10_000);

      expect(received).toHaveLength(1);
      expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('can be disabled with 0', () => {
      const socket = makeSocketStub();
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 0,
      });

      (jsonSocket as any).handleData('999999#partial');
      vi.advanceTimersByTime(10_000);

      expect(socket.destroy).not.toHaveBeenCalled();
    });
  });

  describe('message receive timeout', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('drops a peer that keeps a packet incomplete by sending a little now and then', () => {
      const socket = makeSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 1000,
        messageReceiveTimeout: 3000,
      });

      (jsonSocket as any).handleData('100#');
      for (let i = 0; i < 3; i++) {
        vi.advanceTimersByTime(900);
        (jsonSocket as any).handleData('a');
      }
      vi.advanceTimersByTime(299);
      expect(socket.destroy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(socket.destroy).toHaveBeenCalledOnce();
      expect(errors).toEqual([
        new MessageReceiveTimeoutException(3, 3000).message,
      ]);
      expect((jsonSocket as any).buffer).toBe('');
    });

    it('gives every packet its own time', () => {
      const socket = makeSocketStub();
      const received: unknown[] = [];
      socket.on('message', (msg: unknown) => received.push(msg));
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 0,
        messageReceiveTimeout: 1000,
      });
      const first = frame({ n: 1 });
      const second = frame({ n: 2 });

      (jsonSocket as any).handleData(first.slice(0, 4));
      vi.advanceTimersByTime(900);
      // Completes the first packet and starts the second one
      (jsonSocket as any).handleData(first.slice(4) + second.slice(0, 4));
      vi.advanceTimersByTime(900);
      (jsonSocket as any).handleData(second.slice(4));
      vi.advanceTimersByTime(10_000);

      expect(received).toEqual([{ n: 1 }, { n: 2 }]);
      expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('does not count the time reading is suspended due to backpressure', () => {
      const socket = makeSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 0,
        messageReceiveTimeout: 1000,
      });

      socket.emit('data', Buffer.from('100#partial'));
      vi.advanceTimersByTime(500);
      socket.write.mockReturnValue(false);
      jsonSocket.sendMessage({ response: 'ok' });
      vi.advanceTimersByTime(5000);
      expect(socket.destroy).not.toHaveBeenCalled();

      socket.emit('drain');
      vi.advanceTimersByTime(499);
      expect(socket.destroy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(socket.destroy).toHaveBeenCalledOnce();
      expect(errors).toEqual([
        new MessageReceiveTimeoutException(7, 1000).message,
      ]);
    });

    it('can be disabled with 0', () => {
      const socket = makeSocketStub();
      const jsonSocket = new JsonSocket(socket, {
        incompleteMessageTimeout: 1000,
        messageReceiveTimeout: 0,
      });

      (jsonSocket as any).handleData('100#');
      for (let i = 0; i < 20; i++) {
        vi.advanceTimersByTime(900);
        (jsonSocket as any).handleData('a');
      }

      expect(socket.destroy).not.toHaveBeenCalled();
    });
  });

  describe('messages sent in one turn', () => {
    const nextTurn = () => new Promise(resolve => setImmediate(resolve));
    let writes: string[];
    let stream: Duplex;

    beforeEach(() => {
      writes = [];
      stream = new Duplex({
        decodeStrings: false,
        read() {},
        write(chunk, _, callback) {
          writes.push(chunk);
          callback();
        },
        writev(chunks, callback) {
          writes.push(chunks.map(({ chunk }) => chunk).join(''));
          callback();
        },
      });
    });

    it('writes them together, in order', async () => {
      const jsonSocket = new JsonSocket(stream as any);

      jsonSocket.sendMessage({ n: 1 });
      await Promise.resolve();
      jsonSocket.sendMessage({ n: 2 });
      jsonSocket.sendMessage({ n: 3 });
      await nextTurn();
      expect(writes).toEqual([
        frame({ n: 1 }) + frame({ n: 2 }) + frame({ n: 3 }),
      ]);

      jsonSocket.sendMessage({ n: 4 });
      await nextTurn();
      expect(writes.slice(1)).toEqual([frame({ n: 4 })]);
    });

    it('writes them before the socket ends', async () => {
      const jsonSocket = new JsonSocket(stream as any);

      jsonSocket.sendMessage({ n: 1 });
      jsonSocket.sendMessage({ n: 2 });
      jsonSocket.end();
      await nextTurn();

      expect(writes).toEqual([frame({ n: 1 }) + frame({ n: 2 })]);
    });

    it.each([
      ['the high-water mark', {}],
      ['maxSendBufferSize', { maxSendBufferSize: 1000 }],
    ])('does not hold back more than %s', async (_, options) => {
      const jsonSocket = new JsonSocket(stream as any, options);
      const pauseSpy = vi.spyOn(stream, 'pause');
      const { writableHighWaterMark } = stream;
      const limit = options.maxSendBufferSize ?? writableHighWaterMark;
      const packet = frame({ text: 'x'.repeat(limit / 4) });

      for (let i = 0; i < 20; i++) {
        jsonSocket.sendMessage({ text: 'x'.repeat(limit / 4) });
        expect(stream.writableLength).toBeLessThan(limit);
      }
      await nextTurn();

      expect(stream.destroyed).toBe(false);
      expect(pauseSpy).not.toHaveBeenCalled();
      expect(writes.join('')).toBe(packet.repeat(20));
      expect(writes.length).toBeLessThan(20);
    });
  });

  describe('write backpressure', () => {
    describe('incomplete packet timeout', () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('should not time out complete frames buffered while responses are backpressured', () => {
        const socket = makeSocketStub();
        const errors: string[] = [];
        socket.on('error', error => errors.push(error));
        socket.write.mockReturnValue(false);
        const jsonSocket = new JsonSocket(socket, {
          incompleteMessageTimeout: 1000,
        });
        const messages: unknown[] = [];
        socket.on('message', message => {
          messages.push(message);
          jsonSocket.sendMessage({ response: 'ok' });
        });
        socket.emit('data', Buffer.from(frame({ n: 1 }) + frame({ n: 2 })));
        expect(messages).toEqual([{ n: 1 }]);
        vi.advanceTimersByTime(2000);
        expect(socket.destroy).not.toHaveBeenCalled();
        expect(errors).toHaveLength(0);
        socket.write.mockReturnValue(true);
        socket.emit('drain');
        expect(messages).toEqual([{ n: 1 }, { n: 2 }]);
        vi.advanceTimersByTime(2000);
        expect(socket.destroy).not.toHaveBeenCalled();
      });

      it('should suspend an existing partial-packet timer and rearm it after drain', () => {
        const socket = makeSocketStub();
        const errors: string[] = [];
        socket.on('error', error => errors.push(error));
        const jsonSocket = new JsonSocket(socket, {
          incompleteMessageTimeout: 1000,
        });
        socket.emit('data', Buffer.from('100#partial'));
        vi.advanceTimersByTime(500);
        socket.write.mockReturnValue(false);
        jsonSocket.sendMessage({ response: 'ok' });
        vi.advanceTimersByTime(2000);
        expect(socket.destroy).not.toHaveBeenCalled();
        socket.emit('drain');
        vi.advanceTimersByTime(999);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(socket.destroy).toHaveBeenCalledOnce();
        expect(errors).toHaveLength(1);
      });
    });

    it('pauses reading when the outgoing buffer is above the high-water mark', () => {
      const socket = makeSocketStub();
      socket.write.mockReturnValue(false);
      const jsonSocket = new JsonSocket(socket);

      jsonSocket.sendMessage({ some: 'payload' });

      expect(socket.pause).toHaveBeenCalled();
    });

    it('does not pause reading while writes are flushed', () => {
      const socket = makeSocketStub();
      socket.write.mockReturnValue(true);
      const jsonSocket = new JsonSocket(socket);

      jsonSocket.sendMessage({ some: 'payload' });

      expect(socket.pause).not.toHaveBeenCalled();
    });

    it('resumes reading once the socket drains', () => {
      const socket = makeSocketStub();
      socket.write.mockReturnValue(false);
      const jsonSocket = new JsonSocket(socket);

      jsonSocket.sendMessage({ some: 'payload' });
      socket.emit('drain');

      expect(socket.resume).toHaveBeenCalled();
    });

    it('stops turning buffered frames into responses until the socket drains', () => {
      const socket = makeSocketStub();
      const received: unknown[] = [];
      const jsonSocket = new JsonSocket(socket);
      // Every inbound message triggers a response that does not flush.
      socket.write.mockReturnValue(false);
      socket.on('message', (msg: unknown) => {
        received.push(msg);
        jsonSocket.sendMessage({ re: msg });
      });

      // Three pipelined requests arriving in a single read event.
      (jsonSocket as any).handleData(
        frame({ n: 1 }) + frame({ n: 2 }) + frame({ n: 3 }),
      );

      expect(received).toHaveLength(1);
      expect(socket.pause).toHaveBeenCalled();

      socket.write.mockReturnValue(true);
      socket.emit('drain');

      expect(received).toHaveLength(3);
    });

    it('keeps reading when "pauseOnBackpressure" is false', () => {
      const socket = makeSocketStub();
      const received: unknown[] = [];
      const jsonSocket = new JsonSocket(socket, { pauseOnBackpressure: false });
      socket.write.mockReturnValue(false);
      socket.on('message', (msg: unknown) => {
        received.push(msg);
        jsonSocket.sendMessage({ re: msg });
      });

      (jsonSocket as any).handleData(
        frame({ n: 1 }) + frame({ n: 2 }) + frame({ n: 3 }),
      );

      expect(received).toHaveLength(3);
      expect(socket.pause).not.toHaveBeenCalled();
    });
  });

  describe('pauseMessages', () => {
    it('emits no further frame of a read until messages are resumed', () => {
      socketStub.on('message', () => {
        if (received.length === 2) {
          jsonSocket.pauseMessages();
        }
      });

      (jsonSocket as any).handleData(
        frame({ n: 1 }) + frame({ n: 2 }) + frame({ n: 3 }) + frame({ n: 4 }),
      );
      expect(received).toEqual([{ n: 1 }, { n: 2 }]);

      jsonSocket.resumeMessages();
      expect(received).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
    });

    it('keeps what is read while frames wait apart from them, in order', () => {
      const third = frame({ n: 3 });
      jsonSocket.pauseMessages();
      (jsonSocket as any).handleData(
        frame({ n: 1 }) + frame({ n: 2 }) + third.slice(0, 4),
      );
      const waiting = (jsonSocket as any).buffer;

      (jsonSocket as any).handleData(third.slice(4) + frame({ n: 4 }));
      // Appending a read to the waiting frames would have the engine copy
      // all of them each time one is taken off
      expect((jsonSocket as any).buffer).toBe(waiting);
      expect(received).toEqual([]);

      jsonSocket.resumeMessages();
      expect(received).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
      expect((jsonSocket as any).heldData).toBe('');
    });

    it('keeps the order of what is read while held again before the rest is taken in', () => {
      socketStub.on('message', (msg: { n: number }) => {
        if (msg.n === 2) {
          jsonSocket.pauseMessages();
        }
      });
      jsonSocket.pauseMessages();
      (jsonSocket as any).handleData(frame({ n: 1 }) + frame({ n: 2 }));
      (jsonSocket as any).handleData(frame({ n: 3 }));

      jsonSocket.resumeMessages();
      expect(received).toEqual([{ n: 1 }, { n: 2 }]);
      (jsonSocket as any).handleData(frame({ n: 4 }));

      jsonSocket.resumeMessages();
      expect(received).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
    });

    it('keeps reading until more than maxBufferSize characters wait', () => {
      const socket = makeSocketStub();
      const jsonSocket = new JsonSocket(socket, { maxBufferSize: 100 });
      const messages: unknown[] = [];
      socket.on('message', (msg: unknown) => messages.push(msg));
      const packet = frame({ text: 'x'.repeat(30) }); // 46 characters

      jsonSocket.pauseMessages();
      (jsonSocket as any).handleData(packet + packet);
      // A peer that leaves is still noticed
      expect(socket.pause).not.toHaveBeenCalled();

      (jsonSocket as any).handleData(packet);
      expect(socket.pause).toHaveBeenCalledOnce();
      expect(messages).toEqual([]);

      jsonSocket.resumeMessages();
      expect(socket.resume).toHaveBeenCalledOnce();
      expect(messages).toHaveLength(3);
    });

    it('does not time out complete frames that wait to be emitted', () => {
      vi.useFakeTimers();
      try {
        const socket = makeSocketStub();
        // Only "drainTimeout" bounds how long they wait
        const jsonSocket = new JsonSocket(socket, { drainTimeout: 0 });
        jsonSocket.pauseMessages();
        socket.emit('data', Buffer.from(frame({ n: 1 })));

        // The peer waits for its replies meanwhile
        vi.advanceTimersByTime(600_000);
        expect(socket.destroy).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not count the time messages are paused against the peer', () => {
      vi.useFakeTimers();
      try {
        const socket = makeSocketStub();
        const jsonSocket = new JsonSocket(socket, {
          incompleteMessageTimeout: 1000,
          messageReceiveTimeout: 3000,
        });
        socket.emit('data', Buffer.from('100#partial'));
        vi.advanceTimersByTime(500);

        jsonSocket.pauseMessages();
        vi.advanceTimersByTime(10_000);
        expect(socket.destroy).not.toHaveBeenCalled();

        jsonSocket.resumeMessages();
        vi.advanceTimersByTime(999);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(socket.destroy).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    describe('while reading is suspended', () => {
      const packet = frame({ text: 'x'.repeat(100) });

      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('drops a peer none of whose messages settles for drainTimeout', () => {
        const socket = makeSocketStub();
        const errors: string[] = [];
        socket.on('error', (message: string) => errors.push(message));
        const jsonSocket = new JsonSocket(socket, {
          maxBufferSize: 100,
          drainTimeout: 1000,
        });
        jsonSocket.pauseMessages();
        (jsonSocket as any).handleData(packet);
        expect(socket.pause).toHaveBeenCalledOnce();

        // With reading suspended, a peer that left would not be noticed
        vi.advanceTimersByTime(999);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);

        expect(socket.destroy).toHaveBeenCalledOnce();
        expect(errors).toEqual([
          new PendingMessagesTimeoutException(packet.length, 1000).message,
        ]);
      });

      it('drops a peer whose messages wait below maxBufferSize while none of the pending ones settles for drainTimeout', () => {
        const socket = makeSocketStub();
        const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });
        jsonSocket.pauseMessages();
        (jsonSocket as any).handleData(packet);
        expect(socket.pause).not.toHaveBeenCalled();

        vi.advanceTimersByTime(999);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(socket.destroy).toHaveBeenCalledOnce();
      });

      it('keeps a held peer that has nothing waiting', () => {
        const socket = makeSocketStub();
        const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });
        jsonSocket.pauseMessages();

        vi.advanceTimersByTime(10_000);
        expect(socket.destroy).not.toHaveBeenCalled();
      });

      it('restarts the timer whenever a message is resumed', () => {
        const socket = makeSocketStub();
        const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });
        socket.on('message', () => jsonSocket.pauseMessages());
        jsonSocket.pauseMessages();
        (jsonSocket as any).handleData(packet + packet + packet);

        for (let i = 0; i < 2; i++) {
          vi.advanceTimersByTime(900);
          jsonSocket.resumeMessages();
        }
        vi.advanceTimersByTime(999);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(socket.destroy).toHaveBeenCalledOnce();
      });

      it('keeps a peer whose messages are resumed in time', () => {
        const socket = makeSocketStub();
        const jsonSocket = new JsonSocket(socket, {
          maxBufferSize: 100,
          drainTimeout: 1000,
        });
        jsonSocket.pauseMessages();
        (jsonSocket as any).handleData(packet);
        vi.advanceTimersByTime(500);
        jsonSocket.resumeMessages();

        vi.advanceTimersByTime(10_000);
        expect(socket.destroy).not.toHaveBeenCalled();
      });

      it('keeps the peer when drainTimeout is 0', () => {
        const socket = makeSocketStub();
        const jsonSocket = new JsonSocket(socket, {
          maxBufferSize: 100,
          drainTimeout: 0,
        });
        jsonSocket.pauseMessages();
        (jsonSocket as any).handleData(packet);

        vi.advanceTimersByTime(600_000);
        expect(socket.destroy).not.toHaveBeenCalled();
      });
    });

    it('drops the frames waiting once the connection is torn down', () => {
      jsonSocket.pauseMessages();
      (jsonSocket as any).handleData(frame({ n: 1 }));
      socketStub.destroyed = true;

      jsonSocket.resumeMessages();
      expect(received).toEqual([]);
    });

    it('still emits the frames of a peer that ended the connection after them', () => {
      jsonSocket.pauseMessages();
      (jsonSocket as any).handleData(frame({ n: 1 }) + frame({ n: 2 }));
      socketStub.readableEnded = true;
      socketStub.destroyed = true;
      socketStub.emit('close');

      jsonSocket.resumeMessages();
      expect(received).toEqual([{ n: 1 }, { n: 2 }]);
    });

    it('emits nothing while the outgoing buffer is still backed up', () => {
      (jsonSocket as any).handleData(frame({ n: 1 }));
      jsonSocket.pauseMessages();
      (jsonSocket as any).handleData(frame({ n: 2 }));
      socketStub.write.mockReturnValue(false);
      jsonSocket.sendMessage({ some: 'payload' });
      expect(socketStub.pause).toHaveBeenCalledOnce();

      jsonSocket.resumeMessages();
      expect(socketStub.resume).not.toHaveBeenCalled();
      expect(received).toEqual([{ n: 1 }]);

      socketStub.emit('drain');
      expect(socketStub.resume).toHaveBeenCalledOnce();
      expect(received).toEqual([{ n: 1 }, { n: 2 }]);
    });

    it('emits nothing after a drain while messages are paused', () => {
      socketStub.write.mockReturnValue(false);
      jsonSocket.sendMessage({ some: 'payload' });
      jsonSocket.pauseMessages();
      socketStub.emit('drain');
      // Reading goes on while fewer than maxBufferSize characters wait
      expect(socketStub.resume).toHaveBeenCalledOnce();

      (jsonSocket as any).handleData(frame({ n: 1 }));
      expect(received).toEqual([]);

      jsonSocket.resumeMessages();
      expect(received).toEqual([{ n: 1 }]);
    });
  });

  describe('max send buffer size', () => {
    it('drops a peer that lets responses pile up beyond the limit', () => {
      const socket = makeSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      socket.write.mockImplementation(() => {
        socket.writableLength = 2048;
        return false;
      });
      const jsonSocket = new JsonSocket(socket, { maxSendBufferSize: 1024 });

      jsonSocket.sendMessage({ some: 'payload' });

      expect(socket.destroy).toHaveBeenCalled();
      expect(errors).toHaveLength(1);
      expect(errors[0]).toEqual(
        new MaxSendBufferSizeExceededException(2048, 1024).message,
      );
    });

    it('leaves a peer that stays within the limit alone', () => {
      const socket = makeSocketStub();
      socket.write.mockImplementation(() => {
        socket.writableLength = 512;
        return false;
      });
      const jsonSocket = new JsonSocket(socket, { maxSendBufferSize: 1024 });

      jsonSocket.sendMessage({ some: 'payload' });

      expect(socket.destroy).not.toHaveBeenCalled();
      expect(socket.pause).toHaveBeenCalled();
    });

    it('can be disabled with 0', () => {
      const socket = makeSocketStub();
      socket.write.mockImplementation(() => {
        socket.writableLength = 1024 * 1024 * 1024;
        return false;
      });
      const jsonSocket = new JsonSocket(socket, { maxSendBufferSize: 0 });

      jsonSocket.sendMessage({ some: 'payload' });

      expect(socket.destroy).not.toHaveBeenCalled();
    });
  });

  describe('drain timeout', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // Every write stays queued until a test lets some of it be written out.
    function makeUnreadSocketStub() {
      const socket = makeSocketStub();
      socket.write.mockImplementation((data: string) => {
        socket.writableLength += data.length;
        return false;
      });
      return socket;
    }

    it('drops a peer that reads none of its responses', () => {
      const socket = makeUnreadSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });

      jsonSocket.sendMessage({ some: 'payload' });
      vi.advanceTimersByTime(999);
      expect(socket.destroy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(socket.destroy).toHaveBeenCalledOnce();
      expect(errors).toEqual([
        new DrainTimeoutException(frame({ some: 'payload' }).length, 1000)
          .message,
      ]);
    });

    it('is enabled by default, with 30 seconds', () => {
      const socket = makeUnreadSocketStub();
      socket.on('error', () => {});
      const jsonSocket = new JsonSocket(socket);

      jsonSocket.sendMessage({ some: 'payload' });
      vi.advanceTimersByTime(29_999);
      expect(socket.destroy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(socket.destroy).toHaveBeenCalledOnce();
    });

    it('gives a peer that keeps reading, however slowly, more time', () => {
      const socket = makeUnreadSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });
      const response = { some: 'payload' };

      for (let i = 0; i < 5; i++) {
        jsonSocket.sendMessage(response);
      }
      for (let i = 0; i < 4; i++) {
        // One more response is written out to the peer in every period
        socket.writableLength -= frame(response).length;
        vi.advanceTimersByTime(1000);
      }

      // 4000ms elapsed against a 1000ms timeout, but the peer kept reading.
      expect(socket.destroy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(socket.destroy).toHaveBeenCalledOnce();
      expect(errors).toHaveLength(1);
    });

    it('only counts what is written out, not responses queued meanwhile', () => {
      const socket = makeUnreadSocketStub();
      socket.on('error', () => {});
      const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });

      jsonSocket.sendMessage({ n: 1 });
      // The first response is written out, but a larger one queues up behind
      socket.writableLength -= frame({ n: 1 }).length;
      jsonSocket.sendMessage({ n: 2, padding: 'x'.repeat(100) });
      vi.advanceTimersByTime(1000);
      expect(socket.destroy).not.toHaveBeenCalled();

      // More responses queue up, but none is written out
      jsonSocket.sendMessage({ n: 3 });
      vi.advanceTimersByTime(1000);
      expect(socket.destroy).toHaveBeenCalledOnce();
    });

    it('disarms the timer once the socket drains', () => {
      const socket = makeUnreadSocketStub();
      const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });

      jsonSocket.sendMessage({ some: 'payload' });
      socket.writableLength = 0;
      socket.emit('drain');
      vi.advanceTimersByTime(10_000);

      expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('disarms the timer when the socket closes', () => {
      const socket = makeUnreadSocketStub();
      const errors: string[] = [];
      socket.on('error', (message: string) => errors.push(message));
      const jsonSocket = new JsonSocket(socket, { drainTimeout: 1000 });

      jsonSocket.sendMessage({ some: 'payload' });
      socket.emit('close');
      vi.advanceTimersByTime(10_000);

      expect(socket.destroy).not.toHaveBeenCalled();
      expect(errors).toHaveLength(0);
    });

    it('can be disabled with 0', () => {
      const socket = makeUnreadSocketStub();
      const jsonSocket = new JsonSocket(socket, { drainTimeout: 0 });

      jsonSocket.sendMessage({ some: 'payload' });
      vi.advanceTimersByTime(60_000);

      expect(socket.destroy).not.toHaveBeenCalled();
    });

    it('does not apply when "pauseOnBackpressure" is false', () => {
      const socket = makeUnreadSocketStub();
      const jsonSocket = new JsonSocket(socket, {
        drainTimeout: 1000,
        pauseOnBackpressure: false,
      });

      jsonSocket.sendMessage({ some: 'payload' });
      vi.advanceTimersByTime(10_000);

      expect(socket.destroy).not.toHaveBeenCalled();
    });
  });
});
