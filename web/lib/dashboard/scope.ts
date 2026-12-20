// The signed-in person of a dashboard store call (server only): routes run the store calls inside
// dashboardScope.run(userId, ...); server-store.ts reads it when a store function is called.
import { AsyncLocalStorage } from "node:async_hooks";

export const dashboardScope = new AsyncLocalStorage<string>();
