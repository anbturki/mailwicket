import type { Logger } from "../logger";
import { errorResponse } from "./error-response";
import { createRoutes, findRoute, type RoutesDeps } from "./routes";

export interface HandlerDeps extends RoutesDeps {
  readonly logger: Logger;
}

const HEALTH_PATH = "/healthz";
const READINESS_PATH = "/readyz";
const REQUEST_ID = "x-request-id";

async function readiness(isReady: () => Promise<boolean>): Promise<Response> {
  if (await isReady()) return Response.json({ status: "ok" });
  return Response.json({ status: "unavailable" }, { status: 503 });
}

export function createHandler(deps: HandlerDeps) {
  const { logger, store } = deps;
  const routes = createRoutes(deps);

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { method } = request;
    if (url.pathname === HEALTH_PATH) return Response.json({ status: "ok" });
    if (url.pathname === READINESS_PATH) return readiness(store.isReady);
    const startedAt = performance.now();
    const requestId = crypto.randomUUID();
    const log = logger.child({ requestId });
    let response: Response;
    try {
      const { answer, item } = findRoute(routes, method, url.pathname);
      response = await answer({ request, query: url.searchParams, item });
    } catch (error) {
      response = errorResponse(log, error);
    }
    response.headers.set(REQUEST_ID, requestId);
    const durationMs = Math.round(performance.now() - startedAt);
    log.info({ method, status: response.status, durationMs }, "answered");
    return response;
  };
}
