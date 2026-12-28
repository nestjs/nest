import {
  Logger,
  RequestMethod,
  VERSION_NEUTRAL,
  VersioningType,
  type RouteConflictPolicy,
  type VersioningOptions,
} from '@nestjs/common';
import { RouteConflictException } from '../../errors/exceptions/route-conflict.exception.js';
import { ResolvedRoute } from '../../router/interfaces/resolved-route.interface.js';
import { RouteConflictDetector } from '../../router/route-conflict-detector.js';

const makeResolvedRoute = (
  overrides: Partial<ResolvedRoute> & { path: string },
): ResolvedRoute => ({
  method: RequestMethod.GET,
  host: undefined,
  version: undefined,
  methodVersion: undefined,
  controllerVersion: undefined,
  handler: (() => undefined) as ResolvedRoute['handler'],
  targetCallback: (() => undefined) as ResolvedRoute['targetCallback'],
  methodName: 'findOne',
  instanceWrapper: {
    name: 'UsersController',
  } as ResolvedRoute['instanceWrapper'],
  ...overrides,
});

describe('RouteConflictDetector', () => {
  describe('tokenizePath', () => {
    it('should classify literal segments', () => {
      expect(RouteConflictDetector.tokenizePath('/users/me')).toEqual([
        { kind: 'literal', value: 'users' },
        { kind: 'literal', value: 'me' },
      ]);
    });

    it('should classify named param segments', () => {
      expect(RouteConflictDetector.tokenizePath('/users/:userId')).toEqual([
        { kind: 'literal', value: 'users' },
        { kind: 'param', value: 'userId' },
      ]);
    });

    it('should classify named wildcard segments', () => {
      expect(RouteConflictDetector.tokenizePath('/files/*path')).toEqual([
        { kind: 'literal', value: 'files' },
        { kind: 'wildcard', value: 'path' },
      ]);
    });

    it('should classify adapter-normalized wildcard group segments', () => {
      expect(RouteConflictDetector.tokenizePath('/files/{*path}')).toEqual([
        { kind: 'literal', value: 'files' },
        { kind: 'wildcard', value: 'path' },
      ]);
    });

    it('should ignore leading and trailing slashes and empty segments', () => {
      expect(RouteConflictDetector.tokenizePath('//users//me/')).toEqual([
        { kind: 'literal', value: 'users' },
        { kind: 'literal', value: 'me' },
      ]);
    });

    it('should classify segments that mix text and params', () => {
      expect(RouteConflictDetector.tokenizePath('/v:version/items')).toEqual([
        { kind: 'mixed', value: 'v:version', requiredTextLength: 1 },
        { kind: 'literal', value: 'items' },
      ]);
      expect(RouteConflictDetector.tokenizePath('/files/:name.:ext')).toEqual([
        { kind: 'literal', value: 'files' },
        { kind: 'mixed', value: ':name.:ext', requiredTextLength: 1 },
      ]);
    });

    it('should classify a wildcard after text in the same segment as mixed', () => {
      expect(RouteConflictDetector.tokenizePath('/static*path')).toEqual([
        { kind: 'mixed', value: 'static*path', requiredTextLength: 6 },
      ]);
    });

    it('should read optional groups as present', () => {
      expect(RouteConflictDetector.tokenizePath('/users{/:userId}')).toEqual([
        { kind: 'literal', value: 'users' },
        { kind: 'param', value: 'userId' },
      ]);
      expect(RouteConflictDetector.tokenizePath('/report{.:format}')).toEqual([
        { kind: 'mixed', value: 'report.:format', requiredTextLength: 6 },
      ]);
    });

    it('should keep a param with an optional suffix a param, as it matches the same segments', () => {
      expect(
        RouteConflictDetector.tokenizePath('/users/:id{.:format}'),
      ).toEqual([
        { kind: 'literal', value: 'users' },
        { kind: 'param', value: 'id' },
      ]);
    });

    it('should split paths path-to-regexp cannot parse on "/"', () => {
      expect(RouteConflictDetector.tokenizePath('/files/*')).toEqual([
        { kind: 'literal', value: 'files' },
        { kind: 'wildcard', value: '' },
      ]);
    });

    it('should split paths path-to-regexp parses but cannot match on "/"', () => {
      expect(RouteConflictDetector.tokenizePath('/files/:name:ext')).toEqual([
        { kind: 'literal', value: 'files' },
        { kind: 'param', value: 'name:ext' },
      ]);
    });
  });

  describe('pathsCanOverlap', () => {
    it('should return true for identical static paths', () => {
      expect(RouteConflictDetector.pathsCanOverlap('/users/me', '/users/me')).to
        .be.true;
    });

    it('should return false for different static paths of equal length', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap('/users/me', '/users/admin'),
      ).toBe(false);
    });

    it('should return true when a param can match a literal', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap('/users/:userId', '/users/me'),
      ).toBe(true);
    });

    it('should return true for two parametric paths of the same shape', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap('/users/:userId', '/users/:slug'),
      ).toBe(true);
    });

    it('should return false when segment counts differ and no wildcard absorbs', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/users/:userId',
          '/users/:userId/images/:imageId',
        ),
      ).toBe(false);
    });

    it('should return true when a trailing wildcard absorbs extra segments', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/*path',
          '/files/images/avatar.png',
        ),
      ).toBe(true);
    });

    it('should return true when an adapter-normalized trailing wildcard absorbs extra segments', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/{*path}',
          '/files/images/avatar.png',
        ),
      ).toBe(true);
    });

    it('should return true when a wildcard followed by more segments absorbs extra segments', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/*path/download',
          '/files/images/avatar.png/download',
        ),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/*path/download',
          '/files/:folder/:name/:action',
        ),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/*path/download',
          '/files/images/avatar.png/view',
        ),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/*path/download',
          '/files/download',
        ),
      ).toBe(false);
    });

    it('should return false when the wildcard is on the longer side (named wildcard requires ≥1 segment)', () => {
      expect(RouteConflictDetector.pathsCanOverlap('/files/*path', '/files')).to
        .be.false;
      expect(RouteConflictDetector.pathsCanOverlap('/files', '/files/*path')).to
        .be.false;
    });

    it('should return false for URI-versioned paths because the version is in the path', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/api/users/me',
          '/api/v1/users/me',
        ),
      ).toBe(false);
    });

    it('should compare every variant of a path with optional groups', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap('/users{/:userId}', '/users/:id'),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap('/users{/:userId}', '/users'),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap('/files/{*path}', '/files'),
      ).toBe(true);
      expect(RouteConflictDetector.pathsCanOverlap('/{*path}', '/')).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/users{/:userId}',
          '/users/:id/images',
        ),
      ).toBe(false);
    });

    it('should match a literal against a segment that mixes text and params', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap('/v:version/items', '/v1/items'),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap('/v:version/items', '/api/items'),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/:name.:ext',
          '/files/readme.md',
        ),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/:name.:ext',
          '/files/readme',
        ),
      ).toBe(false);
    });

    it('should let a param or another mixed segment overlap a mixed segment', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/:name.:ext',
          '/files/:id',
        ),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/:name.:ext',
          '/files/v:version',
        ),
      ).toBe(true);
    });

    it('should not overlap mixed segments whose leading or trailing text differ', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/orders/ord_:id',
          '/orders/inv_:id',
        ),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/:name.json',
          '/files/:name.xml',
        ),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/orders/ord_:id',
          '/orders/ord_:id.json',
        ),
      ).toBe(true);
    });

    it('should keep the text before a wildcard in the same segment', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap('/static*path', '/users/:id'),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsCanOverlap('/files{*path}', '/users/:id'),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsCanOverlap('/static*path', '/staticfiles'),
      ).toBe(true);
    });

    it('should compare paths with more optional groups than it expands segment by segment', () => {
      const manyGroups = '/a{/b}{/c}{/d}{/e}{/f}{/g}{/h}';
      expect(RouteConflictDetector.pathsCanOverlap(manyGroups, '/x')).toBe(
        false,
      );
      expect(
        RouteConflictDetector.pathsCanOverlap(manyGroups, manyGroups),
      ).toBe(true);
    });

    it('should compare paths that path-to-regexp parses but cannot match segment by segment', () => {
      expect(
        RouteConflictDetector.pathsCanOverlap(
          '/files/:name:ext',
          '/files/:name:ext',
        ),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsCanOverlap('/files/:name:ext', '/users/me'),
      ).toBe(false);
    });
  });

  describe('pathsHaveSameShape', () => {
    it('should be true for paths that differ by parameter names only', () => {
      expect(
        RouteConflictDetector.pathsHaveSameShape('/users/:id', '/users/:name'),
      ).toBe(true);
      expect(
        RouteConflictDetector.pathsHaveSameShape(
          '/files/*path',
          '/files/*rest',
        ),
      ).toBe(true);
    });

    it('should be false for paths of a different shape', () => {
      expect(
        RouteConflictDetector.pathsHaveSameShape(
          '/files/:id',
          '/files/:name.:ext',
        ),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsHaveSameShape('/users/me', '/users/:id'),
      ).toBe(false);
      expect(
        RouteConflictDetector.pathsHaveSameShape(
          '/users/:id',
          '/users/:id{.:ext}',
        ),
      ).toBe(false);
    });
  });

  describe('detect', () => {
    it('should flag two identical routes as a duplicate', () => {
      const earlierRoute = makeResolvedRoute({ path: '/users/me' });
      const laterRoute = makeResolvedRoute({
        path: '/users/me',
        methodName: 'somethingElse',
      });

      const conflicts = RouteConflictDetector.detect(
        [earlierRoute, laterRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('duplicate');
      expect(conflicts[0].winner).toBe(earlierRoute);
      expect(conflicts[0].shadowed).toBe(laterRoute);
    });

    it('should flag overlapping but non-identical routes as a shadow', () => {
      const parametricRoute = makeResolvedRoute({ path: '/users/:userId' });
      const staticRoute = makeResolvedRoute({
        path: '/users/me',
        methodName: 'findMe',
      });

      const conflicts = RouteConflictDetector.detect(
        [parametricRoute, staticRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('shadow');
      expect(conflicts[0].winner).toBe(parametricRoute);
      expect(conflicts[0].shadowed).toBe(staticRoute);
    });

    it('should not flag paths that differ by case only on a case-sensitive router', () => {
      const lowerCaseRoute = makeResolvedRoute({ path: '/users' });
      const upperCaseRoute = makeResolvedRoute({
        path: '/Users',
        methodName: 'somethingElse',
      });

      expect(
        RouteConflictDetector.detect(
          [lowerCaseRoute, upperCaseRoute],
          undefined,
        ),
      ).toHaveLength(0);
    });

    it('should flag paths that differ by case only as a duplicate on a case-insensitive router, the first-registered route winning', () => {
      const lowerCaseRoute = makeResolvedRoute({ path: '/users' });
      const upperCaseRoute = makeResolvedRoute({
        path: '/Users',
        methodName: 'somethingElse',
      });

      const conflicts = RouteConflictDetector.detect(
        [lowerCaseRoute, upperCaseRoute],
        undefined,
        false,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('duplicate');
      expect(conflicts[0].winner).toBe(lowerCaseRoute);
      expect(conflicts[0].shadowed).toBe(upperCaseRoute);
    });

    it('should flag a static route shadowed by a param of another case on a case-insensitive router only', () => {
      const paramRoute = makeResolvedRoute({ path: '/users/:id' });
      const staticRoute = makeResolvedRoute({ path: '/Users/me' });

      expect(
        RouteConflictDetector.detect([paramRoute, staticRoute], undefined),
      ).toHaveLength(0);

      const conflicts = RouteConflictDetector.detect(
        [paramRoute, staticRoute],
        undefined,
        false,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('shadow');
      expect(conflicts[0].winner).toBe(paramRoute);
      expect(conflicts[0].shadowed).toBe(staticRoute);
    });

    it('should compare in any case the text that follows a param in its segment', () => {
      const lowerCaseRoute = makeResolvedRoute({ path: '/files/:name.png' });
      const upperCaseRoute = makeResolvedRoute({
        path: '/Files/:name.PNG',
        methodName: 'somethingElse',
      });

      expect(
        RouteConflictDetector.detect(
          [lowerCaseRoute, upperCaseRoute],
          undefined,
          true,
        ),
      ).toHaveLength(0);
      expect(
        RouteConflictDetector.detect(
          [lowerCaseRoute, upperCaseRoute],
          undefined,
          false,
        ).map(conflict => conflict.kind),
      ).toEqual(['duplicate']);
    });

    it('should compare percent-encoded text as written, hex digits in any case', () => {
      const upperHexRoute = makeResolvedRoute({ path: '/%2F' });
      const lowerHexRoute = makeResolvedRoute({
        path: '/%2f',
        methodName: 'somethingElse',
      });

      const conflicts = RouteConflictDetector.detect(
        [upperHexRoute, lowerHexRoute],
        undefined,
        false,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('duplicate');
      // "%41" and "%61" encode different characters, which a request path
      // keeps apart
      expect(
        RouteConflictDetector.detect(
          [
            makeResolvedRoute({ path: '/%41' }),
            makeResolvedRoute({ path: '/%61' }),
          ],
          undefined,
          false,
        ),
      ).toHaveLength(0);
    });

    it('should compare a param with a custom pattern as a param, whatever the case of its pattern', () => {
      const upperCaseRoute = makeResolvedRoute({ path: '/users/:id([A-Z]+)' });
      const lowerCaseRoute = makeResolvedRoute({
        path: '/Users/:id([a-z]+)',
        methodName: 'somethingElse',
      });

      expect(
        RouteConflictDetector.detect(
          [upperCaseRoute, lowerCaseRoute],
          undefined,
          true,
        ),
      ).toHaveLength(0);
      expect(
        RouteConflictDetector.detect(
          [upperCaseRoute, lowerCaseRoute],
          undefined,
          false,
        ).map(conflict => conflict.kind),
      ).toEqual(['duplicate']);
    });

    it('should not flag routes on different HTTP methods', () => {
      const getRoute = makeResolvedRoute({
        path: '/users/:userId',
        method: RequestMethod.GET,
      });
      const postRoute = makeResolvedRoute({
        path: '/users/me',
        method: RequestMethod.POST,
      });

      const conflicts = RouteConflictDetector.detect(
        [getRoute, postRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(0);
    });

    it('should flag a HEAD route registered after a GET route that matches the same request', () => {
      const getRoute = makeResolvedRoute({
        path: '/files/:id',
        method: RequestMethod.GET,
      });
      const headRoute = makeResolvedRoute({
        path: '/files/:id',
        method: RequestMethod.HEAD,
      });

      const conflicts = RouteConflictDetector.detect(
        [getRoute, headRoute],
        undefined,
      );

      expect(conflicts).toEqual([
        { winner: getRoute, shadowed: headRoute, kind: 'shadow' },
      ]);
    });

    it('should not flag a HEAD route registered before a GET route', () => {
      const headRoute = makeResolvedRoute({
        path: '/files/:id',
        method: RequestMethod.HEAD,
      });
      const getRoute = makeResolvedRoute({
        path: '/files/:id',
        method: RequestMethod.GET,
      });

      const conflicts = RouteConflictDetector.detect(
        [headRoute, getRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(0);
    });

    it('should not flag routes on different hosts', () => {
      const apiRoute = makeResolvedRoute({
        path: '/users/:userId',
        host: 'api.example.com',
      });
      const adminRoute = makeResolvedRoute({
        path: '/users/me',
        host: 'admin.example.com',
      });

      const conflicts = RouteConflictDetector.detect(
        [apiRoute, adminRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(0);
    });

    it('should not flag routes on different versions when versioning is header-based', () => {
      const versioningOptions: VersioningOptions = {
        type: VersioningType.HEADER,
        header: 'Accept-Version',
      };
      const versionOneRoute = makeResolvedRoute({
        path: '/users/me',
        version: '1',
      });
      const versionTwoRoute = makeResolvedRoute({
        path: '/users/me',
        version: '2',
      });

      const conflicts = RouteConflictDetector.detect(
        [versionOneRoute, versionTwoRoute],
        versioningOptions,
      );

      expect(conflicts).toHaveLength(0);
    });

    it('should flag overlap as a shadow (not duplicate) when one of the two header-versioned routes is version-neutral', () => {
      const versioningOptions: VersioningOptions = {
        type: VersioningType.HEADER,
        header: 'Accept-Version',
      };
      const neutralRoute = makeResolvedRoute({
        path: '/users/me',
        version: VERSION_NEUTRAL,
      });
      const versionedRoute = makeResolvedRoute({
        path: '/users/me',
        version: '1',
      });

      const conflicts = RouteConflictDetector.detect(
        [neutralRoute, versionedRoute],
        versioningOptions,
      );

      expect(conflicts).toHaveLength(1);
      // The tuples differ on `version` (VERSION_NEUTRAL vs '1'), so by
      // the documented "identical method+path+host+version" rule this
      // is a shadow, not a duplicate. `duplicate: 'error'` must not
      // reject this configuration.
      expect(conflicts[0].kind).toBe('shadow');
    });

    it('should flag overlap as a shadow when a hostless route faces a host-specific route on the same path', () => {
      const hostlessRoute = makeResolvedRoute({ path: '/users/me' });
      const hostBoundRoute = makeResolvedRoute({
        path: '/users/me',
        host: 'api.example.com',
        methodName: 'meOnApi',
      });

      const conflicts = RouteConflictDetector.detect(
        [hostlessRoute, hostBoundRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('shadow');
    });

    it('should detect host-array overlap when arrays share a value (set membership, not stringified equality)', () => {
      const multiHostRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['api.example.com', 'admin.example.com'],
      });
      const singleHostRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['admin.example.com'],
        methodName: 'meOnAdmin',
      });

      const conflicts = RouteConflictDetector.detect(
        [multiHostRoute, singleHostRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      // Hosts overlap on 'admin.example.com' but are not identical
      // (different host sets), so this is a shadow.
      expect(conflicts[0].kind).toBe('shadow');
    });

    it('should not flag host arrays with no shared value as overlapping', () => {
      const apiOnlyRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['api.example.com'],
      });
      const adminOnlyRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['admin.example.com'],
      });

      const conflicts = RouteConflictDetector.detect(
        [apiOnlyRoute, adminOnlyRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(0);
    });

    it('should detect host overlap between a RegExp host and a string host the RegExp matches', () => {
      const regExpHostRoute = makeResolvedRoute({
        path: '/users/me',
        host: /\.example\.com$/,
      });
      const literalHostRoute = makeResolvedRoute({
        path: '/users/me',
        host: 'api.example.com',
        methodName: 'meOnApi',
      });

      const conflicts = RouteConflictDetector.detect(
        [regExpHostRoute, literalHostRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('shadow');
    });

    it('should detect host overlap consistently when the RegExp host has the g flag (stateful lastIndex)', () => {
      const globalRegExp = /\.example\.com$/g;
      const regExpHostRoute = makeResolvedRoute({
        path: '/users/me',
        host: globalRegExp,
      });
      const routeA = makeResolvedRoute({
        path: '/users/me',
        host: 'api.example.com',
        methodName: 'meOnApi',
      });
      const routeB = makeResolvedRoute({
        path: '/users/me',
        host: 'admin.example.com',
        methodName: 'meOnAdmin',
      });
      const conflicts = RouteConflictDetector.detect(
        [regExpHostRoute, routeA, routeB],
        undefined,
      );

      const regExpPairs = conflicts.filter(
        c => c.winner === regExpHostRoute || c.shadowed === regExpHostRoute,
      );
      expect(regExpPairs).toHaveLength(2);
    });

    it.each([
      [':tenant.example.com', 'admin.example.com'],
      ['admin.example.com', ':tenant.example.com'],
      ['{www.}example.com', 'www.example.com'],
      [':tenant.example.com', 'ADMIN.example.com'],
      ['{www.}example.com', ':tenant.example.com'],
      ['Admin.example.com', 'admin.example.com'],
      [/^www\./, '{www.}example.com'],
    ])(
      'should detect host overlap between %s and %s, which match a host in common',
      (earlierHost, laterHost) => {
        const conflicts = RouteConflictDetector.detect(
          [
            makeResolvedRoute({ path: '/users', host: earlierHost }),
            makeResolvedRoute({
              path: '/users',
              host: laterHost,
              methodName: 'findAll',
            }),
          ],
          undefined,
        );

        expect(conflicts).toHaveLength(1);
        expect(conflicts[0].kind).toBe('shadow');
      },
    );

    it.each([
      [':tenant.example.com', 'example.com'],
      [':tenant.example.com', 'admin.example.org'],
      [':tenant.example.com', ':tenant.example.org'],
      ['api.:region.example.com', 'admin.:region.example.com'],
      ['{www.}example.com', 'api-:id.example.com'],
      ['{www.}example.com', 'api.:region.example.com'],
      [/^api\./, '{www.}example.com'],
      [/^admin\.example\.com$/, ':tenant.example.org'],
      [':tenant.app.example.com', /^(www\.)?example\.com$/],
    ])(
      'should not flag the hosts %s and %s, which match no host in common',
      (earlierHost, laterHost) => {
        const conflicts = RouteConflictDetector.detect(
          [
            makeResolvedRoute({ path: '/users', host: earlierHost }),
            makeResolvedRoute({ path: '/users', host: laterHost }),
          ],
          undefined,
        );

        expect(conflicts).toHaveLength(0);
      },
    );

    it.each([
      [':tenant.example.com', ':account.example.com'],
      [':tenant.example.com', /\.example\.com$/],
      [/\.example\.com$/, ':tenant.example.com'],
      ['Admin.example.com', /^Admin\./],
    ])(
      'should take the hosts %s and %s to overlap',
      (earlierHost, laterHost) => {
        const conflicts = RouteConflictDetector.detect(
          [
            makeResolvedRoute({ path: '/users', host: earlierHost }),
            makeResolvedRoute({ path: '/users', host: laterHost }),
          ],
          undefined,
        );

        expect(conflicts).toHaveLength(1);
      },
    );

    it('should read each distinct host once per run', () => {
      const toComparableHost = vi.spyOn(
        RouteConflictDetector as any,
        'toComparableHost',
      );
      try {
        RouteConflictDetector.detect(
          [
            ...Array.from({ length: 5 }, (_, index) =>
              makeResolvedRoute({
                path: `/users/${index}`,
                host: ':tenant.example.com',
              }),
            ),
            makeResolvedRoute({ path: '/users/0', host: 'admin.example.com' }),
          ],
          undefined,
        );

        expect(toComparableHost).toHaveBeenCalledTimes(2);
      } finally {
        toComparableHost.mockRestore();
      }
    });

    it('should classify identical host arrays declared in different order as a duplicate', () => {
      const earlierRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['api.example.com', 'admin.example.com'],
      });
      const laterRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['admin.example.com', 'api.example.com'],
        methodName: 'meAgain',
      });

      const conflicts = RouteConflictDetector.detect(
        [earlierRoute, laterRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('duplicate');
    });

    it.each([
      [
        ['api.example.com', 'api.example.com'],
        ['api.example.com', 'admin.example.com'],
      ],
      [
        ['api.example.com', 'admin.example.com'],
        ['api.example.com', 'api.example.com'],
      ],
    ])(
      'should classify host arrays %j and %j as a shadow, not a duplicate',
      (earlierHosts, laterHosts) => {
        const earlierRoute = makeResolvedRoute({
          path: '/users/me',
          host: earlierHosts,
        });
        const laterRoute = makeResolvedRoute({
          path: '/users/me',
          host: laterHosts,
          methodName: 'meAgain',
        });

        const conflicts = RouteConflictDetector.detect(
          [earlierRoute, laterRoute],
          undefined,
        );

        expect(conflicts).toHaveLength(1);
        expect(conflicts[0].kind).toBe('shadow');
      },
    );

    it('should classify a host array with a repeated value as a duplicate of the same hosts listed once', () => {
      const earlierRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['api.example.com', 'api.example.com'],
      });
      const laterRoute = makeResolvedRoute({
        path: '/users/me',
        host: ['api.example.com'],
        methodName: 'meAgain',
      });

      const conflicts = RouteConflictDetector.detect(
        [earlierRoute, laterRoute],
        undefined,
      );

      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].kind).toBe('duplicate');
    });

    it('should compare across multiple routes only once per unique pair', () => {
      const firstRoute = makeResolvedRoute({ path: '/users/me' });
      const secondRoute = makeResolvedRoute({ path: '/users/me' });
      const thirdRoute = makeResolvedRoute({ path: '/users/me' });

      const conflicts = RouteConflictDetector.detect(
        [firstRoute, secondRoute, thirdRoute],
        undefined,
      );

      // pairs: (1,2), (1,3), (2,3) — three conflicts, not six.
      expect(conflicts).toHaveLength(3);
    });
  });

  describe('handle', () => {
    let logger: Logger;
    let warnSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      logger = new Logger('test');
      warnSpy = vi
        .spyOn(logger, 'warn')
        .mockImplementation(() => undefined) as unknown as ReturnType<
        typeof vi.fn
      >;
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    it('should do nothing when there are no conflicts', () => {
      RouteConflictDetector.handle(
        [],
        { duplicate: 'error', shadow: 'error' },
        logger,
      );
      expect(warnSpy.mock.calls).toHaveLength(0);
    });

    it('should do nothing when policy is undefined', () => {
      const fakeConflict = {
        winner: makeResolvedRoute({ path: '/users/:userId' }),
        shadowed: makeResolvedRoute({ path: '/users/me' }),
        kind: 'shadow' as const,
      };

      RouteConflictDetector.handle([fakeConflict], undefined, logger);
      expect(warnSpy.mock.calls).toHaveLength(0);
    });

    it('should warn once per shadow conflict when shadow policy is "warn"', () => {
      const policy: RouteConflictPolicy = { shadow: 'warn' };
      const fakeConflict = {
        winner: makeResolvedRoute({ path: '/users/:userId' }),
        shadowed: makeResolvedRoute({ path: '/users/me' }),
        kind: 'shadow' as const,
      };

      RouteConflictDetector.handle([fakeConflict], policy, logger);

      expect(warnSpy.mock.calls).toHaveLength(1);
      const loggedMessage = warnSpy.mock.calls[0][0] as string;
      expect(loggedMessage).toContain('shadowed');
      expect(loggedMessage).toContain('/users/me');
      expect(loggedMessage).toContain('/users/:userId');
    });

    it('should name the HTTP method of each route in a shadow message', () => {
      const policy: RouteConflictPolicy = { shadow: 'warn' };
      const allRoute = makeResolvedRoute({
        path: '/users',
        method: RequestMethod.ALL,
        methodName: 'proxy',
      });
      const getRoute = makeResolvedRoute({
        path: '/users',
        method: RequestMethod.GET,
        methodName: 'list',
      });

      RouteConflictDetector.handle(
        [
          { winner: allRoute, shadowed: getRoute, kind: 'shadow' },
          { winner: getRoute, shadowed: allRoute, kind: 'shadow' },
        ],
        policy,
        logger,
      );

      expect(warnSpy.mock.calls[0][0]).toContain(
        'Route GET /users (UsersController#list) is shadowed by ALL /users (UsersController#proxy).',
      );
      expect(warnSpy.mock.calls[1][0]).toContain(
        'Route ALL /users (UsersController#proxy) is shadowed by GET /users (UsersController#list).',
      );
    });

    it('should remain silent when the matching kind is set to "off"', () => {
      const policy: RouteConflictPolicy = {
        duplicate: 'warn',
        shadow: 'off',
      };
      const fakeShadowConflict = {
        winner: makeResolvedRoute({ path: '/users/:userId' }),
        shadowed: makeResolvedRoute({ path: '/users/me' }),
        kind: 'shadow' as const,
      };

      RouteConflictDetector.handle([fakeShadowConflict], policy, logger);

      expect(warnSpy.mock.calls).toHaveLength(0);
    });

    it('should throw a RouteConflictException when policy is "error"', () => {
      const policy: RouteConflictPolicy = { duplicate: 'error' };
      const fakeDuplicate = {
        winner: makeResolvedRoute({ path: '/users/me' }),
        shadowed: makeResolvedRoute({
          path: '/users/me',
          methodName: 'findMeAlias',
        }),
        kind: 'duplicate' as const,
      };

      let capturedError: RouteConflictException | undefined;
      try {
        RouteConflictDetector.handle([fakeDuplicate], policy, logger);
      } catch (error) {
        capturedError = error as RouteConflictException;
      }
      expect(capturedError).toBeInstanceOf(RouteConflictException);
      expect(capturedError!.message).toMatch(/Duplicate route/);
    });

    it('should aggregate every error-policy conflict into one exception', () => {
      const policy: RouteConflictPolicy = {
        duplicate: 'error',
        shadow: 'error',
      };
      const fakeDuplicate = {
        winner: makeResolvedRoute({ path: '/users/me' }),
        shadowed: makeResolvedRoute({
          path: '/users/me',
          methodName: 'findMeAlias',
        }),
        kind: 'duplicate' as const,
      };
      const fakeShadow = {
        winner: makeResolvedRoute({ path: '/users/:userId' }),
        shadowed: makeResolvedRoute({ path: '/users/admin' }),
        kind: 'shadow' as const,
      };

      let capturedError: RouteConflictException | undefined;
      try {
        RouteConflictDetector.handle(
          [fakeDuplicate, fakeShadow],
          policy,
          logger,
        );
      } catch (error) {
        capturedError = error as RouteConflictException;
      }

      expect(capturedError).toBeInstanceOf(RouteConflictException);
      expect(capturedError!.message).toContain('Duplicate route');
      expect(capturedError!.message).toContain('shadowed');
    });

    it('should mix warn and error policies when the kinds differ', () => {
      const policy: RouteConflictPolicy = {
        duplicate: 'error',
        shadow: 'warn',
      };
      const fakeShadow = {
        winner: makeResolvedRoute({ path: '/users/:userId' }),
        shadowed: makeResolvedRoute({ path: '/users/me' }),
        kind: 'shadow' as const,
      };
      const fakeDuplicate = {
        winner: makeResolvedRoute({ path: '/orders/:id' }),
        shadowed: makeResolvedRoute({
          path: '/orders/:id',
          methodName: 'sameAgain',
        }),
        kind: 'duplicate' as const,
      };

      let capturedError: RouteConflictException | undefined;
      try {
        RouteConflictDetector.handle(
          [fakeShadow, fakeDuplicate],
          policy,
          logger,
        );
      } catch (error) {
        capturedError = error as RouteConflictException;
      }
      expect(capturedError).toBeInstanceOf(RouteConflictException);
      expect(capturedError!.message).toMatch(/Duplicate route/);
      expect(warnSpy.mock.calls).toHaveLength(1);
    });
  });

  describe('filterSortResolvedShadows', () => {
    // Two routes where the sort promoted the more-specific literal route
    // to the front (it was declared *after* the param route).
    const declaredFirst = makeResolvedRoute({ path: '/users/:userId' }); // idx 0
    const declaredSecond = makeResolvedRoute({ path: '/users/me' }); // idx 1
    const declarationOrder = [declaredFirst, declaredSecond];

    it('should drop a shadow whose winner was promoted by the sort', () => {
      // After specificity sort, /users/me (literal) is first → winner.
      // In declaration order, /users/:userId was first → the sort swapped them.
      const sortResolvedShadow = {
        winner: declaredSecond, // sorted to front (declared later)
        shadowed: declaredFirst, // sorted to back  (declared first)
        kind: 'shadow' as const,
      };
      const result = RouteConflictDetector.filterSortResolvedShadows(
        [sortResolvedShadow],
        declarationOrder,
      );
      expect(result).toHaveLength(0);
    });

    it('should keep a genuine shadow whose winner was already first in declaration order', () => {
      // Two param routes: sorting cannot resolve this shadow.
      const paramA = makeResolvedRoute({
        path: '/users/:userId',
        methodName: 'findById',
      });
      const paramB = makeResolvedRoute({
        path: '/users/:slug',
        methodName: 'findBySlug',
      });
      const genuineShadow = {
        winner: paramA,
        shadowed: paramB,
        kind: 'shadow' as const,
      };
      const result = RouteConflictDetector.filterSortResolvedShadows(
        [genuineShadow],
        [paramA, paramB],
      );
      expect(result).toEqual([genuineShadow]);
    });

    it('should always keep duplicate conflicts regardless of declaration order', () => {
      const dup = {
        winner: declaredFirst,
        shadowed: declaredSecond,
        kind: 'duplicate' as const,
      };
      const result = RouteConflictDetector.filterSortResolvedShadows(
        [dup],
        declarationOrder,
      );
      expect(result).toEqual([dup]);
    });

    it('should keep genuine shadows and drop sort-resolved shadows in the same list', () => {
      const sortResolved = {
        winner: declaredSecond,
        shadowed: declaredFirst,
        kind: 'shadow' as const,
      };
      const paramA = makeResolvedRoute({
        path: '/users/:userId',
        methodName: 'a',
      });
      const paramB = makeResolvedRoute({
        path: '/users/:slug',
        methodName: 'b',
      });
      const genuine = {
        winner: paramA,
        shadowed: paramB,
        kind: 'shadow' as const,
      };
      const dup = {
        winner: makeResolvedRoute({ path: '/orders/:id', methodName: 'c' }),
        shadowed: makeResolvedRoute({ path: '/orders/:id', methodName: 'd' }),
        kind: 'duplicate' as const,
      };

      const result = RouteConflictDetector.filterSortResolvedShadows(
        [sortResolved, genuine, dup],
        [
          declaredFirst,
          declaredSecond,
          paramA,
          paramB,
          dup.winner,
          dup.shadowed,
        ],
      );
      // sort-resolved shadow is dropped; genuine shadow and duplicate are kept
      expect(result).toHaveLength(2);
      expect(result).toContain(genuine);
      expect(result).toContain(dup);
    });

    it('should return an empty list when given an empty conflicts array', () => {
      expect(
        RouteConflictDetector.filterSortResolvedShadows([], declarationOrder),
      ).toHaveLength(0);
    });
  });
});
