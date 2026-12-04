import { registerHooks } from 'node:module';

// Node's ESM resolver needs an extension. Metro resolves this production path
// directly. Limit the adapter to the browser constants used by watch history.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../constants/browser/index' &&
      context.parentURL?.endsWith('/src/hooks/browser/watchHistoryLogic.ts')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
