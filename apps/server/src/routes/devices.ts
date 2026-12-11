import type { IncomingMessage, ServerResponse } from "node:http";
import type { ControlPlaneContext } from "../context.js";
import { Router } from "../router.js";
import { devicesCrudRouter } from "./devices/crud.js";
import { disposeActiveDeviceStreams } from "./devices/helpers.js";
import { devicesScreenRouter } from "./devices/screen.js";
import { devicesToolsRouter } from "./devices/tools.js";

export { disposeActiveDeviceStreams };

const devicesRouter = new Router()
  .mount(devicesScreenRouter)
  .mount(devicesToolsRouter)
  .mount(devicesCrudRouter);

export function routeDeviceRequests(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ControlPlaneContext,
  method: string,
  url: URL,
): Promise<boolean> {
  return devicesRouter.handle(req, res, ctx, method, url);
}
