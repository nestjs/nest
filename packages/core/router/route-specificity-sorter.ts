import { ResolvedRoute } from './interfaces/resolved-route.interface.js';
import {
  PathSegment,
  RouteConflictDetector,
} from './route-conflict-detector.js';

type SegmentKindOrMissing =
  PathSegment['kind'] | 'optionalLiteral' | 'end' | 'missing';

/**
 * Static utility class that orders resolved routes by specificity so the
 * underlying HTTP adapter registers more specific patterns first.
 * Stateless — every method takes everything it needs as parameters.
 */
export class RouteSpecificitySorter {
  /**
   * Lower rank means more specific. A literal segment beats one mixing
   * text and params (`v:version`), which beats a named param, which beats
   * a named wildcard. A position that is absent on one side means the
   * path is shorter at that point. A shorter path with a wildcard is the
   * least specific of all (`missing`), as the wildcard can absorb the
   * extra segments. Otherwise the end of a path ranks after a required
   * literal but before an optional one: /products{/page/:page} also
   * matches /products.
   */
  private static readonly SEGMENT_KIND_RANK: Record<
    SegmentKindOrMissing,
    number
  > = {
    literal: 0,
    end: 1,
    optionalLiteral: 2,
    mixed: 3,
    param: 4,
    wildcard: 5,
    missing: 6,
  };

  /**
   * Returns a new array of routes sorted from most-specific to
   * least-specific. Routes that tie on specificity keep their original
   * declaration order.
   */
  public static sort(routes: ResolvedRoute[]): ResolvedRoute[] {
    const decoratedRoutes = routes.map((route, declarationIndex) => ({
      route,
      declarationIndex,
      segments: RouteConflictDetector.tokenizePath(route.path),
    }));

    decoratedRoutes.sort((leftEntry, rightEntry) => {
      const specificityDelta = RouteSpecificitySorter.comparePathSpecificity(
        leftEntry.segments,
        rightEntry.segments,
      );
      if (specificityDelta !== 0) return specificityDelta;
      return leftEntry.declarationIndex - rightEntry.declarationIndex;
    });

    return decoratedRoutes.map(decoratedEntry => decoratedEntry.route);
  }

  private static comparePathSpecificity(
    leftSegments: PathSegment[],
    rightSegments: PathSegment[],
  ): number {
    const longestPathLength = Math.max(
      leftSegments.length,
      rightSegments.length,
    );

    const leftEndKind = RouteSpecificitySorter.getEndKind(leftSegments);
    const rightEndKind = RouteSpecificitySorter.getEndKind(rightSegments);

    let specificityDelta = 0;

    Array.from({ length: longestPathLength }).forEach((_, segmentIndex) => {
      if (specificityDelta !== 0) return;

      const leftRank = RouteSpecificitySorter.rankSegment(
        leftSegments[segmentIndex],
        leftEndKind,
      );
      const rightRank = RouteSpecificitySorter.rankSegment(
        rightSegments[segmentIndex],
        rightEndKind,
      );

      if (leftRank !== rightRank) {
        specificityDelta = leftRank - rightRank;
        return;
      }
      specificityDelta =
        (rightSegments[segmentIndex]?.requiredTextLength ?? 0) -
        (leftSegments[segmentIndex]?.requiredTextLength ?? 0);
    });

    return specificityDelta;
  }

  private static getEndKind(segments: PathSegment[]): SegmentKindOrMissing {
    return segments.some(segment => segment.kind === 'wildcard')
      ? 'missing'
      : 'end';
  }

  private static rankSegment(
    segment: PathSegment | undefined,
    endKind: SegmentKindOrMissing,
  ): number {
    const kind =
      segment?.kind === 'literal' && segment.optional
        ? 'optionalLiteral'
        : (segment?.kind ?? endKind);
    return RouteSpecificitySorter.SEGMENT_KIND_RANK[kind];
  }
}
