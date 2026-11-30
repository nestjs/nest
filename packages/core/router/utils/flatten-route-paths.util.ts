import type { Type } from '@nestjs/common';
import { Routes } from '../interfaces/routes.interface.js';
import { isString, normalizePath } from '@nestjs/common/internal';

export function flattenRoutePaths(routes: Routes) {
  const result: Array<{
    module: Type;
    path: string;
  }> = [];
  routes.forEach(item => {
    if (item.module && item.path) {
      result.push({ module: item.module, path: item.path });
    }
    if (item.children) {
      const childrenRef = (item.children as Routes).map(child =>
        !isString(child) && isString(child.path)
          ? {
              ...child,
              path: normalizePath(
                normalizePath(item.path) + normalizePath(child.path),
              ),
            }
          : child,
      ) as Routes;
      childrenRef.forEach(child => {
        if (isString(child) || !isString(child.path)) {
          result.push({ path: item.path, module: child as any as Type });
        }
      });
      result.push(...flattenRoutePaths(childrenRef));
    }
  });
  return result;
}
