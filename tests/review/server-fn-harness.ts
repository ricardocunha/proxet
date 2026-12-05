// Review-only harness. Replaces createServerFn with a builder whose handler
// is called in-process: `fn({ data })` runs the real handler body after the
// real input validator. Used with scripts/review/vitest.config.ts (no TanStack
// Start compiler), together with a vi.mock of "#/server/session".

type Validator = { parse?: (v: unknown) => unknown } | ((v: unknown) => unknown);

export function createServerFnInProcess() {
  let validator: Validator | undefined;
  const builder = {
    inputValidator(v: Validator) {
      validator = v;
      return builder;
    },
    middleware() {
      return builder;
    },
    handler(fn: (ctx: { data: unknown }) => unknown) {
      return (opts: { data?: unknown } = {}) => {
        const data =
          validator === undefined
            ? opts.data
            : typeof validator === "function"
              ? validator(opts.data)
              : validator.parse!(opts.data);
        return fn({ data });
      };
    },
  };
  return builder;
}
