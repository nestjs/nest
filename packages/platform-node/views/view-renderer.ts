import { readFile, stat } from 'fs/promises';
import {
  basename,
  extname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'path';

/**
 * Template engine configuration for `app.setViewEngine()`, shaped like the
 * options of `@fastify/view`:
 *
 * ```ts
 * app.setViewEngine({
 *   engine: { handlebars: require('handlebars') },
 *   templates: join(__dirname, '..', 'views'),
 * });
 * ```
 *
 * Any engine exposing Express' `__express(path, data, callback)`, a
 * `renderFile()` or a `compile()` function works (ejs, pug, handlebars, eta,
 * ...). nunjucks renders through an `Environment` over the views directories,
 * so its includes and layouts resolve there, and `options.onConfigure(env)`
 * can add filters and globals to it, as with `@fastify/view`.
 * `options.partials` gives handlebars its partials, also as there: their names
 * mapped to their files in the views directories. An Express-style engine name
 * works too: `app.setViewEngine('ejs')`, with the directory set through
 * `app.setBaseViewsDir()`.
 *
 * @publicApi
 */
export interface NodeViewOptions {
  /**
   * The engine, keyed by its name, e.g. `{ ejs: require('ejs') }`. The name
   * also determines the default file extension. A function is used as an
   * Express-style `(path, data, callback)` engine.
   */
  engine: Record<string, any>;
  /**
   * Directory (or directories, searched in order) that view names are
   * resolved against. Defaults to `<cwd>/views`.
   */
  root?: string | string[];
  /**
   * Alias of `root`, as with older `@fastify/view` versions.
   */
  templates?: string | string[];
  /**
   * Extension appended to view names that have none. Defaults to the usual
   * extension of the engine (`hbs` for handlebars, `ejs`, `pug`, ...).
   */
  viewExt?: string;
  /**
   * Data available to every template; `app.setLocal()` values win over it.
   */
  defaultContext?: Record<string, any>;
  /**
   * Options passed to the engine when compiling or rendering.
   */
  options?: Record<string, any>;
  /**
   * Cache resolved and compiled templates. Defaults to
   * `process.env.NODE_ENV === 'production'`.
   */
  production?: boolean;
}

const DEFAULT_EXTENSIONS: Record<string, string> = {
  handlebars: 'hbs',
  nunjucks: 'njk',
  'art-template': 'art',
};

type Engine = { name: string; module: any };
type RenderFn = (data: Record<string, any>) => string | Promise<string>;

/**
 * Whether the engine module is nunjucks: it exposes an `Environment` and a
 * `FileSystemLoader` to render through, while its `compile()` returns a
 * Template object rather than a function.
 */
function isNunjucksModule(module: any): boolean {
  return (
    typeof module?.Environment === 'function' &&
    typeof module?.FileSystemLoader === 'function'
  );
}

/**
 * Whether the engine module is ejs: its `__express()` is its `renderFile()`,
 * and it exposes `resolveInclude()`.
 */
function isEjsModule(module: any): boolean {
  return (
    typeof module?.renderFile === 'function' &&
    module.renderFile === module.__express &&
    typeof module.resolveInclude === 'function'
  );
}

/**
 * Whether the engine module is handlebars (or an instance its `create()`
 * returns), whose templates take their partials when they render.
 */
function isHandlebarsModule(module: any): boolean {
  return typeof module?.registerPartial === 'function';
}

function promisify(
  fn: (callback: (err: unknown, html?: string) => void) => unknown,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const result = fn((err, html) =>
      err ? reject(err) : resolvePromise(html ?? ''),
    );
    // An engine may ignore the callback and return the html (art-template) or
    // a promise of it (liquidjs). Anything else leaves it to the callback
    Promise.resolve(result).then(
      html => typeof html === 'string' && resolvePromise(html),
      reject,
    );
  });
}

/**
 * Resolves view names to files and renders them with the configured engine.
 */
export class ViewRenderer {
  private engine?: Engine | Promise<Engine>;
  private engineName?: string;
  private roots: string[] = [resolve('views')];
  private viewExt?: string;
  private defaultContext: Record<string, any> = {};
  private readonly locals: Record<string, any> = {};
  private engineOptions: Record<string, any> = {};
  private production = process.env.NODE_ENV === 'production';
  private readonly cache = new Map<string, RenderFn>();
  // Shared by all views, so that a layout is compiled once for all of them
  private nunjucksEnv?: any;

  public setEngine(options: NodeViewOptions | string) {
    this.cache.clear();
    this.nunjucksEnv = undefined;
    if (typeof options === 'string') {
      // Express style: the engine module is loaded on first render
      this.engineName = options;
      this.engine = undefined;
      return;
    }
    const [name, module] = Object.entries(options.engine ?? {})[0] ?? [];
    if (!name) {
      throw new TypeError(
        'setViewEngine() requires an engine, e.g. { engine: { ejs: require("ejs") } }',
      );
    }
    this.engineName = name;
    this.engine = { name, module };
    const root = options.root ?? options.templates;
    if (root) {
      this.setBaseViewsDir(root);
    }
    this.viewExt = options.viewExt;
    this.defaultContext = options.defaultContext ?? {};
    this.engineOptions = options.options ?? {};
    this.production = options.production ?? this.production;
  }

  public setBaseViewsDir(path: string | string[]) {
    this.cache.clear();
    this.nunjucksEnv = undefined;
    this.roots = ([] as string[]).concat(path).map(dir => resolve(dir));
  }

  /**
   * Sets a value every template gets, like Express' `app.locals` (see
   * `app.setLocal()`), under `res.locals` and the data the handler returns.
   */
  public setLocal(key: string, value: any) {
    this.locals[key] = value;
  }

  public isConfigured() {
    return this.engineName !== undefined;
  }

  public async render(view: string, data: object = {}): Promise<string> {
    const key = view;
    let renderFn = this.cache.get(key);
    if (!renderFn) {
      renderFn = await this.createRenderFn(view);
      if (this.production) {
        this.cache.set(key, renderFn);
      }
    }
    return renderFn({ ...this.defaultContext, ...this.locals, ...data });
  }

  private async createRenderFn(view: string): Promise<RenderFn> {
    const { name, module } = await this.getEngine();
    const extension = this.viewExt ?? DEFAULT_EXTENSIONS[name] ?? name;
    const file = await this.resolveFile(view, extension);
    // Express-style engines take the data and the options in one object.
    // "settings" is where Express puts application settings and where ejs
    // reads its options from ("view options"): it is set last, so data derived
    // from the request can never inject engine options through it (the ejs
    // CVE-2022-29078 vector).
    const withOptions = (data: Record<string, any>) => ({
      ...this.engineOptions,
      ...data,
      cache: this.production,
      // The Express settings engines read: hbs finds layouts and partials
      // through "views", as with Express' res.render()
      settings: {
        views: this.roots.length === 1 ? this.roots[0] : this.roots,
        'view engine': extension,
        'view options': this.engineOptions,
        'view cache': this.production,
      },
    });

    if (typeof module === 'function') {
      return data =>
        promisify(callback => module(file, withOptions(data), callback));
    }
    // Called the way Express calls it, ejs also takes options ("delimiter",
    // "strict", ...) from the top level of the data, and in production keeps
    // the view compiled with the options of its first render. Given them as a
    // separate argument, it reads none from the data; the templates see the
    // same variables.
    if (isEjsModule(module)) {
      return data => {
        const locals = withOptions(data);
        const options = {
          views: locals.settings.views,
          ...this.engineOptions,
          cache: this.production,
        };
        return promisify(callback =>
          module.renderFile(file, locals, options, callback),
        );
      };
    }
    if (typeof module.__express === 'function') {
      return data =>
        promisify(callback =>
          module.__express(file, withOptions(data), callback),
        );
    }
    if (isNunjucksModule(module)) {
      // nunjucks' compile() returns a Template object, not a function, and
      // takes an Environment as its second argument, so it cannot go through
      // the compile() branch below. Render through an Environment over the
      // views directories instead, as @fastify/view does: includes and
      // layouts then resolve through the loader, by the view's path relative
      // to the directory it was found in.
      const env = (this.nunjucksEnv ??= this.createNunjucksEnvironment(module));
      const name = this.relativeViewName(file);
      return data => promisify(callback => env.render(name, data, callback));
    }
    if (typeof module.compile === 'function') {
      const compile = async (path: string) =>
        module.compile(await readFile(path, 'utf8'), {
          ...this.engineOptions,
          filename: path,
        });
      const template = await compile(file);
      // Handlebars ignores the partials given to compile(). Its templates take
      // them, rather than the module, which others may render with too
      const partials =
        this.engineOptions.partials && isHandlebarsModule(module)
          ? Object.fromEntries(
              await Promise.all(
                Object.entries<string>(this.engineOptions.partials).map(
                  async ([name, path]) => [
                    name,
                    await compile(await this.resolveFile(path, extension)),
                  ],
                ),
              ),
            )
          : undefined;
      // An Eta template runs with its instance as "this", and finds relative
      // includes from the file in its options
      return data => template.call(module, data, { filepath: file, partials });
    }
    if (typeof module.renderFile === 'function') {
      return data =>
        promisify(callback =>
          module.renderFile(file, withOptions(data), callback),
        );
    }
    throw new TypeError(
      `View engine "${name}" exposes none of __express(), compile() or renderFile().`,
    );
  }

  private async getEngine(): Promise<Engine> {
    if (!this.engine) {
      const name = this.engineName!;
      this.engine = import(name).then(
        imported => ({ name, module: imported.default ?? imported }),
        () => {
          this.engine = undefined;
          throw new Error(
            `Cannot load the "${name}" view engine; install it with "npm i ${name}".`,
          );
        },
      );
    }
    return this.engine;
  }

  /**
   * Creates the environment as `nunjucks.configure()` does, without replacing
   * nunjucks' global one, and hands it to `onConfigure()` to add filters and
   * globals, as `@fastify/view` does. Outside production, the loader reads
   * the templates again on every render.
   */
  private createNunjucksEnvironment(module: any) {
    const { onConfigure, watch, noCache, ...options } = this.engineOptions;
    const env = new module.Environment(
      new module.FileSystemLoader(this.roots, {
        watch,
        noCache: noCache ?? !this.production,
      }),
      options,
    );
    if (typeof onConfigure === 'function') {
      onConfigure(env);
    }
    return env;
  }

  /**
   * The path of a resolved view file relative to the views directory it was
   * found in, with forward slashes, as template loaders name templates.
   */
  private relativeViewName(file: string): string {
    for (const root of this.roots) {
      const name = relative(root, file);
      if (
        name &&
        name !== '..' &&
        !name.startsWith(`..${sep}`) &&
        !isAbsolute(name)
      ) {
        return name.split(sep).join('/');
      }
    }
    return basename(file);
  }

  private async resolveFile(view: string, extension: string): Promise<string> {
    const ext = extname(view) || `.${extension}`;
    const fileName = extname(view) ? view : `${view}${ext}`;
    const { dir, base } = parse(fileName);
    // "users" is "users.ext", then "users/index.ext", as with Express. Unlike
    // Express, which tries both in each directory in turn, a file in any
    // directory wins over an index. For "users/", base is only the extension,
    // so the index is "users/index.ext"
    for (const candidate of [
      fileName,
      join(dir, basename(base, ext), `index${ext}`),
    ]) {
      for (const root of this.roots) {
        const file = resolve(root, candidate);
        // Never resolve outside the views directories ("../", absolute paths)
        const relativePath = relative(root, file);
        if (
          relativePath === '..' ||
          relativePath.startsWith(`..${sep}`) ||
          isAbsolute(relativePath)
        ) {
          continue;
        }
        try {
          // Skip a directory named like the view, as Express does
          if ((await stat(file)).isFile()) {
            return file;
          }
        } catch {
          // try the next directory, then the next candidate
        }
      }
    }
    throw new Error(
      `Failed to lookup view "${view}" in views director${
        this.roots.length > 1 ? 'ies' : 'y'
      } ${this.roots.map(root => `"${root}"`).join(', ')}`,
    );
  }
}
