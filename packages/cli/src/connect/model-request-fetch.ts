/**
 * The `fetch` a request to a model takes on a sign-in route: the caller's own, else the one that the routes with a key take, core's
 * `globalModelFetch()`. It goes out through the same dispatcher and proxy as Node's, but waits 15 minutes for a silent service in
 * place of 300 seconds: a model may think for minutes before it sends anything. The renewal of a sign-in keeps Node's.
 */
import { globalModelFetch } from "@omega/core";

export function modelRequestFetch(own: typeof fetch | undefined): typeof fetch {
  return own ?? globalModelFetch();
}
