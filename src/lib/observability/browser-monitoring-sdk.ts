// Only what instrumentation-client.ts uses. Importing the package itself on
// demand would download all of it, session replay and tracing included.
export {
  dedupeIntegration,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
} from "@sentry/nextjs";
