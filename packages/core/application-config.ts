import type {
  CanActivate,
  ExceptionFilter,
  NestInterceptor,
  PipeTransform,
  PreRequestHook,
  RouteConflictPolicy,
  RouteResolutionStrategy,
  VersioningOptions,
  WebSocketAdapter,
} from '@nestjs/common';
import type { GlobalPrefixOptions } from '@nestjs/common/internal';
import {
  assertEnhancer,
  warnOnInvalidFilter,
} from './helpers/assert-enhancer.js';
import type { CookieSigner } from './helpers/cookies/cookie-signer.js';
import { InstanceWrapper } from './injector/instance-wrapper.js';
import { ExcludeRouteMetadata } from './router/interfaces/exclude-route-metadata.interface.js';

export class ApplicationConfig {
  private globalPrefix = '';
  private globalPrefixOptions: GlobalPrefixOptions<ExcludeRouteMetadata> = {};
  private globalPipes: Array<PipeTransform> = [];
  private globalFilters: Array<ExceptionFilter> = [];
  private globalInterceptors: Array<NestInterceptor> = [];
  private globalGuards: Array<CanActivate> = [];
  private globalPreRequestHooks: Array<PreRequestHook> = [];
  private versioningOptions: VersioningOptions;
  private routeConflictPolicy: RouteConflictPolicy | undefined;
  private routeResolutionStrategy: RouteResolutionStrategy | undefined;
  private cookieSigner: CookieSigner | undefined;
  private readonly globalRequestPipes: InstanceWrapper<PipeTransform>[] = [];
  private readonly globalRequestFilters: InstanceWrapper<ExceptionFilter>[] =
    [];
  private readonly globalRequestInterceptors: InstanceWrapper<NestInterceptor>[] =
    [];
  private readonly globalRequestGuards: InstanceWrapper<CanActivate>[] = [];

  constructor(private ioAdapter: WebSocketAdapter | null = null) {}

  public setGlobalPrefix(prefix: string) {
    this.globalPrefix = prefix;
  }

  public getGlobalPrefix() {
    return this.globalPrefix;
  }

  public setGlobalPrefixOptions(
    options: GlobalPrefixOptions<ExcludeRouteMetadata>,
  ) {
    this.globalPrefixOptions = options;
  }

  public getGlobalPrefixOptions(): GlobalPrefixOptions<ExcludeRouteMetadata> {
    return this.globalPrefixOptions;
  }

  public setIoAdapter(ioAdapter: WebSocketAdapter) {
    this.ioAdapter = ioAdapter;
  }

  public getIoAdapter(): WebSocketAdapter {
    return this.ioAdapter!;
  }

  public addGlobalPipe(pipe: PipeTransform<any>) {
    this.globalPipes.push(pipe);
  }

  public useGlobalPipes(...pipes: PipeTransform<any>[]) {
    pipes.forEach(item => item != null && assertEnhancer(item, 'pipe'));
    this.globalPipes = this.globalPipes.concat(
      pipes.filter(item => item != null),
    );
  }

  public getGlobalFilters(): ExceptionFilter[] {
    return this.globalFilters;
  }

  public addGlobalFilter(filter: ExceptionFilter) {
    this.globalFilters.push(filter);
  }

  public useGlobalFilters(...filters: ExceptionFilter[]) {
    filters.forEach(item => item != null && warnOnInvalidFilter(item));
    this.globalFilters = this.globalFilters.concat(filters);
  }

  public getGlobalPipes(): PipeTransform<any>[] {
    return this.globalPipes;
  }

  public getGlobalInterceptors(): NestInterceptor[] {
    return this.globalInterceptors;
  }

  public addGlobalInterceptor(interceptor: NestInterceptor) {
    this.globalInterceptors.push(interceptor);
  }

  public useGlobalInterceptors(...interceptors: NestInterceptor[]) {
    interceptors.forEach(
      item => item != null && assertEnhancer(item, 'interceptor'),
    );
    this.globalInterceptors = this.globalInterceptors.concat(
      interceptors.filter(item => item != null),
    );
  }

  public getGlobalGuards(): CanActivate[] {
    return this.globalGuards;
  }

  public addGlobalGuard(guard: CanActivate) {
    this.globalGuards.push(guard);
  }

  public useGlobalGuards(...guards: CanActivate[]) {
    guards.forEach(item => item != null && assertEnhancer(item, 'guard'));
    this.globalGuards = this.globalGuards.concat(
      guards.filter(item => item != null),
    );
  }

  public addGlobalRequestInterceptor(
    wrapper: InstanceWrapper<NestInterceptor>,
  ) {
    this.globalRequestInterceptors.push(wrapper);
  }

  public getGlobalRequestInterceptors(): InstanceWrapper<NestInterceptor>[] {
    return this.globalRequestInterceptors;
  }

  public addGlobalRequestPipe(wrapper: InstanceWrapper<PipeTransform>) {
    this.globalRequestPipes.push(wrapper);
  }

  public getGlobalRequestPipes(): InstanceWrapper<PipeTransform>[] {
    return this.globalRequestPipes;
  }

  public addGlobalRequestFilter(wrapper: InstanceWrapper<ExceptionFilter>) {
    this.globalRequestFilters.push(wrapper);
  }

  public getGlobalRequestFilters(): InstanceWrapper<ExceptionFilter>[] {
    return this.globalRequestFilters;
  }

  public addGlobalRequestGuard(wrapper: InstanceWrapper<CanActivate>) {
    this.globalRequestGuards.push(wrapper);
  }

  public getGlobalRequestGuards(): InstanceWrapper<CanActivate>[] {
    return this.globalRequestGuards;
  }

  public registerPreRequestHook(...hooks: PreRequestHook[]) {
    this.globalPreRequestHooks = this.globalPreRequestHooks.concat(hooks);
  }

  public getGlobalPreRequestHooks(): PreRequestHook[] {
    return this.globalPreRequestHooks;
  }

  public enableVersioning(options: VersioningOptions): void {
    // Drop duplicated versions, on a copy: the options belong to the caller
    this.versioningOptions = Array.isArray(options.defaultVersion)
      ? {
          ...options,
          defaultVersion: Array.from(new Set(options.defaultVersion)),
        }
      : options;
  }

  public getVersioning(): VersioningOptions | undefined {
    return this.versioningOptions;
  }

  public setRouteConflictPolicy(policy: RouteConflictPolicy | undefined): void {
    this.routeConflictPolicy = policy;
  }

  public getRouteConflictPolicy(): RouteConflictPolicy | undefined {
    return this.routeConflictPolicy;
  }

  public setRouteResolutionStrategy(
    strategy: RouteResolutionStrategy | undefined,
  ): void {
    this.routeResolutionStrategy = strategy;
  }

  public getRouteResolutionStrategy(): RouteResolutionStrategy | undefined {
    return this.routeResolutionStrategy;
  }

  public setCookieSigner(signer: CookieSigner | undefined): void {
    this.cookieSigner = signer;
  }

  public getCookieSigner(): CookieSigner | undefined {
    return this.cookieSigner;
  }
}
