declare module 'nunjucks' {
  export class WebLoader {
    constructor(baseURL?: string, opts?: { useCache?: boolean; async?: boolean });
  }

  export class Environment {
    constructor(
      loader?: WebLoader | null,
      opts?: { trimBlocks?: boolean; lstripBlocks?: boolean; autoescape?: boolean },
    );
    render(
      name: string,
      context: Record<string, unknown>,
      callback: (err: unknown, res: string | null) => void,
    ): void;
    renderString(src: string, context: Record<string, unknown>): string;
    addFilter(name: string, fn: (...args: any[]) => unknown): this;
  }

  export const runtime: {
    SafeString: new (val: string) => unknown;
    markSafe: (val: string) => unknown;
  };

  const nunjucks: {
    WebLoader: typeof WebLoader;
    Environment: typeof Environment;
    runtime: typeof runtime;
  };
  export default nunjucks;
}
