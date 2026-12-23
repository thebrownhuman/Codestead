interface AbortableRoute {
  abort(errorCode?: string): Promise<void>;
}

/**
 * Playwright does not report an error thrown inside a route handler: the
 * request stays pending until it times out and the real cause is lost. A
 * guarded handler aborts the request instead, records the error and hands it
 * to the caller, so the run can fail with the assertion that broke.
 */
export class RouteHandlerFailures {
  readonly #errors: unknown[] = [];

  guard<R extends AbortableRoute>(handler: (route: R) => Promise<void>, onError?: (error: unknown) => void) {
    return async (route: R) => {
      try {
        await handler(route);
      } catch (error) {
        this.#errors.push(error);
        onError?.(error);
        await route.abort("failed").catch(() => undefined);
      }
    };
  }

  throwIfAny() {
    if (this.#errors.length > 0) throw this.#errors[0];
  }
}
