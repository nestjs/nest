import {
  MAX_PARAM_LENGTH,
  PARAM_TOO_LONG,
  type RouteHandler,
  RouteTable,
} from '../../router/route-table.js';

function handler(): RouteHandler {
  return () => {};
}

// Path matchers are RegExps (path-to-regexp)
function countRegexExecutions(fn: () => void) {
  const { exec } = RegExp.prototype;
  let count = 0;
  RegExp.prototype.exec = function (this: RegExp, input: string) {
    count++;
    return exec.call(this, input);
  };
  try {
    fn();
  } finally {
    RegExp.prototype.exec = exec;
  }
  return count;
}

describe('RouteTable', () => {
  let table: RouteTable;

  beforeEach(() => {
    table = new RouteTable();
  });

  describe('matching', () => {
    it('should match static paths', () => {
      const users = handler();
      table.add('GET', '/users', users);

      expect(table.lookup('GET', '/users')).toEqual({
        handlers: [users],
        params: {},
        seqs: [0],
      });
      expect(table.lookup('GET', '/users/1')).toBeNull();
      expect(table.lookup('GET', '/user')).toBeNull();
    });

    it('should not match a path that does not start with "/"', () => {
      table.add('GET', '/admin/users', handler());
      table.add('GET', '/admin/:id', handler());
      table.add('GET', '/files{.:ext}', handler());
      table.add(null, '/', handler());

      expect(table.lookup('GET', '/admin/users')).not.toBeNull();
      // find-my-way would read the "*" as the leading "/"
      expect(table.lookup('GET', '*admin/users')).toBeNull();
      expect(table.lookup('GET', 'xadmin/1')).toBeNull();
      expect(table.lookup('GET', '*files.json')).toBeNull();
      expect(table.lookup('OPTIONS', '*')).toBeNull();
      expect(table.lookup('GET', '')).toBeNull();
    });

    it('should only match the registered method', () => {
      table.add('POST', '/users', handler());

      expect(table.lookup('POST', '/users')).not.toBeNull();
      expect(table.lookup('GET', '/users')).toBeNull();
      expect(table.lookup('PUT', '/users')).toBeNull();
    });

    it('should match HEAD requests with GET routes', () => {
      const get = handler();
      table.add('GET', '/users', get);

      expect(table.lookup('HEAD', '/users')?.handlers).toEqual([get]);
    });

    it('should prefer a HEAD route over the GET route', () => {
      const get = handler();
      const head = handler();
      table.add('GET', '/users', get);
      table.add('HEAD', '/users', head);

      expect(table.lookup('HEAD', '/users')?.handlers).toEqual([head]);
    });

    it('should ignore a trailing slash', () => {
      table.add('GET', '/users', handler());
      table.add('GET', '/posts/', handler());

      expect(table.lookup('GET', '/users/')).not.toBeNull();
      expect(table.lookup('GET', '/posts')).not.toBeNull();
    });

    it('should prefer the most specific route, whatever the registration order', () => {
      const byId = handler();
      const me = handler();
      table.add('GET', '/users/:id', byId);
      table.add('GET', '/users/me', me);

      expect(table.lookup('GET', '/users/me')?.handlers).toEqual([me]);
      expect(table.lookup('GET', '/users/1')?.handlers).toEqual([byId]);
    });

    it('should prefer a more specific route over a catch-all for every method registered before it', () => {
      const all = handler();
      const cats = handler();
      const cat = handler();
      table.add(null, '/*path', all);
      table.add('GET', '/cats', cats);
      table.add('GET', '/cats/:id', cat);

      expect(table.lookup('GET', '/cats')?.handlers).toEqual([cats]);
      expect(table.lookup('GET', '/cats/1')?.handlers).toEqual([cat]);
      expect(table.lookup('HEAD', '/cats')?.handlers).toEqual([cats]);
      expect(table.lookup('POST', '/cats')?.handlers).toEqual([all]);
      expect(table.lookup('GET', '/dogs')?.handlers).toEqual([all]);
    });

    it('should prefer a more specific route for every method over a catch-all registered before it', () => {
      const get = handler();
      const all = handler();
      table.add('GET', '/*path', get);
      table.add(null, '/health', all);

      expect(table.lookup('GET', '/health')?.handlers).toEqual([all]);
      expect(table.lookup('GET', '/other')?.handlers).toEqual([get]);
    });

    it('should prefer a more specific GET route over a HEAD catch-all, as Fastify does', () => {
      const head = handler();
      const cats = handler();
      table.add('HEAD', '/*path', head);
      table.add('GET', '/cats', cats);

      expect(table.lookup('HEAD', '/cats')?.handlers).toEqual([cats]);
      expect(table.lookup('HEAD', '/dogs')?.handlers).toEqual([head]);
    });
  });

  describe('parameters', () => {
    it('should extract named parameters', () => {
      table.add('GET', '/users/:id/posts/:postId', handler());

      expect(table.lookup('GET', '/users/1/posts/2')?.params).toEqual({
        id: '1',
        postId: '2',
      });
    });

    it('should decode parameters, including the reserved characters', () => {
      table.add('GET', '/files/:name', handler());

      // The routing path keeps "%2F" encoded (see getRoutingPath())
      expect(table.lookup('GET', '/files/a%2Fb')?.params).toEqual({
        name: 'a/b',
      });
    });

    it('should not match an empty parameter', () => {
      table.add('GET', '/users/:id/profile', handler());
      table.add('GET', '/posts/:id', handler());

      expect(table.lookup('GET', '/users//profile')).toBeNull();
      expect(table.lookup('GET', '/posts/')).toBeNull();
    });

    // As with Fastify, rather than the next route in registration order (as
    // Express would try them), which may be less specific
    it('should not match when the most specific route leaves a parameter of a mixed segment empty', () => {
      table.add('GET', '/docs/:name.:ext', handler());
      table.add('GET', '/docs/*path', handler());
      table.add('GET', '/files/:name.:ext', handler());
      table.add(null, '/{*path}', handler());
      table.add('GET', '/ext/:file', handler());
      table.add('GET', '/ext/:file.:ext', handler());

      expect(table.lookup('GET', '/docs/.env')).toBeNull();
      expect(table.lookup('GET', '/files/.env')).toBeNull();
      expect(table.lookup('GET', '/ext/.b')).toBeNull();
      expect(table.lookup('GET', '/ext/a')?.seqs).toEqual([4]);
    });

    it('should match the most specific route without its optional group when it would leave a parameter empty', () => {
      const catchAll = handler();
      const page = handler();
      table.add('GET', '/docs/*path', catchAll);
      table.add('GET', '/docs/:page{.:format}', page);

      expect(table.lookup('GET', '/docs/.env')).toEqual({
        handlers: [page],
        params: { page: '.env' },
        seqs: [1],
      });
      expect(table.lookup('GET', '/docs/plan.')?.params).toEqual({
        page: 'plan.',
      });
      expect(table.lookup('GET', '/docs/drafts/plan.md')?.handlers).toEqual([
        catchAll,
      ]);
    });

    it('should not match a route matched with path-to-regexp only instead', () => {
      // "{*any}" does not start with "/" (see toFindMyWayPath())
      table.add(null, '{*any}', handler());
      table.add('GET', '/docs/:name.:ext', handler());

      expect(table.lookup('GET', '/docs/.env')).toBeNull();
      expect(table.lookup('GET', '/docs/a.b')?.seqs).toEqual([1]);
    });

    // As with Fastify: Express would try "/users/*rest" next
    it('should not match when the most specific route leaves a whole segment empty', () => {
      const rest = handler();
      table.add('GET', '/users/:id/profile', handler());
      table.add('GET', '/users/*rest', rest);

      expect(table.lookup('GET', '/users//profile')).toBeNull();
      expect(table.lookup('GET', '/users/1/profile')?.seqs).toEqual([0]);
      expect(table.lookup('GET', '/users//other')).toEqual({
        handlers: [rest],
        params: { rest: ['', 'other'] },
        seqs: [1],
      });
    });

    it('should not match a less specific route registered before for a path with an empty segment', () => {
      table.add('GET', '/{*path}', handler());
      table.add('GET', '/docs/*rest', handler());
      table.add('GET', '/docs/:id/edit', handler());

      expect(table.lookup('GET', '/docs//edit')).toBeNull();
    });

    it('should not match a less specific route registered before when the most specific one leaves its wildcard empty in a path with an empty segment', () => {
      table.add('GET', '/documents/*path', handler());
      table.add('GET', '/documents/:section/:book{/*page}', handler());
      table.add('GET', '/files/*path', handler());
      table.add('GET', '/files/:id/*rest', handler());

      expect(table.lookup('GET', '/documents/public/handbook//')?.seqs).toEqual(
        [1],
      );
      expect(table.lookup('GET', '/files/a//')?.seqs).toEqual([3]);
      // Without an empty segment, as before
      expect(table.lookup('GET', '/documents/public/handbook/')?.seqs).toEqual([
        1,
      ]);
      expect(table.lookup('GET', '/files/a/')?.seqs).toEqual([2]);
    });

    it('should match "//" with a "/" route sharing its record with a root optional group', () => {
      const root = handler();
      // Not in the record of "/": "/*path" needs a character after the "/"
      table.add('GET', '/*path', handler());
      table.add('GET', '{/:locale}', handler());
      table.add('GET', '/', root);

      expect(table.lookup('GET', '//')?.handlers).toEqual([root]);
    });

    it('should only try the routes that can match an empty segment', () => {
      for (let i = 0; i < 1000; i++) {
        table.add('GET', `/:tenant/res${i}/:id`, handler());
        table.add('GET', `/:tenant/res${i}/:id/profile`, handler());
      }
      const files = handler();
      table.add('GET', '/:tenant/files/*path', files);
      // Compiles the path-to-regexp matchers it needs
      table.lookup('GET', '/acme/res500//profile');

      let found: unknown;
      const count = countRegexExecutions(() => {
        found = table.lookup('GET', '/acme/res500//profile');
      });

      expect(found).toBeNull();
      expect(count).toBeLessThan(5);
      expect(table.lookup('GET', '/acme/files//a')?.handlers).toEqual([files]);
    });

    it('should not try the other routes for "/" with a parameter at the root', () => {
      for (let i = 0; i < 100; i++) {
        table.add('GET', `/:tenant/res${i}`, handler());
      }
      table.add('GET', '/:tenant', handler());

      let found: unknown;
      const count = countRegexExecutions(() => {
        found = table.lookup('GET', '/');
      });

      expect(found).toBeNull();
      expect(count).toBe(0);
    });

    it('should split a wildcard into path segments', () => {
      table.add('GET', '/files/*path', handler());

      expect(table.lookup('GET', '/files/a/b.txt')?.params).toEqual({
        path: ['a', 'b.txt'],
      });
    });

    it('should keep an encoded "/" within its wildcard segment', () => {
      table.add('GET', '/files/*path', handler());

      // As path-to-regexp (and Express) do: split first, then decode
      expect(table.lookup('GET', '/files/a%2Fb/c')?.params).toEqual({
        path: ['a/b', 'c'],
      });
    });

    it('should only decode the parameters and wildcard segments that are escaped', () => {
      table.add('GET', '/files/*path', handler());
      // Matched with path-to-regexp
      table.add('GET', '/raw/*path/end', handler());
      const decode = vi.spyOn(globalThis, 'decodeURIComponent');

      try {
        expect(table.lookup('GET', '/files/css/app.min.css')?.params).toEqual({
          path: ['css', 'app.min.css'],
        });
        expect(table.lookup('GET', '/raw/a/b/end')?.params).toEqual({
          path: ['a', 'b'],
        });
        expect(decode).not.toHaveBeenCalled();

        expect(table.lookup('GET', '/files/c%20d/e')?.params).toEqual({
          path: ['c d', 'e'],
        });
        expect(table.lookup('GET', '/raw/a%2Fb/end')?.params).toEqual({
          path: ['a/b'],
        });
        expect(decode).toHaveBeenCalledTimes(2);
      } finally {
        decode.mockRestore();
      }
    });

    it('should include a trailing slash in a wildcard, as path-to-regexp does', () => {
      table.add('GET', '/files/*path', handler());
      table.add('GET', '/tags/v-*rest', handler());

      expect(table.lookup('GET', '/files/a/b/')?.params).toEqual({
        path: ['a', 'b', ''],
      });
      expect(table.lookup('GET', '/files//')?.params).toEqual({
        path: ['', ''],
      });
      expect(table.lookup('GET', '/tags/v-1/')?.params).toEqual({
        rest: ['1', ''],
      });
    });

    it('should not match an empty wildcard', () => {
      table.add('GET', '/files/*path', handler());

      expect(table.lookup('GET', '/files/')).toBeNull();
      expect(table.lookup('GET', '/files')).toBeNull();
    });

    it('should leave the text before a wildcard in its segment out of it', () => {
      table.add('GET', '/files/v-*rest', handler());
      // The Express 4 "ab*cd" example, as path-to-regexp 8 reads it
      table.add('GET', '/ab*cd', handler());

      expect(table.lookup('GET', '/files/v-abc/def')?.params).toEqual({
        rest: ['abc', 'def'],
      });
      expect(table.lookup('GET', '/abxyz')?.params).toEqual({ cd: ['xyz'] });
    });

    it('should not match the text before a wildcard alone', () => {
      table.add('GET', '/files/v-*rest', handler());
      table.add('GET', '/ab*cd', handler());

      // As path-to-regexp, so a route cannot run without its middleware
      expect(table.lookup('GET', '/files/v-')).toBeNull();
      expect(table.lookup('GET', '/ab')).toBeNull();
    });

    it('should try the other routes for the text before a wildcard alone', () => {
      const id = handler();
      table.add('GET', '/files/v-*rest', handler());
      table.add('GET', '/files/:id', id);

      expect(table.lookup('GET', '/files/v-')).toEqual({
        handlers: [id],
        params: { id: 'v-' },
        seqs: [1],
      });
    });

    it('should prefer a wildcard after text over a parameter of the segment', () => {
      const id = handler();
      const rest = handler();
      table.add('GET', '/files/:id', id);
      table.add('GET', '/files/v-*rest', rest);

      expect(table.lookup('GET', '/files/v-abc')?.handlers).toEqual([rest]);
      expect(table.lookup('GET', '/files/abc')?.handlers).toEqual([id]);
    });

    it('should match a wildcard after a parameter of its segment', () => {
      table.add('GET', '/tags/:id-*rest', handler());

      expect(table.lookup('GET', '/tags/12-a/b')?.params).toEqual({
        id: '12',
        rest: ['a', 'b'],
      });
      expect(table.lookup('GET', '/tags/12-')).toBeNull();
    });

    it('should read the parameter name up to the text that follows it', () => {
      table.add('GET', '/users/:id@profile', handler());
      table.add('GET', '/tabs/:id~:tab', handler());
      table.add('GET', '/files/:name.:ext', handler());

      expect(table.lookup('GET', '/users/1@profile')?.params).toEqual({
        id: '1',
      });
      expect(table.lookup('GET', '/tabs/1~posts')?.params).toEqual({
        id: '1',
        tab: 'posts',
      });
      expect(table.lookup('GET', '/files/report.pdf')?.params).toEqual({
        name: 'report',
        ext: 'pdf',
      });
    });

    it('should support quoted parameter names', () => {
      table.add('GET', '/files/:"file-name"', handler());

      expect(table.lookup('GET', '/files/a')?.params).toEqual({
        'file-name': 'a',
      });
    });
  });

  describe('parameter length', () => {
    const value = (length: number) => 'x'.repeat(length);

    it(`should match parameters of up to ${MAX_PARAM_LENGTH} characters`, () => {
      table.add('GET', '/users/:id', handler());

      expect(MAX_PARAM_LENGTH).toBe(100);
      expect(table.lookup('GET', `/users/${value(100)}`)?.params).toEqual({
        id: value(100),
      });
      expect(table.lookup('GET', `/users/${value(101)}`)).toBe(PARAM_TOO_LONG);
    });

    it('should count the decoded characters', () => {
      table.add('GET', '/users/:id', handler());

      // 100 characters once decoded, 300 encoded
      expect(table.lookup('GET', `/users/${'%2F'.repeat(100)}`)).not.toBeNull();
      expect(table.lookup('GET', `/users/${'%2F'.repeat(101)}`)).toBe(
        PARAM_TOO_LONG,
      );
    });

    it('should apply the same limit to routes matched with path-to-regexp', () => {
      // A wildcard that is not the last token is beyond find-my-way
      table.add('GET', '/a/*rest/end/:id', handler());

      expect(table.lookup('GET', `/a/b/end/${value(100)}`)).not.toBeNull();
      expect(table.lookup('GET', `/a/b/end/${value(101)}`)).toBe(
        PARAM_TOO_LONG,
      );
    });

    it('should return null rather than PARAM_TOO_LONG when no route would match anyway', () => {
      table.add('GET', '/users/:id', handler());

      expect(table.lookup('GET', `/posts/${value(101)}`)).toBeNull();
      expect(table.lookup('POST', `/users/${value(101)}`)).toBeNull();
    });

    it('should report too-long parameters of GET routes for HEAD and of routes for every method', () => {
      table.add('GET', '/users/:id', handler());
      table.add(null, '/posts/:id', handler());

      expect(table.lookup('HEAD', `/users/${value(101)}`)).toBe(PARAM_TOO_LONG);
      expect(table.lookup('DELETE', `/posts/${value(101)}`)).toBe(
        PARAM_TOO_LONG,
      );
    });

    it('should take the limit from the maxParamLength option', () => {
      const custom = new RouteTable({ maxParamLength: 200 });
      custom.add('GET', '/users/:id', handler());
      custom.add('GET', '/a/*rest/end/:id', handler());

      expect(custom.lookup('GET', `/users/${value(200)}`)).not.toBe(
        PARAM_TOO_LONG,
      );
      expect(custom.lookup('GET', `/users/${value(201)}`)).toBe(PARAM_TOO_LONG);
      expect(custom.lookup('GET', `/a/b/end/${value(200)}`)).not.toBe(
        PARAM_TOO_LONG,
      );
      expect(custom.lookup('GET', `/a/b/end/${value(201)}`)).toBe(
        PARAM_TOO_LONG,
      );
    });

    it('should fall through to another matching route', () => {
      const byId = handler();
      const catchAll = handler();
      table.add('GET', '/users/:id', byId);
      table.add('GET', '/users/*rest', catchAll);

      expect(table.lookup('GET', `/users/${value(101)}`)?.handlers).toEqual([
        catchAll,
      ]);
    });

    it('should not limit wildcards', () => {
      table.add('GET', '/files/*path', handler());

      expect(table.lookup('GET', `/files/${value(500)}`)?.params.path).toEqual([
        value(500),
      ]);
    });
  });

  describe('optional groups', () => {
    it('should match a path with and without the optional part', () => {
      table.add('GET', '/users{/:id}', handler());

      expect(table.lookup('GET', '/users')?.params).toEqual({});
      expect(table.lookup('GET', '/users/1')?.params).toEqual({ id: '1' });
    });

    it('should fill the earlier group first, as path-to-regexp does', () => {
      table.add('GET', '/a{/:x}{/:y}', handler());

      expect(table.lookup('GET', '/a/1')?.params).toEqual({ x: '1' });
      expect(table.lookup('GET', '/a/1/2')?.params).toEqual({
        x: '1',
        y: '2',
      });
    });

    it('should still match a path with more groups than it expands', () => {
      table.add('GET', '/a{/b}{/c}{/d}{/e}{/f}{/g}{/h}', handler());

      expect(table.lookup('GET', '/a')).not.toBeNull();
      expect(table.lookup('GET', '/a/b/h')).not.toBeNull();
      expect(table.lookup('GET', '/a/h/b')).toBeNull();
    });

    it('should match without the group when the group would leave a parameter empty', () => {
      table.add('GET', '/ext/:file{.:ext}', handler());
      table.add('GET', '/grp/:a{-:b}', handler());

      // "/ext/:file.:ext" would leave "file" empty, "/ext/:file" matches
      expect(table.lookup('GET', '/ext/.gitignore')?.params).toEqual({
        file: '.gitignore',
      });
      expect(table.lookup('GET', '/grp/x-')?.params).toEqual({ a: 'x-' });
      expect(table.lookup('GET', '/ext/a.b')?.params).toEqual({
        file: 'a',
        ext: 'b',
      });
    });

    it.each(['{/:id}', '{/:a}{/:b}', '{/admin}'])(
      'should not match %s on "//", as Express does not',
      path => {
        table.add('GET', path, handler());

        // Without its groups, the route is "/" for find-my-way, which also
        // serves "//" with it, while path-to-regexp (and so the middleware
        // of the route) does not match that path
        expect(table.lookup('GET', '/')?.params).toEqual({});
        expect(table.lookup('GET', '//')).toBeNull();
        expect(table.lookup('HEAD', '//')).toBeNull();
      },
    );

    it('should still match "//" with a "/" route registered next to such a route', () => {
      const optional = handler();
      const root = handler();
      table.add('GET', '{/:id}', optional);
      table.add('GET', '/', root);

      expect(table.lookup('GET', '/')?.handlers).toEqual([optional, root]);
      expect(table.lookup('GET', '/5/')?.handlers).toEqual([optional]);
      // As with Express, whose "/" matches "//" as well
      expect(table.lookup('GET', '//')).toEqual({
        handlers: [root],
        params: {},
        seqs: [1],
      });
    });

    it('should match "//" with a route whose own path matches it', () => {
      table.add('GET', '/{:id}', handler());

      expect(table.lookup('GET', '//')).not.toBeNull();
    });
  });

  describe('paths find-my-way cannot express', () => {
    it.each([
      ['registered after', false],
      ['registered before', true],
    ])(
      'should prefer such a route to a parameter or wildcard taking its whole segment (%s)',
      (_, preciseFirst) => {
        const precise = handler();
        const id = handler();
        const rest = handler();
        if (preciseFirst) {
          table.add('GET', '/a/:name@:host', precise);
        }
        table.add('GET', '/a/:id', id);
        table.add('GET', '/b/*path', rest);
        table.add('GET', '/b/:from~:to', precise);
        if (!preciseFirst) {
          table.add('GET', '/a/:name@:host', precise);
        }

        expect(table.lookup('GET', '/a/team@x')).toMatchObject({
          handlers: [precise],
          params: { name: 'team', host: 'x' },
        });
        expect(table.lookup('GET', '/a/5')?.handlers).toEqual([id]);
        expect(table.lookup('GET', '/b/1~2')?.handlers).toEqual([precise]);
        expect(table.lookup('GET', '/b/1/2')?.handlers).toEqual([rest]);
      },
    );

    it('should not prefer such a route with a wildcard to the routes of the tree', () => {
      const id = handler();
      const raw = handler();
      table.add('GET', '{*any}', handler());
      table.add('GET', '/a/*path/raw', handler());
      table.add('GET', '/users/:id', id);
      table.add('GET', '/a/:id/raw', raw);

      expect(table.lookup('GET', '/users/5')?.handlers).toEqual([id]);
      expect(table.lookup('GET', '/a/5/raw')?.handlers).toEqual([raw]);
    });

    describe('onShadowedRoute', () => {
      let onShadowedRoute: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        onShadowedRoute = vi.fn();
        table = new RouteTable({ onShadowedRoute });
      });

      it.each([
        ['registered after', false],
        ['registered before', true],
      ])(
        'should report such a route another one keeps from some of its paths (%s)',
        (_, preciseFirst) => {
          if (preciseFirst) {
            table.add('GET', '/a/:name@:host/:tab', handler());
          }
          table.add('GET', '/a/:id/settings', handler());
          if (!preciseFirst) {
            table.add('GET', '/a/:name@:host/:tab', handler());
          }

          expect(onShadowedRoute).toHaveBeenCalledExactlyOnceWith({
            method: 'GET',
            path: '/a/:name@:host/:tab',
            by: { method: 'GET', path: '/a/:id/settings' },
          });
        },
      );

      it('should report it for a route of every method', () => {
        table.add(null, '/f/:id/raw', handler());
        table.add('GET', '/f/:from~:to/raw', handler());

        expect(onShadowedRoute).toHaveBeenCalledExactlyOnceWith({
          method: 'GET',
          path: '/f/:from~:to/raw',
          by: { method: null, path: '/f/:id/raw' },
        });
      });

      it.each([
        ['a route it is preferred to', '/a/:id'],
        ['a route ending with a wildcard it is preferred to', '/a/*path'],
        ['a wildcard over several segments', '/*path'],
        ['a more specific route', '/a/team@home'],
        ['a route that matches none of its paths', '/a/:id/settings/x'],
        ['a route of another method', ['POST', '/a/:id']],
      ])('should not report it for %s', (_, other) => {
        const [method, path] = Array.isArray(other) ? other : ['GET', other];
        table.add('GET', '/a/:name@:host', handler());
        table.add(method, path, handler());

        expect(onShadowedRoute).not.toHaveBeenCalled();
      });

      it('should report it once for routes registered once per version', () => {
        table.add('GET', '/a/:name@:host/:tab', handler());
        table.add('GET', '/a/:name@:host/:tab', handler());
        table.add('GET', '/a/:id/settings', handler());
        table.add('GET', '/a/:id/settings', handler());

        expect(onShadowedRoute).toHaveBeenCalledOnce();
      });

      it('should report it after a catch-all registered before it, which serves its paths', () => {
        table.add('GET', '{*any}', handler());
        table.add('GET', '/a/:name@:host', handler());

        expect(onShadowedRoute).toHaveBeenCalledExactlyOnceWith({
          method: 'GET',
          path: '/a/:name@:host',
          by: { method: 'GET', path: '{*any}' },
        });
        expect(table.lookup('GET', '/a/team@x')?.seqs).toEqual([0]);
      });

      it('should not report it before a catch-all registered after it', () => {
        table.add('GET', '/a/:name@:host', handler());
        table.add('GET', '{*any}', handler());

        expect(onShadowedRoute).not.toHaveBeenCalled();
        expect(table.lookup('GET', '/a/team@x')?.seqs).toEqual([0]);
      });

      it('should not throw for a path with an invalid escape', () => {
        table.add('GET', '/a/:id', handler());
        table.add('GET', '/a/%zz@:host/:tab', handler());

        expect(() =>
          table.add('GET', '/a/:id/settings', handler()),
        ).not.toThrow();
      });

      it('should not look for such routes in a table without one', () => {
        table.add('GET', '/a/:id', handler());
        table.add('GET', '/a/:id/settings', handler());
        table.add('GET', '/a/*path', handler());

        expect(onShadowedRoute).not.toHaveBeenCalled();
      });
    });

    it('should match a route path without a leading "/" as Express does', () => {
      // How @nestjs/serve-static registers the fallback of a single-page app
      table.add('GET', '{*any}', handler());

      expect(table.lookup('GET', '/')?.params).toEqual({ any: ['', ''] });
      expect(table.lookup('GET', '/some/spa/route')?.params).toEqual({
        any: ['', 'some', 'spa', 'route'],
      });
    });

    it('should not match "/users" with the route path "users", as Express does not', () => {
      table.add('GET', 'users', handler());

      expect(table.lookup('GET', '/users')).toBeNull();
    });

    it('should match a wildcard followed by more segments', () => {
      table.add('GET', '/files/*path/raw', handler());

      expect(table.lookup('GET', '/files/a/b/raw')?.params).toEqual({
        path: ['a', 'b'],
      });
      expect(table.lookup('GET', '/files/a/b')).toBeNull();
    });

    it('should return the first matching route, and the others from lookupRest()', () => {
      const first = handler();
      const second = handler();
      table.add('GET', '/files/*path/raw', first);
      table.add('GET', '/files/*rest/raw', second);

      expect(table.lookup('GET', '/files/a/raw')).toEqual({
        handlers: [first],
        params: { path: ['a'] },
        seqs: [0],
      });
      expect(table.lookupRest('GET', '/files/a/raw', [0])).toEqual([
        { handler: second, params: { rest: ['a'] } },
      ]);
    });
  });

  describe('several handlers for one route', () => {
    it('should chain the handlers of a route registered more than once', () => {
      const first = handler();
      const second = handler();
      table.add('GET', '/users/:id', first);
      table.add('GET', '/users/:id', second);

      expect(table.lookup('GET', '/users/1')).toEqual({
        handlers: [first, second],
        params: { id: '1' },
        seqs: [0, 1],
      });
    });

    it('should chain routes that only differ by their parameter names', () => {
      const v1 = handler();
      const v2 = handler();
      table.add('GET', '/users/:id', v1);
      table.add('GET', '/users/:userId', v2);

      expect(table.lookup('GET', '/users/1')).toEqual({
        handlers: [v1, v2],
        params: { id: '1' },
        paramsByHandler: [{ id: '1' }, { userId: '1' }],
        seqs: [0, 1],
      });
    });

    it('should give each handler only the parameters of its own route', () => {
      table.add('GET', '/a/:id/b/:name', handler());
      table.add('GET', '/a/:other/b/:title', handler());
      table.add('GET', '/a/:id/b/:name', handler());

      expect(table.lookup('GET', '/a/1/b/x')?.paramsByHandler).toEqual([
        { id: '1', name: 'x' },
        { other: '1', title: 'x' },
        { id: '1', name: 'x' },
      ]);
    });

    it.each(['GET', 'HEAD'])(
      'should keep the optional captures of each shared route on %s',
      method => {
        const v1 = handler();
        const v2 = handler();
        table.add('GET', '/reports/:name.:ext', v1);
        table.add('GET', '/reports/:name{.:locale}.:ext', v2);

        for (const path of [
          '/reports/report.en.json',
          '/reports/report.en.json/',
        ]) {
          const found = table.lookup(method, path);
          expect(found?.handlers).toEqual([v1, v2]);
          expect(found?.params).toEqual({ name: 'report.en', ext: 'json' });
          expect(found?.paramsByHandler).toEqual([
            { name: 'report.en', ext: 'json' },
            { name: 'report', locale: 'en', ext: 'json' },
          ]);
        }
      },
    );

    it('should keep the optional captures of a route when an earlier route has the shape of a shorter variant', () => {
      table.add('GET', '/reports/:name.:ext/meta', handler());
      const optional = handler();
      table.add('GET', '/reports/:name{.:locale}.:ext', optional);

      const found = table.lookup('GET', '/reports/report.en.json');
      expect(found?.handlers).toEqual([optional]);
      expect(found?.params).toEqual({
        name: 'report',
        locale: 'en',
        ext: 'json',
      });
    });

    it('should keep optional captures when the shared routes name their parameters differently', () => {
      table.add('GET', '/reports/:file.:format', handler());
      table.add('GET', '/reports/:name{.:locale}.:ext', handler());

      expect(
        table.lookup('GET', '/reports/report.en.json')?.paramsByHandler,
      ).toEqual([
        { file: 'report.en', format: 'json' },
        { name: 'report', locale: 'en', ext: 'json' },
      ]);
      expect(
        table.lookup('GET', '/reports/report.json')?.paramsByHandler,
      ).toEqual([
        { file: 'report', format: 'json' },
        { name: 'report', ext: 'json' },
      ]);
    });

    it('should include a trailing slash in a shared optional wildcard', () => {
      table.add('GET', '/files/:name/*rest', handler());
      table.add('GET', '/files/:name{/*remaining}', handler());

      expect(
        table.lookup('GET', '/files/report/en/json/')?.paramsByHandler,
      ).toEqual([
        { name: 'report', rest: ['en', 'json', ''] },
        { name: 'report', remaining: ['en', 'json', ''] },
      ]);
    });

    it('should preserve encoded text and parameter values when rematching optional captures', () => {
      table.add('GET', '/rates%/:name.:ext', handler());
      table.add('GET', '/rates%/:name{.:locale}.:ext', handler());

      expect(
        table.lookup('GET', '/rates%25/report%252Fen.en.json')?.paramsByHandler,
      ).toEqual([
        { name: 'report%2Fen.en', ext: 'json' },
        { name: 'report%2Fen', locale: 'en', ext: 'json' },
      ]);
    });

    it('should retain optional captures before a repeated parameter name', () => {
      table.add('GET', '/reports/:id.:ext/:id', handler());
      table.add('GET', '/reports/:id{.:locale}.:ext/:id', handler());

      expect(
        table.lookup('GET', '/reports/report.en.json/42')?.paramsByHandler,
      ).toEqual([
        { id: '42', ext: 'json' },
        { id: '42', locale: 'en', ext: 'json' },
      ]);
    });

    it('should give each handler its own parameters for a HEAD request', () => {
      table.add('GET', '/a/:id', handler());
      table.add('GET', '/a/:other', handler());

      expect(table.lookup('HEAD', '/a/1')?.paramsByHandler).toEqual([
        { id: '1' },
        { other: '1' },
      ]);
    });

    it('should give each handler its own parameters for a path ending with "/"', () => {
      table.add('GET', '/a/:id{/}', handler());
      table.add('GET', '/a/:other{/}', handler());

      expect(table.lookup('GET', '/a/1/')?.paramsByHandler).toEqual([
        { id: '1' },
        { other: '1' },
      ]);
    });

    it('should share one params object when every handler uses the same names', () => {
      table.add('GET', '/users/:id', handler());
      table.add('GET', '/users/:id', handler());

      const found = table.lookup('GET', '/users/1');

      expect(found?.paramsByHandler).toBeUndefined();
      expect(found?.params).toEqual({ id: '1' });
    });

    it('should chain wildcard routes that only differ by the wildcard name', () => {
      const v1 = handler();
      const v2 = handler();
      table.add('GET', '/files/*path', v1);
      table.add('GET', '/files/*rest', v2);

      expect(table.lookup('GET', '/files/a/b')).toEqual({
        handlers: [v1, v2],
        params: { path: ['a', 'b'] },
        paramsByHandler: [{ path: ['a', 'b'] }, { rest: ['a', 'b'] }],
        seqs: [0, 1],
      });
    });

    it('should merge routes for every method with the method routes in registration order', () => {
      const all = handler();
      const get = handler();
      table.add(null, '/users/:id', all);
      table.add('GET', '/users/:id', get);

      expect(table.lookup('GET', '/users/1')).toEqual({
        handlers: [all, get],
        params: { id: '1' },
        seqs: [0, 1],
      });
      expect(table.lookup('HEAD', '/users/1')?.handlers).toEqual([all, get]);
      expect(table.lookup('DELETE', '/users/1')?.handlers).toEqual([all]);
    });
  });

  describe('optional groups after a "/"', () => {
    it.each(['/admin/{*path}', '/admin/{:id}'])(
      'should match %s on "/admin/" and below, but not on "/admin"',
      path => {
        table.add('GET', path, handler());

        // As with Express, where the middleware of the route matches the same
        // paths
        expect(table.lookup('GET', '/admin')).toBeNull();
        expect(table.lookup('GET', '/admin/')).not.toBeNull();
        expect(table.lookup('GET', '/admin/x')).not.toBeNull();
      },
    );

    it('should prefer such a route (the legacy "files/*") over less specific routes', () => {
      const files = handler();
      const section = handler();
      const root = handler();
      table.add('GET', '/files/{*path}', files);
      table.add('GET', '/:section/:id', section);
      table.add('GET', '/{*path}', root);

      expect(table.lookup('GET', '/files/readme')).toEqual({
        handlers: [files],
        params: { path: ['readme'] },
        seqs: [0],
      });
      expect(table.lookup('GET', '/files/a/b')?.handlers).toEqual([files]);
      expect(table.lookup('GET', '/files/')?.handlers).toEqual([files]);
      expect(table.lookup('GET', '/other/1')?.handlers).toEqual([section]);
      expect(table.lookup('GET', '/x')?.handlers).toEqual([root]);
    });

    it('should prefer such a route over a catch-all registered before it', () => {
      const spa = handler();
      const api = handler();
      table.add('GET', '/{*path}', spa);
      table.add(null, '/api/{*path}', api);

      expect(table.lookup('GET', '/api/users')?.handlers).toEqual([api]);
      expect(table.lookup('GET', '/about')?.handlers).toEqual([spa]);
    });

    it('should match its variant ending with "/" before a route registered after it', () => {
      const catchAll = handler();
      const index = handler();
      table.add('GET', '/admin/{*path}', catchAll);
      table.add('GET', '/admin', index);

      // As with Express, where the first route matching "/admin/" wins
      expect(table.lookup('GET', '/admin/')).toEqual({
        handlers: [catchAll],
        params: {},
        seqs: [0],
      });
      expect(table.lookup('GET', '/admin')?.handlers).toEqual([index]);
    });

    it('should send a path ending with "/" to the route it would go to without it', () => {
      const catchAll = handler();
      const readme = handler();
      const byId = handler();
      table.add('GET', '/files/{*path}', catchAll);
      table.add('GET', '/files/readme', readme);
      table.add('GET', '/files/:id', byId);

      for (const path of ['/files/readme', '/files/readme/']) {
        expect(table.lookup('GET', path)?.handlers).toEqual([readme]);
      }
      for (const path of ['/files/42', '/files/42/']) {
        expect(table.lookup('GET', path)).toEqual({
          handlers: [byId],
          params: { id: '42' },
          seqs: [2],
        });
      }
      expect(table.lookup('GET', '/files/')?.handlers).toEqual([catchAll]);
      expect(table.lookup('GET', '/files/a/b/')?.handlers).toEqual([catchAll]);
    });

    it('should give the parameters of path-to-regexp for a path ending with "/"', () => {
      table.add('GET', '/x{/:y}/{*z}', handler());

      expect(table.lookup('GET', '/x/1/')?.params).toEqual({ y: '1' });
      expect(table.lookup('GET', '/x/1/2')?.params).toEqual({
        y: '1',
        z: ['2'],
      });
      expect(table.lookup('GET', '/x')).toBeNull();
    });
  });

  describe('lookupRest()', () => {
    it('should return the other matching routes in registration order, with their own parameters', () => {
      const byId = handler();
      const me = handler();
      const all = handler();
      table.add('GET', '/items/:id', byId);
      table.add('GET', '/items/me', me);
      table.add(null, '/items/{*rest}', all);

      const found = table.lookup('GET', '/items/me');

      expect(found?.handlers).toEqual([me]);
      expect(table.lookupRest('GET', '/items/me', found!.seqs)).toEqual([
        { handler: byId, params: { id: 'me' } },
        { handler: all, params: { rest: ['me'] } },
      ]);
    });

    it('should only return routes for the method, and GET routes for HEAD', () => {
      const get = handler();
      table.add('GET', '/items/:id', get);
      table.add('POST', '/items/:id', handler());

      expect(
        table.lookupRest('HEAD', '/items/1', []).map(e => e.handler),
      ).toEqual([get]);
      expect(table.lookupRest('DELETE', '/items/1', [])).toEqual([]);
    });

    it('should return the same routes whatever the routes registered around them', () => {
      const a = handler();
      const ab = handler();
      const b = handler();
      const aAll = handler();
      const late = handler();
      table.add('GET', '/a/:x', a);
      table.add('GET', '/a/b/:y', ab);
      table.add('GET', '/b/:z', b);
      table.add(null, '/a/{*rest}', aAll);
      table.add('GET', '/a/b/c', handler());
      table.lookupRest('GET', '/x', []);
      table.add('GET', '/a/:w', late);

      expect(table.lookupRest('GET', '/a/b', []).map(e => e.handler)).toEqual([
        a,
        aAll,
        late,
      ]);
      expect(table.lookupRest('GET', '/b/1', []).map(e => e.handler)).toEqual([
        b,
      ]);
      expect(table.lookupRest('GET', '/c', [])).toEqual([]);
    });

    it('should not run the matcher of every route of a large table', () => {
      for (let i = 0; i < 100; i++) {
        for (const route of ['', '/:id', '/:id/items', '/:id/items/:itemId']) {
          table.add('GET', `/api/res${i}${route}`, handler());
        }
      }
      const found = table.lookup('GET', '/api/res57/42/items/7')!;
      // Compiles the matchers it needs (once)
      table.lookupRest('GET', '/api/res57/42/items/7', found.seqs);
      table.lookup('GET', '/api/res57//items/7');

      // A version or host mismatch on the route makes the adapter look for
      // another one
      const count = countRegexExecutions(() =>
        table.lookupRest('GET', '/api/res57/42/items/7', found.seqs),
      );
      // So does a parameter left empty (see lookup())
      const emptyCount = countRegexExecutions(() =>
        table.lookup('GET', '/api/res57//items/7'),
      );

      // One per other route without skipping (399 and 400)
      expect(count).toBeLessThan(50);
      expect(emptyCount).toBeLessThan(50);
    });

    it('should skip routes whose parameter is too long', () => {
      table.add('GET', '/items/:id', handler());

      expect(
        table.lookupRest(
          'GET',
          `/items/${'a'.repeat(MAX_PARAM_LENGTH + 1)}`,
          [],
        ),
      ).toEqual([]);
    });
  });
});
